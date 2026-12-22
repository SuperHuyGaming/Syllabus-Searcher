"""Every writer of "syllabus_text" keeps only the start of the text, still reads all of it for
summaries and hashes, and stops when the cluster TEXT_CLUSTER points to is full."""

import io
from datetime import datetime, timezone

from bson import ObjectId

import scrape
from syllabus_scraper import listings, ocr, rules, search, store as store_module, textsize
from syllabus_scraper.pool import MB, text_full
from syllabus_scraper.store import Store
from syllabus_scraper.text import STORED_CHARS
from tests import test_listings, test_ocr, test_search, test_status, test_text_cluster

# The grading section comes after the stored part, so only a reader of the whole text sees it.
LONG = "CS 310 Fall 2024 syllabus. Office hours: Mon. Attendance is required. " + "filler " * 3_000
TAIL = "Grading: Homework 20% Quizzes 30% Final Exam 50%."
LONG_HTML = f"<!doctype html><html><body><p>{LONG}{TAIL}</p></body></html>".encode()


class Cluster:
    cap = 470 * MB

    def __init__(self, name, used_mb, db=None):
        self.name, self.used_mb, self.db, self.measured = name, used_mb, db, 0

    def cluster_bytes(self):
        self.measured += 1
        return self.used_mb * MB


class Clusters:
    """The pool's clusters: a roomy main one, and the one with the search text."""

    stored_files = None

    def __init__(self, text_mb, files=None, text_db=None):
        self.main = Cluster("1", 100, object())
        self.text = Cluster("2", text_mb, text_db if text_db is not None else object())
        self.clusters = [self.main, self.text]
        self.files = files or {}

    def report(self):
        return []

    def open(self, file_id):
        if file_id not in self.files:
            return None
        stream = io.BytesIO(self.files[file_id])
        stream.metadata = {"contentType": "text/html"}
        return stream


def test_text_full_measures_the_cluster_text_cluster_points_to():
    store = type("S", (), {})()
    store.pool = Clusters(471)
    store.text_db = store.pool.text.db
    assert text_full(store) == ("the search-text database (cluster 2) is over its limit: "
                                "471.0 MB used, limit 470 MB")
    store.pool.text.used_mb = 430
    assert text_full(store) == ""
    store.pool.text.used_mb = 471
    store.text_db = store.pool.main.db  # TEXT_CLUSTER=1
    assert text_full(store) == ""
    assert text_full(type("S", (), {})()) == ""  # can't be measured


def test_listings_store_the_start_and_summarize_all_of_it(monkeypatch):
    test_listings.fake_fetch(monkeypatch, data=b"%PDF-1.4 " + LONG.encode() + TAIL.encode())
    store = test_listings.FakeStore()
    assert listings.save_one(store, None, test_listings.listed("MATH113", test_listings.SPRING)) == "saved"
    (doc,), (summary,) = store.texts.values(), store.summaries.values()
    assert 6_000 < len(doc["text"]) <= STORED_CHARS and TAIL not in doc["text"]
    assert summary[1]["grading"][0] == {"item": "Homework", "weight": "20%"}


def test_search_stores_the_start_and_hashes_and_summarizes_all_of_it():
    url = "https://cs.gmu.edu/cs310.html"
    store = test_search.FakeStore()
    session = test_search.FakeSession(downloads={url: (LONG_HTML, "text/html")})
    hashes = set()
    outcome = search._process_result(
        store, session, {"link": url}, school="gmu", display_code="CS 310", compact_code="CS310", delay=0,
        sleep=lambda s: None, now=datetime(2026, 12, 22, tzinfo=timezone.utc), seen_urls=set(), seen_hashes=hashes)
    assert outcome == "copied"
    (doc,), (summary,) = store.texts.values(), store.summaries.values()
    assert len(doc["text"]) <= STORED_CHARS and TAIL not in doc["text"]
    assert {doc["textHash"]} == hashes == {search.compute_text_hash(LONG + TAIL)}
    assert summary[1]["grading"]


