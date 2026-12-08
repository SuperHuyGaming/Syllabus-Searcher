import logging

import pytest

from syllabus_scraper import coverage, ocr, search, store as store_module
from syllabus_scraper.store import Store, get_text_db, move_text


class FakeCursor(list):
    def sort(self, key, direction):
        return FakeCursor(sorted(self, key=lambda d: d.get(key, ""), reverse=direction < 0))

    def limit(self, n):
        return FakeCursor(self[:n])


class FakeCollection:
    def __init__(self, docs=None, indexes=None):
        self.docs = {d["_id"]: dict(d) for d in (docs or [])}
        self.indexes = list(indexes if indexes is not None else [{"v": 2, "key": {"_id": 1}, "name": "_id_"}])
        self.dropped = False
        self.bulk_calls = []

    def find(self, query=None, projection=None):
        return FakeCursor(dict(d) for d in self.docs.values() if self._matches(d, query))

    def find_one(self, query=None, projection=None):
        for d in self.docs.values():
            if self._matches(d, query):
                return dict(d)
        return None

    def _matches(self, doc, query):
        if not query:
            return True
        for k, v in query.items():
            if k == "$or":
                if not any(self._matches(doc, sub) for sub in v):
                    return False
            elif k == "$expr":
                continue
            elif isinstance(v, dict):
                if "$exists" in v and (k in doc) != v["$exists"]:
                    return False
            elif doc.get(k) != v:
                return False
        return True

    def count_documents(self, query=None):
        return sum(1 for d in self.docs.values() if self._matches(d, query))

    def replace_one(self, filt, doc, upsert=False):
        key = filt["_id"]
        if key in self.docs or upsert:
            self.docs[key] = {"_id": key, **doc}

    def update_one(self, filt, update):
        doc = self.docs.get(filt["_id"])
        if doc and "$set" in update:
            doc.update(update["$set"])

    def delete_one(self, filt):
        self.docs.pop(filt["_id"], None)

    def bulk_write(self, ops, ordered=False):
        self.bulk_calls.append((len(ops), ordered))
        for op in ops:
            doc = dict(op._doc)
            self.docs[op._filter["_id"]] = doc

    def list_indexes(self):
        return [dict(idx) for idx in self.indexes]

    def create_index(self, keys, **opts):
        name = opts.get("name") or "_".join(f"{k}_{v}" for k, v in keys)
        entry = {"v": 2, "key": dict(keys), "name": name}
        entry.update({k: v for k, v in opts.items() if k != "name"})
        self.indexes.append(entry)
        return name

    def drop(self):
        self.dropped = True
        self.docs.clear()


class FakeDb(dict):
    def __getitem__(self, name):
        if name not in self:
            self[name] = FakeCollection()
        return super().__getitem__(name)


def test_get_text_db_selection_and_fallback(monkeypatch, caplog):
    store_module._text_db_cache.clear()
    store_module._warned_text_clusters.clear()

    db1 = FakeDb()
    db2 = FakeDb()
    clients = {"uri1": {"syllabus_searcher": db1}, "uri2": {"syllabus_searcher": db2}}
    calls = []

    def fake_client(uri):
        calls.append(uri)
        return clients[uri]

    # Default (unset) -> cluster 1
    env_default = {"MONGODB_URI": "uri1", "MONGODB_URI_2": "uri2"}
    assert get_text_db(env_default, main_db=db1, client_factory=fake_client) is db1
    assert calls == []

    # TEXT_CLUSTER=2 -> cluster 2 (reuses pool cluster if provided, or caches client)
    fake_pool = type("FakePool", (), {
        "main": type("M", (), {"db": db1})(),
        "clusters": [type("M", (), {"db": db1})(), type("M", (), {"db": db2})()],
    })()
    env_two = {"MONGODB_URI": "uri1", "MONGODB_URI_2": "uri2", "TEXT_CLUSTER": "2"}
    assert get_text_db(env_two, main_db=db1, pool=fake_pool, client_factory=fake_client) is db2
    assert calls == []

    # Without pool, creates client once and reuses it
    assert get_text_db(env_two, client_factory=fake_client) is db2
    assert get_text_db(env_two, client_factory=fake_client) is db2
    assert calls == ["uri2"]

    # Missing URI for TEXT_CLUSTER=2 -> falls back to main and logs warning once
    env_missing = {"MONGODB_URI": "uri1", "MONGODB_URI_3": "uri3", "TEXT_CLUSTER": "2"}
    with caplog.at_level(logging.WARNING, logger="scraper"):
        assert get_text_db(env_missing, main_db=db1, client_factory=fake_client) is db1
        assert get_text_db(env_missing, main_db=db1, client_factory=fake_client) is db1
    warnings = [r.message for r in caplog.records if "TEXT_CLUSTER=2" in r.message]
    assert len(warnings) == 1


def test_store_and_callers_use_text_db_instead_of_main_db():
    main_db = FakeDb()
    text_db = FakeDb()
    store = Store.__new__(Store)
    store.db = main_db
    store.text_db = text_db

    # Store.save_text writes to text_db, leaving main_db untouched
    store.save_text("f1", {"codes": ["CS310"], "text": "hello"})
    assert "f1" in text_db["syllabus_text"].docs
    assert main_db["syllabus_text"].docs == {}

    # search._has_text_hash uses text_db
    text_db["syllabus_text"].docs["f1"]["textHash"] = "abc123"
    assert search._has_text_hash(store.text_db, "abc123") is True
    assert search._has_text_hash(store.db, "abc123") is False

    # coverage reads courses/coverage from main_db and syllabus_text from text_db
    main_db["courses"].docs = {
        "CS310": {"_id": "CS310", "dept": "CS", "school": "gmu"},
        "CS321": {"_id": "CS321", "dept": "CS", "school": "gmu"},
    }
    cov = coverage.run_coverage(store.db, school="gmu", write=True, text_db=store.text_db)
    assert cov["totals"] == {"courses": 2, "withSyllabi": 1, "withoutSyllabi": 1}
    assert "gmu" in main_db["coverage"].docs

    # ocr.run picks up store.text_db (not store.db)
    store.pool = type("P", (), {"open": lambda self, fid: None, "stored_files": None})()
    assert ocr.run(store, fetcher=None, limit=5, preview=True) == {
        "tried": 1, "filled": 0, "unreadable": 0, "not_pdf": 0, "missing": 1,
    }


