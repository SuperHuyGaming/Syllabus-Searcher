from datetime import datetime, timezone
from types import SimpleNamespace

import pytest
from bson import ObjectId

from syllabus_scraper import pool as pool_module
from syllabus_scraper.pool import MB, Pool, SupabaseMember, pool_uris


def test_pool_uris_main_first_then_numbered():
    env = {"MONGODB_URI": "main", "MONGODB_URI_10": "ten", "MONGODB_URI_2": "two", "MONGODB_URI_3": " ", "OTHER": "x"}
    assert pool_uris(env) == ["main", "two", "ten"]
    assert pool_uris({}) == ["mongodb://localhost:27017"]


class FakeMember:
    """An Atlas cluster stand-in: files by id, and fixed usage numbers."""

    def __init__(self, name, cluster_mb, db_mb):
        self.name = name
        self.label = f"Storage cluster {name}"
        self.files = {}
        self.sizes = [cluster_mb * MB, db_mb * MB]
        self.measured = 0
        self.cap = 470 * MB

    def cluster_bytes(self):
        self.measured += 1
        return self.sizes[0]

    def db_bytes(self):
        return self.sizes[1]

    def upload(self, data, filename, metadata, file_id=None):
        file_id = str(file_id or ObjectId())
        self.files[file_id] = (filename, data, metadata)
        return file_id

    def find(self, query, projection=None):
        return next(
            (d for d in self.find_all({}, projection) if all(self._get(d, k) == v for k, v in query.items())),
            None,
        )

    @staticmethod
    def _get(doc, path):
        current = doc
        for part in path.split("."):
            current = (current or {}).get(part)
        return current

    def find_all(self, query, projection=None):
        return [{"_id": i, "filename": f, "length": len(d), "metadata": m} for i, (f, d, m) in self.files.items()]

    def open(self, file_id):
        entry = self.files.get(str(file_id))
        return pool_module.Stored(entry[1], entry[2]) if entry else None

    def delete(self, file_id):
        return self.files.pop(str(file_id), None) is not None

    def names(self):
        return [f for f, _, _ in self.files.values()]