def _index_store(files, text_mb):
    store = Store.__new__(Store)
    store.db, store.text_db = test_text_cluster.FakeDb(), test_text_cluster.FakeDb()
    store.pool = Clusters(text_mb, files, store.text_db)
    offering = {"code": "CS310", "title": "Data Structures", "termKey": "2024-3", "termLabel": "Fall 2024",
                "section": "001", "instructors": ["Doe, J"], "source": "gmu-cs", "topic": "Robotics"}
    store.offerings_by_file = lambda: {file_id: [offering] for file_id in files}
    return store


def test_index_text_stores_the_start_with_the_topic_and_stops_when_full(caplog):
    store = _index_store({"f1": LONG_HTML}, 411)
    assert store.index_text() == 1
    text = store.text_db["syllabus_text"].docs["f1"]["text"]
    assert text.startswith("Robotics\nCS 310") and len(text) <= STORED_CHARS

    store = _index_store({"f1": LONG_HTML, "f2": LONG_HTML}, 471)
    assert store.index_text() == 0
    assert store.text_db["syllabus_text"].docs == {}
    assert "Not making more syllabi searchable: the search-text database (cluster 2)" in caplog.text


def _ocr_store(count):
    ids = [str(ObjectId()) for _ in range(count)]
    docs = [{"_id": i, "codes": ["CS310"], "termKey": "2024-3", "text": "", "topic": "Robotics"} for i in ids]
    return ids, test_ocr.Store(docs, {i: b"%PDF-scan" for i in ids})


def test_ocr_stores_the_start_and_summarizes_all_of_it(monkeypatch):
    summarized = []
    monkeypatch.setattr(rules, "summarize", lambda text: summarized.append(text))
    (file_id,), store = _ocr_store(1)
    ocr.run(store, None, read=lambda data: LONG + TAIL)
    doc = store.db["syllabus_text"].docs[file_id]
    assert doc["text"].startswith("Robotics\nCS 310") and len(doc["text"]) <= STORED_CHARS
    assert doc["ocr"]["chars"] == len(LONG + TAIL) and summarized == [LONG + TAIL]


def test_ocr_stops_when_the_text_cluster_is_full_and_tries_again_later(monkeypatch, caplog):
    _, store = _ocr_store(2)
    monkeypatch.setattr(ocr, "text_full", lambda store: "the search-text database (cluster 2) is over its limit")
    assert ocr.run(store, None, read=lambda data: LONG)["tried"] == 0
    assert all("ocr" not in d for d in store.db["syllabus_text"].docs.values())  # still a candidate
    assert "OCR: stopped, the search-text database (cluster 2)" in caplog.text
    # A preview writes nothing, so it still runs.
    assert ocr.run(store, None, preview=True, read=lambda data: LONG)["tried"] == 2


def _search_store(codes):
    return test_search.FakeStore(coverage_doc={"_id": "gmu", "school": "gmu", "departments": [
        {"dept": "CS", "courses": len(codes), "missingCourses": codes}]})


def test_search_spends_no_query_when_the_text_cluster_is_full(monkeypatch, caplog):
    monkeypatch.setattr(search, "text_full", lambda store: "the search-text database (cluster 2) is over its limit")
    session = test_search.FakeSession()
    with caplog.at_level("INFO", logger="scraper"):
        counts = search.run_search(_search_store(["CS 310"]), api_key="k", cx="c", session=session, sleep=lambda s: None)
    assert counts["queries"] == 0 and counts["full"] is True and session.search_calls == []
    assert "search report: - The search-text database (cluster 2) is over its limit" in caplog.text


def test_search_stops_between_courses_once_the_text_cluster_fills_up(monkeypatch):
    answers = ["", "the search-text database (cluster 2) is over its limit"]
    monkeypatch.setattr(search, "text_full", lambda store: answers.pop(0))
    monkeypatch.setattr(listings, "ROOM_CHECK_EVERY", 1)
    monkeypatch.setattr(search, "_process_result", lambda *a, **k: "linked")
    monkeypatch.setattr(search, "google_search", lambda *a, **k: [{"link": "https://cs.gmu.edu/a.pdf"}])
    counts = search.run_search(_search_store(["CS 310", "CS 321"]), api_key="k", cx="c",
                               session=test_search.FakeSession(), sleep=lambda s: None)
    assert counts["saved"] == 1 and counts["searched"] == 1 and counts["full"] is True