def test_move_text_copies_in_batches_indexes_and_is_idempotent():
    docs = [{"_id": f"f{i}", "codes": ["CS112"], "text": f"syllabus {i}"} for i in range(5)]
    src_indexes = [
        {"v": 2, "key": {"_id": 1}, "name": "_id_"},
        {
            "v": 2,
            "key": {"_fts": "text", "_ftsx": 1},
            "name": "search",
            "weights": {"codes": 10, "text": 1, "title": 5},
            "default_language": "english",
            "language_override": "language",
            "textIndexVersion": 3,
        },
        {"v": 2, "key": {"textHash": 1}, "name": "textHash_1", "sparse": True},
    ]
    src_db = FakeDb({"syllabus_text": FakeCollection(docs, src_indexes)})
    dst_db = FakeDb({"syllabus_text": FakeCollection()})

    res1 = move_text(src_db, dst_db, target_cluster=2, batch_size=2)
    assert res1 == {"copied": 5, "src_count": 5, "dst_count": 5, "missing": 0, "dropped": False}
    assert src_db["syllabus_text"].dropped is False
    assert [b for b, _ in dst_db["syllabus_text"].bulk_calls] == [2, 2, 1]
    assert set(dst_db["syllabus_text"].docs) == {f"f{i}" for i in range(5)}

    # Check indexes copied with exact names and options (text index reconstructed from weights)
    dst_indexes = {idx["name"]: idx for idx in dst_db["syllabus_text"].indexes}
    assert "search" in dst_indexes
    assert dst_indexes["search"]["key"] == {"codes": "text", "text": "text", "title": "text"}
    assert dst_indexes["search"]["weights"] == {"codes": 10, "text": 1, "title": 5}
    assert dst_indexes["search"]["default_language"] == "english"
    assert dst_indexes["textHash_1"]["key"] == {"textHash": 1}
    assert dst_indexes["textHash_1"]["sparse"] is True

    # Re-running is idempotent
    res2 = move_text(src_db, dst_db, target_cluster=2, batch_size=2)
    assert res2 == {"copied": 5, "src_count": 5, "dst_count": 5, "missing": 0, "dropped": False}
    assert len(dst_db["syllabus_text"].indexes) == 3


def test_move_text_drop_old_safety_checks_and_cli(monkeypatch, capsys):
    import scrape

    docs = [{"_id": "a", "text": "one"}, {"_id": "b", "text": "two"}]
    src_db = FakeDb({"syllabus_text": FakeCollection(docs)})
    dst_db = FakeDb({"syllabus_text": FakeCollection()})

    # 1. Refused when TEXT_CLUSTER != target_cluster
    res_wrong_cluster = move_text(src_db, dst_db, target_cluster=2, drop_old=True, current_text_cluster=1)
    assert res_wrong_cluster["dropped"] is False
    assert src_db["syllabus_text"].dropped is False

    # 2. Refused when an id is missing on cluster 2 after copy
    class PartialCopyCollection(FakeCollection):
        def bulk_write(self, ops, ordered=False):
            super().bulk_write([op for op in ops if op._filter["_id"] != "b"], ordered=ordered)

    src_partial = FakeDb({"syllabus_text": FakeCollection(docs)})
    dst_partial = FakeDb({"syllabus_text": PartialCopyCollection()})
    res_refused = move_text(src_partial, dst_partial, target_cluster=2, drop_old=True, current_text_cluster=2)
    assert res_refused["dropped"] is False
    assert res_refused["missing"] == 1
    assert src_partial["syllabus_text"].dropped is False

    # 3. CLI --move-text 2 succeeds without dropping, prints counts
    cli_src = FakeDb({"syllabus_text": FakeCollection(docs)})
    cli_dst = FakeDb({"syllabus_text": FakeCollection()})
    monkeypatch.setattr(scrape, "load_dotenv", lambda: None)
    monkeypatch.setattr(scrape, "cluster_db", lambda n: {1: cli_src, 2: cli_dst}.get(n))
    monkeypatch.setenv("TEXT_CLUSTER", "1")
    assert scrape.main(["--move-text", "2"]) == 0
    assert "cluster 1 = 2, cluster 2 = 2" in capsys.readouterr().out
    assert cli_src["syllabus_text"].dropped is False

    # 4. CLI --move-text 2 --drop-old-text fails with exit 1 when TEXT_CLUSTER=1
    assert scrape.main(["--move-text", "2", "--drop-old-text"]) == 1
    assert cli_src["syllabus_text"].dropped is False

    # 5. CLI --move-text 2 --drop-old-text succeeds and drops cluster 1 when TEXT_CLUSTER=2
    monkeypatch.setenv("TEXT_CLUSTER", "2")
    assert scrape.main(["--move-text", "2", "--drop-old-text"]) == 0
    assert cli_src["syllabus_text"].dropped is True

    # 6. CLI argument validation
    with pytest.raises(SystemExit) as exc:
        scrape.main(["--drop-old-text"])
    assert exc.value.code == 2
    with pytest.raises(SystemExit) as exc:
        scrape.main(["--move-text", "1"])
    assert exc.value.code == 2