def test_files_go_to_the_first_cluster_with_room():
    main, second = FakeMember("1", 469, 100), FakeMember("2", 10, 0)
    pool = Pool([main, second], cap=470 * MB)
    assert pool.save(b"x" * 1000, "a.pdf", {}) is not None
    assert main.names() == ["a.pdf"]
    # Main fills up; the next file goes to the second cluster.
    pool.save(b"x" * (MB // 2), "b.pdf", {})
    pool.save(b"x" * (MB // 2), "c.pdf", {})
    assert main.names() == ["a.pdf", "b.pdf"] and second.names() == ["c.pdf"]


def test_budget_keeps_a_site_to_a_sample_and_full_pool_returns_none():
    staging = FakeMember("1", 100, 49.9)
    pool = Pool([staging], cap=470 * MB, budget=50 * MB)
    assert pool.save(b"x" * 1000, "a.pdf", {}) is not None
    assert pool.save(b"x" * MB, "b.pdf", {}) is None
    assert any("budget 50 MB" in line for line in pool.report())


def test_usage_is_measured_again_so_text_written_beside_files_counts(monkeypatch):
    monkeypatch.setattr(pool_module, "REMEASURE_EVERY", 3)
    main = FakeMember("1", 100, 100)
    pool = Pool([main], cap=470 * MB)
    for n in range(7):
        pool.save(b"x", f"{n}.pdf", {})
    assert main.measured == 3  # first save, then after saves 3 and 6


class FakeResponse:
    def __init__(self, status=200, content=b""):
        self.status_code = status
        self.content = content

    def raise_for_status(self):
        if self.status_code >= 400:
            raise RuntimeError(self.status_code)


class FakeSession:
    """Supabase Storage's REST API: objects by path."""

    def __init__(self):
        self.headers, self.objects, self.buckets = {}, {}, []

    def post(self, url, json=None, data=None, timeout=None, headers=None):
        if url.endswith("/storage/v1/bucket"):
            self.buckets.append(json["id"])
            return FakeResponse(200 if len(self.buckets) == 1 else 409)
        self.objects[url.rsplit("/", 1)[1]] = data
        return FakeResponse()

    def get(self, url, timeout=None):
        data = self.objects.get(url.rsplit("/", 1)[1])
        return FakeResponse(200, data) if data is not None else FakeResponse(404)

    def delete(self, url, timeout=None):
        self.objects.pop(url.rsplit("/", 1)[1], None)
        return FakeResponse()


class FakeIndex:
    """The "stored_files" collection."""

    def __init__(self):
        self.docs = {}

    def _match(self, doc, query):
        for key, value in query.items():
            current = doc
            for part in key.split("."):
                current = (current or {}).get(part)
            if current != value:
                return False
        return True

    def replace_one(self, query, doc, upsert=False):
        self.docs[doc["_id"]] = doc

    def find_one(self, query, projection=None):
        return next((d for d in self.docs.values() if self._match(d, query)), None)

    def find(self, query, projection=None):
        return [d for d in self.docs.values() if self._match(d, query)]

    def delete_one(self, query):
        self.docs.pop(query["_id"], None)

    def aggregate(self, pipeline):
        docs = list(self.docs.values())
        for stage in pipeline:
            if "$match" in stage:
                for key, cond in stage["$match"].items():
                    if isinstance(cond, dict) and "$exists" in cond:
                        want = cond["$exists"]
                        docs = [d for d in docs if (key in d) is want]
        return [{"bytes": sum(d["length"] for d in docs)}] if docs else []


def supabase(cap_mb=950):
    return SupabaseMember("https://x.supabase.co", "key", FakeIndex(), cap=cap_mb * MB, session=FakeSession())


def test_supabase_storage_first_with_the_same_kind_of_ids():
    store, main = supabase(), FakeMember("1", 400, 200)
    pool = Pool([store, main], budget=None)
    assert pool.main is main
    file_id = pool.save(b"%PDF-1", "a.pdf", {"contentType": "application/pdf", "sourceUrl": "https://u/a.pdf"})
    assert ObjectId.is_valid(file_id) and main.files == {}
    assert store.session.objects[file_id] == b"%PDF-1"
    assert store.session.headers["Authorization"] == "Bearer key"
    assert pool.find({"metadata.sourceUrl": "https://u/a.pdf"})["_id"] == ObjectId(file_id)
    stream = pool.open(file_id)
    assert stream.read() == b"%PDF-1" and stream.metadata["contentType"] == "application/pdf"
    assert store.db_bytes() == 6
    assert pool.delete(file_id) and store.session.objects == {} and store.index.docs == {}
    assert pool.open(file_id) is None


def test_full_supabase_falls_back_to_atlas():
    store, main = supabase(cap_mb=1), FakeMember("1", 100, 50)
    pool = Pool([store, main])
    pool.save(b"x" * (MB // 2), "a.pdf", {})
    pool.save(b"x" * MB, "b.pdf", {})
    assert len(store.index.docs) == 1 and main.names() == ["b.pdf"]
    assert pool.report()[0].startswith("Supabase Storage: 0.5 MB used of 1 MB")


def test_move_files_from_atlas_to_supabase_keeps_ids():
    store, main = supabase(), FakeMember("1", 480, 300)
    ids = [main.upload(b"x" * 1000, f"{n}.pdf", {"sourceUrl": f"u{n}"}) for n in range(3)]
    pool = Pool([store, main])
    assert pool.move_to_supabase() == (3, 3000)
    assert main.files == {}
    assert sorted(str(i) for i in store.index.docs) == sorted(ids)
    assert pool.open(ids[0]).read() == b"x" * 1000

    # A limit stops it early.
    main2 = FakeMember("1", 480, 300)
    for n in range(3):
        main2.upload(b"x" * MB, f"{n}.pdf", {})
    assert Pool([supabase(), main2]).move_to_supabase(limit_mb=1.5)[0] == 2
    # Nothing to move to without Supabase.
    assert Pool([FakeMember("1", 1, 1)]).move_to_supabase() == (0, 0)


def test_link_only_stores_no_bytes_and_ignores_storage_caps():
    store, main = supabase(cap_mb=0), FakeMember("1", 470, 470)
    pool = Pool([store, main], budget=0)
    url = "https://d101vc9winf8ln.cloudfront.net/syllabuses/115992/original/HIST121.pdf"

    # Regular save fails when storage is full, but link() always succeeds.
    assert pool.save(b"%PDF-1", "a.pdf", {"contentType": "application/pdf"}) is None
    file_id = pool.link(url, "HIST121.pdf", {"contentType": "application/pdf", "sourceUrl": url}, length=123456)
    assert ObjectId.is_valid(file_id)
    assert store.session.objects == {} and main.files == {}

    doc = store.index.docs[ObjectId(file_id)]
    assert doc["filename"] == "HIST121.pdf"
    assert doc["length"] == 123456
    assert doc["metadata"] == {"contentType": "application/pdf", "sourceUrl": url}
    assert doc["link"] == url
    assert isinstance(doc["uploadDate"], datetime) and doc["uploadDate"].tzinfo == timezone.utc

    # Linked records do not count toward Supabase storage usage.
    assert store.db_bytes() == 0
    assert pool.find({"metadata.sourceUrl": url})["_id"] == ObjectId(file_id)
    assert len(pool.find_all({"metadata.sourceUrl": url})) == 1

    # Opening a linked record returns None without calling Supabase Storage.
    def fail_get(*args, **kwargs):
        raise AssertionError("should not fetch linked file from Supabase")

    store.session.get = fail_get
    assert pool.open(file_id) is None

    # Deleting a linked record removes the index doc without calling Supabase Storage delete.
    def fail_delete(*args, **kwargs):
        raise AssertionError("should not delete linked file from Supabase")

    store.session.delete = fail_delete
    assert pool.delete(file_id) is True
    assert store.index.docs == {}


def test_link_only_works_without_supabase_member():
    index = FakeIndex()
    main = FakeMember("1", 470, 470)
    pool = Pool([main], cap=470 * MB, budget=0, stored_files=index)
    url = "https://d101vc9winf8ln.cloudfront.net/syllabuses/118302/original/AE040.pdf"

    file_id = pool.link(url, "AE040.pdf", {"contentType": "application/pdf", "sourceUrl": url}, length=9876)
    assert ObjectId.is_valid(file_id)
    assert main.files == {}
    assert pool.find({"metadata.sourceUrl": url})["_id"] == ObjectId(file_id)
    assert len(pool.find_all({"metadata.sourceUrl": url})) == 1
    assert pool.open(file_id) is None
    assert pool.delete(file_id) is True
    assert pool.find({"metadata.sourceUrl": url}) is None
    assert pool.delete(file_id) is False


def test_copy_linked_keeps_the_id_and_drops_the_link_record():
    index, main = FakeIndex(), FakeMember("1", 100, 100)
    pool = Pool([main], cap=470 * MB, budget=None, stored_files=index)
    url = "https://cs.gmu.edu/~prof/cs310.html"
    file_id = pool.link(url, "cs310.html", {"contentType": "text/html; charset=utf-8", "sourceUrl": url})

    assert pool.copy_linked(file_id, b"<html>CS 310</html>", "cs310.html", {"contentType": "text/html", "sourceUrl": url})
    assert main.files[file_id][1] == b"<html>CS 310</html>"
    assert index.docs == {}  # no longer a link: served from the copy


def test_copy_linked_respects_full_storage():
    index, main = FakeIndex(), FakeMember("1", 470, 470)
    pool = Pool([main], cap=470 * MB, budget=None, stored_files=index)
    file_id = pool.link("https://x.gmu.edu/a.html", "a.html", {"contentType": "text/html"})

    assert pool.copy_linked(file_id, b"<html>x</html>", "a.html", {"contentType": "text/html"}) is False
    assert main.files == {} and ObjectId(file_id) in index.docs


def _site(budget_mb, text_on="2"):
    """A pool with a full first cluster and room on the second, which holds the search text."""
    main, second = FakeMember("1", 400, 120), FakeMember("2", 300, 30)
    main.db, second.db = object(), object()
    pool = Pool([main, second], cap=470 * MB, budget=budget_mb and budget_mb * MB, stored_files=FakeIndex())
    pool.text_db = {"1": main.db, "2": second.db}[text_on]
    return pool, main, second


def test_a_site_with_a_budget_keeps_new_files_off_the_text_cluster():
    pool, main, second = _site(budget_mb=120)
    # The first cluster is at budget and the second is for search text: the usual "full" answer.
    assert pool.save(b"x" * MB, "a.pdf", {}) is None
    link = pool.link("https://x.gmu.edu/a.html", "a.html", {})
    assert pool.copy_linked(link, b"x" * MB, "a.html", {}) is False
    assert main.files == second.files == {}
    assert "no new files" in pool.report()[1] and "no new files" not in pool.report()[0]


def test_files_already_on_the_text_cluster_can_be_read_and_deleted():
    pool, _, second = _site(budget_mb=120)
    file_id = second.upload(b"%PDF-old", "old.pdf", {"sourceUrl": "https://x.gmu.edu/old.pdf"})
    assert pool.find({"metadata.sourceUrl": "https://x.gmu.edu/old.pdf"})["_id"] == file_id
    assert pool.open(file_id).read() == b"%PDF-old"
    assert pool.delete(file_id) is True and second.files == {}


def test_a_site_without_a_budget_still_uses_every_cluster():
    pool, main, second = _site(budget_mb=None)
    main.sizes[0] = 470 * MB
    assert pool.save(b"x" * MB, "a.pdf", {}) is not None
    assert second.names() == ["a.pdf"]


def test_text_on_the_main_cluster_does_not_stop_files_there():
    pool, main, second = _site(budget_mb=130, text_on="1")
    assert pool.save(b"x" * MB, "a.pdf", {}) is not None and main.names() == ["a.pdf"]
    main.sizes[1] = 130 * MB
    pool._usage.clear()
    assert pool.save(b"x" * MB, "b.pdf", {}) is not None and second.names() == ["b.pdf"]


def staging_pool(db_name="syllabus_searcher_staging", budget=120):
    main, second = FakeMember("1", 100, 10), FakeMember("2", 400, 60)
    main.db, second.db = SimpleNamespace(name=db_name), SimpleNamespace(name=db_name)
    index = FakeIndex()
    pool = Pool([main, second], cap=470 * MB, budget=budget and budget * MB, stored_files=index)
    pool.text_db = second.db
    return pool, main, second, index


def test_clearing_the_text_cluster_leaves_a_link_to_each_original():
    pool, main, second, index = staging_pool()
    kept = main.upload(b"main", "m.pdf", {"sourceUrl": "https://cs.gmu.edu/m.pdf"})
    gone = second.upload(b"copy", "a.pdf", {"sourceUrl": "https://cs.gmu.edu/a.pdf", "contentType": "application/pdf"})
    upload = second.upload(b"student", "u.pdf", {"contentType": "application/pdf"})

    assert pool.clear_text_cluster(dry_run=True) == (1, 4, 1)
    assert pool.open(gone) is not None

    assert pool.clear_text_cluster() == (1, 4, 1)
    assert pool.open(gone) is None
    link = index.find_one({"_id": ObjectId(gone)})
    assert link["link"] == "https://cs.gmu.edu/a.pdf" and link["metadata"]["contentType"] == "application/pdf"
    # A file with no public original stays, and so does everything on the main cluster.
    assert pool.open(upload) is not None and pool.open(kept) is not None


def test_only_staging_can_clear_the_text_cluster():
    for pool, _, second, _ in (staging_pool(db_name="syllabus_searcher"), staging_pool(budget=None)):
        second.upload(b"copy", "a.pdf", {"sourceUrl": "https://cs.gmu.edu/a.pdf"})
        with pytest.raises(ValueError):
            pool.clear_text_cluster()
        assert second.names() == ["a.pdf"]