def _run_sources(monkeypatch, text_mb, main_mb=100):
    """The sources that got as far as saving, with the clusters at these sizes."""
    fake = test_status.FakeStore()
    fake.pool = Clusters(text_mb)
    fake.pool.main.used_mb = main_mb
    fake.text_db = fake.pool.text.db
    ran = []
    monkeypatch.setattr(scrape, "Store", lambda: fake)
    monkeypatch.setattr(scrape, "load_dotenv", lambda: None)
    monkeypatch.setattr(scrape, "listing_rows", lambda *a: ran.append("cs") or iter([]))
    monkeypatch.setattr(scrape, "filename_rows", lambda *a: iter([]))
    for name in ("math", "chss"):
        monkeypatch.setitem(scrape.LISTING_SOURCES, name, lambda fetcher, since, name=name, **kw: ran.append(name) or [])

    def save_all(*args, room_left, **kwargs):
        assert room_left() is True
        return {"saved": 0, "exists": 0, "skipped": 0}

    monkeypatch.setattr(scrape.listings, "save_all", save_all)
    assert scrape.main(["--no-catalog", "--sources", "cs,math,chss"]) == 0
    return ran


def test_sources_stop_when_the_text_cluster_is_full(monkeypatch, caplog):
    # Every source, link-only ones too, may fill the text cluster to its normal cap.
    assert _run_sources(monkeypatch, 469) == ["cs", "math", "chss"]
    assert _run_sources(monkeypatch, 471) == []
    assert "math: not saving more syllabi, the search-text database (cluster 2)" in caplog.text


def test_link_only_sources_leave_room_for_uploads_on_the_main_cluster(monkeypatch, caplog):
    assert _run_sources(monkeypatch, 300, main_mb=430) == ["cs", "math"]
    assert "chss: not saving more syllabi, the main database is over 420 MB" in caplog.text


def test_store_tells_the_pool_which_cluster_holds_the_text(monkeypatch):
    pool = Clusters(300)
    monkeypatch.setattr(store_module.Pool, "from_env", lambda: pool)
    monkeypatch.setattr(store_module, "get_text_db", lambda *a, **k: pool.text.db)
    monkeypatch.setattr(store_module.boto3, "resource", lambda *a, **k: type("D", (), {"Table": lambda self, n: None})())
    assert Store().pool.text_db is pool.text.db


def test_text_size_errors_never_show_the_server(monkeypatch, caplog, capsys):
    """The workflow's logs are public, and driver errors can name the server."""
    def broken(cluster):
        raise RuntimeError("mongodb+srv://user:secret@cluster0.example.net")

    monkeypatch.setattr(scrape, "load_dotenv", lambda: None)
    monkeypatch.setattr(scrape, "cluster_db", broken)
    assert scrape.main(["--text-sizes"]) == 1
    printed = caplog.text + "".join(capsys.readouterr())
    assert "RuntimeError" in printed and "example.net" not in printed and "secret" not in printed


def test_text_size_report_only_reads():
    class Db(dict):
        def command(self, name, *args):
            assert name in ("dbStats", "collStats")
            if args == ("system.views",):
                raise RuntimeError("not allowed on cluster0.example.net")
            return {"dataSize": 2 * MB, "indexSize": MB, "count": 3, "size": 2 * MB, "totalIndexSize": MB}

        def list_collection_names(self):
            return list(self)

    class ReadOnly:
        def find(self, query, projection):
            return iter([{"text": "a" * 13_000}, {"text": "a" * 13_000}, {"text": "short"}, {}])

    class Client(dict):
        def list_database_names(self):
            return ["admin", *self]

    lines = textsize.report(Client(site=Db({"syllabus_text": ReadOnly(), "system.views": None})))
    assert lines[0] == "site: 2.0 MB data, 1.0 MB indexes"
    assert any("saved texts: 4" in line and "1 exact duplicates" in line for line in lines)
    assert any("cap 12000: 2 longer (50%)" in line for line in lines)
    assert any("cap 15000: 0 longer" in line for line in lines)
    assert "  system.views: can't be measured (RuntimeError)" in lines
    # Names and numbers only: no syllabus text, no server.
    assert not any("aaaa" in line or "short" in line or "example.net" in line for line in lines)
