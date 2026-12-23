from datetime import date, datetime, timedelta, timezone
import io
import re
import zipfile

import pytest

from syllabus_scraper import search, sources
from syllabus_scraper.listings import MAX_FILE_BYTES


def make_docx_bytes(text):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        xml = (
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
            f"<w:body><w:p><w:r><w:t>{text}</w:t></w:r></w:p></w:body>"
            "</w:document>"
        )
        zf.writestr("word/document.xml", xml.encode("utf-8"))
    return buf.getvalue()


VALID_HTML = (
    b"<!doctype html><html><body>"
    b"<h1>CS 310 Data Structures - Fall 2024</h1>"
    b"<p>Section: 002</p>"
    b"<p>Instructor: Dr. Jane Doe</p>"
    b"<p>Grading: Homework 30%, Exams 70%. Office hours: Tue 2-4pm. Attendance is required.</p>"
    b"</body></html>"
)

VALID_PDF = b"%PDF-1.4 CS 310 Spring 2025 Grading: Exams 100% Office Hours: Mon 1-3pm Attendance required."


class FakeMongoCollection:
    def __init__(self, docs=None):
        self.docs = list(docs or [])
        self.indexes = []

    def create_index(self, keys, **kwargs):
        if (keys, kwargs) not in self.indexes:  # like MongoDB: creating an existing index is a no-op
            self.indexes.append((keys, kwargs))

    def insert_one(self, doc):
        self.docs.append(dict(doc))

    def _match(self, doc, filt):
        if not filt:
            return True
        for k, v in filt.items():
            if isinstance(v, dict) and "$gte" in v:
                if doc.get(k) is None or doc.get(k) < v["$gte"]:
                    return False
            elif doc.get(k) != v:
                return False
        return True

    def find(self, filt=None, projection=None):
        return [d for d in self.docs if self._match(d, filt)]

    def find_one(self, filt=None, projection=None):
        for d in self.docs:
            if self._match(d, filt):
                return d
        return None

    def replace_one(self, filt, doc, upsert=False):
        for i, d in enumerate(self.docs):
            if self._match(d, filt):
                self.docs[i] = dict(doc)
                return
        if upsert:
            self.docs.append(dict(doc))

    def update_one(self, filt, update, upsert=False):
        target = self.find_one(filt)
        if target is None:
            if not upsert:
                return
            target = dict(filt)
            self.docs.append(target)
        if "$set" in update:
            target.update(update["$set"])
        if "$inc" in update:
            for k, v in update["$inc"].items():
                target[k] = target.get(k, 0) + v


class FakeStore:
    def __init__(
        self, coverage_doc=None, search_usage=None, search_state=None, syllabus_text=None, full=False, requests=None, daily=None, courses=None
    ):
        self.db = {
            "coverage": FakeMongoCollection([coverage_doc] if coverage_doc else []),
            "courses": FakeMongoCollection(courses or []),
            "syllabus_text": FakeMongoCollection(syllabus_text or []),
            "search_usage": FakeMongoCollection(search_usage or []),
            "search_state": FakeMongoCollection(search_state or []),
            "search_log": FakeMongoCollection([]),
            "search_rejects": FakeMongoCollection([]),
            "syllabus_hints": FakeMongoCollection([]),
            "syllabus_requests": FakeMongoCollection(requests or []),
            "analytics_daily": FakeMongoCollection(daily or []),
        }
        self.full = full
        self.files = {}
        self.linked = {}
        self.copied = {}
        self.offerings = []
        self.texts = {}
        self.summaries = {}

    def is_curated(self, url):
        return "curated" in url

    def file_for(self, url):
        return self.files.get(url)

    def link_file(self, url, content_type, length=0, filename=None):
        fid = f"{len(self.files) + 1:024x}"
        self.files[url] = (fid, content_type)
        self.linked[url] = (fid, content_type, length)
        return fid

    def save_file(self, data, url, content_type):
        if self.full:
            return None
        fid = f"{len(self.files) + 1:024x}"
        self.files[url] = (fid, content_type)
        self.copied[url] = (fid, content_type, len(data))
        return fid

    def course_title(self, code):
        return {"CS310": "Data Structures"}.get(code)

    def save_offering(self, dept, code, row, file_id, content_type, url):
        self.offerings.append((dept, code, row, file_id, content_type, url))

    def save_text(self, file_id, doc):
        self.texts[file_id] = doc
        self.db["syllabus_text"].replace_one({"_id": file_id}, {"_id": file_id, **doc}, upsert=True)

    def save_summary(self, file_id, summary, provider):
        self.summaries[file_id] = (provider, summary)


class FakeResponse:
    def __init__(self, status_code=200, json_data=None, content=b"", headers=None):
        self.status_code = status_code
        self._json = json_data
        self.content = content
        self.headers = headers or {}

    def json(self):
        return self._json

    def iter_content(self, size):
        yield self.content

    def close(self):
        pass


class FakeSession:
    def __init__(self, search_responses=None, downloads=None):
        self.headers = {}
        self.search_responses = search_responses or {}
        self.downloads = downloads or {}
        self.search_calls = []
        self.download_calls = []

    def get(self, url, params=None, timeout=30, stream=False):
        if url == search.CUSTOM_SEARCH_URL:
            q = params["q"]
            self.search_calls.append(dict(params))
            items = self.search_responses.get(q, [])
            return FakeResponse(200, json_data={"items": items})
        self.download_calls.append(url)
        if url in self.downloads:
            content, ct = self.downloads[url]
            return FakeResponse(200, content=content, headers={"Content-Type": ct})
        return FakeResponse(404)


def test_validate_budget_enforces_free_quota_cap():
    assert search.validate_budget(0) == 0
    assert search.validate_budget(95) == 95
    assert search.validate_budget(100) == 100
    with pytest.raises(ValueError):
        search.validate_budget(101)
    with pytest.raises(ValueError):
        search.validate_budget(-1)


def test_classify_host_and_wayback_normalization():
    assert search.classify_host("https://cs.gmu.edu/media/CS310.pdf") == "link"
    assert search.classify_host("https://gmu.edu/syllabus.html") == "link"
    assert search.classify_host("https://d101vc9winf8ln.cloudfront.net/syllabuses/1/CS310.pdf") == "link"
    assert search.classify_host("https://web.archive.org/web/20230101000000/https://cs.gmu.edu/a.pdf") == "wayback"
    for host in ("sites.google.com", "docs.google.com", "drive.google.com", "github.com", "gmu.box.com", "archive.org"):
        assert search.classify_host(f"https://{host}/path/syllabus.pdf") == "copy"
    assert search.classify_host("https://www.studocu.com/en-us/document/gmu/cs310") == "hint"
    assert search.classify_host("https://www.coursehero.com/file/12345/CS310/") == "hint"
    assert search.classify_host("https://example.com/random.pdf") is None

    assert (
        search.normalize_wayback_url("https://web.archive.org/web/20230501120000/https://cs.gmu.edu/CS310.pdf")
        == "https://web.archive.org/web/20230501120000id_/https://cs.gmu.edu/CS310.pdf"
    )
    assert (
        search.normalize_wayback_url("https://web.archive.org/web/20230501120000id_/https://cs.gmu.edu/CS310.pdf")
        == "https://web.archive.org/web/20230501120000id_/https://cs.gmu.edu/CS310.pdf"
    )
    assert search.normalize_wayback_url("https://web.archive.org/") is None


def test_budget_tracker_persists_across_runs():
    store = FakeStore()
    today = date(2026, 11, 28)
    t1 = search.BudgetTracker(store.db, limit=3, today=today)
    assert t1.remaining() == 3
    assert t1.spend() is True
    assert t1.spend() is True
    assert t1.remaining() == 1

    # Second run on the same day shares the same Mongo search_usage doc
    t2 = search.BudgetTracker(store.db, limit=3, today=today)
    assert t2.used() == 2
    assert t2.remaining() == 1
    assert t2.spend() is True
    assert t2.spend() is False
    assert store.db["search_usage"].find_one({"_id": "2026-11-28"}) == {"_id": "2026-11-28", "queries": 3}


def test_select_targets_departments_take_turns_least_covered_first_and_respect_90_day_cooldown():
    now = datetime(2026, 11, 28, 12, 0, 0, tzinfo=timezone.utc)
    cov = {
        "_id": "gmu",
        "school": "gmu",
        "totals": {"courses": 80, "withSyllabi": 40, "withoutSyllabi": 4},
        "departments": [
            {"dept": "HIST", "courses": 20, "withSyllabi": 10, "withoutSyllabi": 1, "missingCourses": ["HIST 100"]},
            {"dept": "CS", "courses": 60, "withSyllabi": 57, "withoutSyllabi": 3, "missingCourses": ["CS 321", "CS 112", "CS 310"]},
        ],
    }
    state = [
        {"_id": "gmu:CS 112", "school": "gmu", "code": "CS 112", "lastSearched": now - timedelta(days=30), "ok": True},
        {"_id": "gmu:CS 310", "school": "gmu", "code": "CS 310", "lastSearched": now - timedelta(days=91), "ok": True},
        # Written by a run whose API calls all failed (no "ok"): not a real search, so no cooldown.
        {"_id": "gmu:CS 321", "school": "gmu", "code": "CS 321", "lastSearched": now - timedelta(days=1)},
    ]
    store = FakeStore(coverage_doc=cov, search_state=state)
    targets = search.select_targets(store.db, school="gmu", now=now)
    # First turn: HIST (50% covered) before CS (95%); then CS's next course; CS 112 skipped (<90d),
    # CS 310 included (>90d), CS 321's failed search doesn't count.
    assert targets == ["HIST 100", "CS 310", "CS 321"]


def test_select_targets_lets_departments_take_turns_within_a_level():
    cov = {
        "_id": "gmu",
        "school": "gmu",
        "departments": [
            {"dept": "MUSI", "courses": 259, "missingCourses": ["MUSI 103", "MUSI 101", "MUSI 102"]},
            {"dept": "BIOL", "courses": 120, "missingCourses": ["BIOL 101", "BIOL 102"]},
        ],
    }
    targets = search.select_targets(FakeStore(coverage_doc=cov).db, school="gmu")
    assert targets == ["MUSI 101", "BIOL 101", "MUSI 102", "BIOL 102", "MUSI 103"]


def test_select_targets_searches_requested_then_viewed_courses_first():
    now = datetime(2026, 11, 28, 12, 0, 0, tzinfo=timezone.utc)
    cov = {
        "_id": "gmu",
        "school": "gmu",
        "departments": [
            {"dept": "CS", "courses": 60, "missingCourses": ["CS 110", "CS 211", "CS 695"]},
            {"dept": "MATH", "courses": 40, "missingCourses": ["MATH 046", "MATH 113", "MATH 446"]},
        ],
    }
    requests = [
        {"_id": "CS695", "school": "gmu", "count": 2},
        {"_id": "MATH446", "school": "gmu", "count": 5},
        {"_id": "unc:COMP110", "school": "unc", "count": 9},  # another school: ignored
    ]
    daily = [
        {"_id": "2026-11-20", "courses": {"CS211": 3, "MATH113": 1}},
        {"_id": "2026-11-27", "courses": {"MATH113": 4}},
        {"_id": "2026-05-01", "courses": {"CS110": 50}},  # older than 90 days: ignored
    ]
    store = FakeStore(coverage_doc=cov, requests=requests, daily=daily)
    targets = search.select_targets(store.db, school="gmu", now=now)
    # Requests (5, 2), then views (MATH 113: 5, CS 211: 3), then the rest by level;
    # non-credit MATH 046 is skipped by _should_skip_course.
    assert targets == ["MATH 446", "CS 695", "MATH 113", "CS 211", "CS 110"]


class ErrorSession(FakeSession):
    """Custom Search answers every query with the given status and Google-style error body."""

    def __init__(self, status, message="API key not valid. Please pass a valid API key.", reason="badRequest"):
        super().__init__()
        self.status = status
        self.body = {"error": {"code": status, "message": message, "errors": [{"reason": reason}]}}

    def get(self, url, params=None, timeout=30, stream=False):
        if url == search.CUSTOM_SEARCH_URL:
            self.search_calls.append(dict(params))
            return FakeResponse(self.status, json_data=self.body)
        return super().get(url, params=params, timeout=timeout)


def _three_missing_cs():
    return {
        "_id": "gmu",
        "school": "gmu",
        "totals": {"courses": 3, "withSyllabi": 0, "withoutSyllabi": 3},
        "departments": [
            {"dept": "CS", "courses": 3, "withSyllabi": 0, "withoutSyllabi": 3, "missingCourses": ["CS 101", "CS 102", "CS 103"]},
        ],
    }


def test_google_search_error_carries_googles_message():
    with pytest.raises(search.SearchError) as exc:
        search.google_search(ErrorSession(400), "q", api_key="k", cx="c")
    assert exc.value.status == 400 and exc.value.fatal
    assert "API key not valid" in str(exc.value) and "badRequest" in str(exc.value)

    with pytest.raises(search.SearchError) as exc:
        search.google_search(ErrorSession(503, message="Backend Error", reason="backendError"), "q", api_key="k", cx="c")
    assert not exc.value.fatal


def test_refused_api_stops_run_without_cooldown(caplog):
    store = FakeStore(coverage_doc=_three_missing_cs())
    session = ErrorSession(400)
    with caplog.at_level("WARNING"):
        counts = search.run_search(store, budget=20, api_key="k", cx="c", session=session, sleep=lambda _: None)
    # One refused query is enough: the rest of the budget is kept and no course is put on cooldown.
    assert counts["queries"] == 1 and counts["errors"] == 1 and counts["searched"] == 0
    assert len(session.search_calls) == 1
    assert store.db["search_state"].docs == []
    assert "API key not valid" in caplog.text


def test_transient_api_error_skips_course_without_cooldown():
    store = FakeStore(coverage_doc=_three_missing_cs())
    session = ErrorSession(503, message="Backend Error", reason="backendError")
    counts = search.run_search(store, budget=20, api_key="k", cx="c", session=session, sleep=lambda _: None)
    # Three failures in a row stop the run (search.MAX_FAILURES_IN_A_ROW); none is marked searched.
    assert counts["queries"] == 3 and counts["errors"] == 3 and counts["searched"] == 0
    assert store.db["search_state"].docs == []


def test_verify_syllabus_handles_html_pdf_docx_and_rejects_invalid(monkeypatch):
    monkeypatch.setattr(search, "extract_text", lambda data, ct: data.decode("latin-1"))

    # Valid HTML
    res_html = search.verify_syllabus(VALID_HTML, "https://cs.gmu.edu/cs310.html", "CS310")
    assert res_html is not None
    assert res_html[0] == "text/html; charset=utf-8"

    # Valid PDF
    res_pdf = search.verify_syllabus(VALID_PDF, "https://cs.gmu.edu/cs310.pdf", "CS310")
    assert res_pdf is not None and res_pdf[0] == "application/pdf"

    # Valid DOCX
    docx_bytes = make_docx_bytes("CS 310 Syllabus Fall 2024 Grading policy: 100% Exams Textbook: CLRS")
    res_docx = search.verify_syllabus(docx_bytes, "https://github.com/u/r/cs310.docx", "CS310")
    assert res_docx is not None and res_docx[0] == search.DOCX_CONTENT_TYPE

    # Rejects missing course code
    no_course = b"<html><body>Grading: 50% exams. Office hours: Mon 2pm.</body></html>"
    assert search.verify_syllabus(no_course, "https://cs.gmu.edu/page.html", "CS310") is None

    # Rejects fewer than 2 syllabus keywords
    one_kw = b"<html><body>CS 310 page mentioning grading only.</body></html>"
    assert search.verify_syllabus(one_kw, "https://cs.gmu.edu/page.html", "CS310") is None

    # Rejects pages that aren't about the course: another course that needs it, minutes, a program sheet
    rules = b" Grading policy: exams 100%. Office hours: Mon. Attendance is required. Textbook: none."
    needs_it = b"<html><body>CS 483 Algorithms." + rules + b" Weekly topics." * 100 + b" Prerequisite: CS 310.</body></html>"
    assert search.verify_syllabus(needs_it, "https://cs.gmu.edu/cs483.html", "CS483")
    assert search.verify_syllabus(needs_it, "https://cs.gmu.edu/cs483.html", "CS310") is None
    sheet = b"<html><body>BS degree: CS 310 (3 credits). See the grading and attendance rules in the catalog.</body></html>"
    assert search.verify_syllabus(sheet, "https://cs.gmu.edu/bs.html", "CS310") is None

    # Rejects oversized file
    oversized = b"%PDF-1.4 CS 310 grading office hours " + b"x" * MAX_FILE_BYTES
    assert search.verify_syllabus(oversized, "https://cs.gmu.edu/big.pdf", "CS310") is None


def test_run_search_host_policies_hints_wayback_dedupe_and_politeness(monkeypatch):
    monkeypatch.setattr(search, "extract_text", lambda data, ct: data.decode("latin-1"))
    now = datetime(2026, 11, 28, 12, 0, 0, tzinfo=timezone.utc)
    cov = {
        "_id": "gmu",
        "school": "gmu",
        "totals": {"courses": 2, "withSyllabi": 0, "withoutSyllabi": 2},
        "departments": [
            {"dept": "CS", "courses": 2, "withSyllabi": 0, "withoutSyllabi": 2, "missingCourses": ["CS 310", "CS 321"]},
        ],
    }
    store = FakeStore(coverage_doc=cov)

    gmu_url = "https://cs.gmu.edu/media/cs310.html"
    wayback_raw = "https://web.archive.org/web/20230501000000/https://cs.gmu.edu/old310.pdf"
    wayback_id = "https://web.archive.org/web/20230501000000id_/https://cs.gmu.edu/old310.pdf"
    github_url = "https://github.com/prof/cs321/blob/main/syllabus.docx"
    studocu_url = "https://www.studocu.com/en-us/document/gmu/cs310/12345"
    coursehero_url = "https://www.coursehero.com/file/999/CS310-Syllabus/"

    cs321_docx = make_docx_bytes(
        "CS 321 Software Engineering Grading: Projects 60% Attendance 10% Prerequisite: CS 310"
    )

    session = FakeSession(
        search_responses={
            '"CS 310" syllabus "George Mason"': [
                {"link": studocu_url, "title": "CS 310 Syllabus - Studocu", "snippet": "CS 310 Fall 2024"},
                {"link": coursehero_url, "title": "CS 310 - CourseHero", "snippet": "Syllabus"},
                {"link": gmu_url, "title": "CS 310", "snippet": "Data Structures"},
                # Same text as gmu_url under a different GMU URL -> deduped by text hash!
                {"link": "https://cs.gmu.edu/media/cs310-copy.html", "title": "CS 310 copy", "snippet": ""},
                {"link": wayback_raw, "title": "Archived CS 310", "snippet": "Spring 2025"},
            ],
            # CS 321: primary returns nothing -> fallback query runs!
            '"CS 321" syllabus "George Mason"': [],
            "CS321 syllabus gmu": [
                {"link": github_url, "title": "CS 321 Syllabus", "snippet": "Syllabus for Spring 2024"},
            ],
        },
        downloads={
            gmu_url: (VALID_HTML, "text/html"),
            "https://cs.gmu.edu/media/cs310-copy.html": (VALID_HTML, "text/html"),
            wayback_id: (VALID_PDF, "application/pdf"),
            github_url: (cs321_docx, search.DOCX_CONTENT_TYPE),
        },
    )

    sleeps = []
    counts = search.run_search(
        store,
        school="gmu",
        budget=10,
        delay=0.2,  # must be clamped to >= 1.0s
        api_key="fake-key",
        cx="fake-cx",
        session=session,
        sleep=sleeps.append,
        now=now,
    )

    # User-Agent set to scraper UA
    assert session.headers["User-Agent"] == sources.USER_AGENT
    # Politeness: every download slept at least 1.0s
    assert len(sleeps) == 4 and all(s >= 1.0 for s in sleeps)

    # Studocu & CourseHero were NEVER fetched!
    assert studocu_url not in session.download_calls
    assert coursehero_url not in session.download_calls
    # Wayback was fetched via id_ raw URL, never the toolbar URL
    assert wayback_id in session.download_calls
    assert wayback_raw not in session.download_calls

    # Queries: CS 310 used primary only (found results); CS 321 used primary + fallback
    assert [c["q"] for c in session.search_calls] == [
        '"CS 310" syllabus "George Mason"',
        '"CS 321" syllabus "George Mason"',
        "CS321 syllabus gmu",
    ]
    assert counts["queries"] == 3
    assert counts["searched"] == 2
    assert counts["hints"] == 2
    assert counts["linked"] == 1  # wayback_id (cs310-copy deduped by text hash)
    assert counts["copied"] == 2  # github_url, and gmu_url: web pages are copied, they go away
    assert counts["saved"] == 3

    # Verify LINK-ONLY vs COPY routing
    assert gmu_url in store.copied and gmu_url not in store.linked
    assert wayback_id in store.linked and wayback_id not in store.copied
    assert github_url in store.copied and github_url not in store.linked

    # Verify hints saved in syllabus_hints
    hints = store.db["syllabus_hints"].docs
    assert len(hints) == 2
    assert {h["host"] for h in hints} == {"www.studocu.com", "www.coursehero.com"}
    assert all(h["code"] == "CS 310" and h["school"] == "gmu" for h in hints)

    # Verify metadata parsing & source name
    by_url = {url: row for _, _, row, _, _, url in store.offerings}
    assert by_url[gmu_url].source == "gmu-search"
    assert by_url[gmu_url].term.label == "Fall 2024"
    assert by_url[gmu_url].section == "002"
    assert by_url[gmu_url].instructors == ["Doe, Jane"]
    # CS 321 DOCX had no term in text -> picked up "Spring 2024" from snippet!
    assert by_url[github_url].term.label == "Spring 2024"
    assert by_url[github_url].source == "gmu-search"

    # Verify search_state updated for both courses
    assert store.db["search_state"].find_one({"_id": "gmu:CS 310"})["lastSearched"] == now
    assert store.db["search_state"].find_one({"_id": "gmu:CS 321"})["lastSearched"] == now


def test_unknown_term_fallback_when_no_term_found(monkeypatch):
    monkeypatch.setattr(search, "extract_text", lambda data, ct: data.decode("latin-1"))
    cov = {
        "_id": "gmu",
        "school": "gmu",
        "totals": {"courses": 1, "withSyllabi": 0, "withoutSyllabi": 1},
        "departments": [{"dept": "CS", "courses": 1, "withSyllabi": 0, "withoutSyllabi": 1, "missingCourses": ["CS 310"]}],
    }
    store = FakeStore(coverage_doc=cov)
    url = "https://cs.gmu.edu/syllabus.html"
    no_term_html = b"<html><body>CS 310 Grading policy: 100% exams. Attendance required.</body></html>"
    session = FakeSession(
        search_responses={'"CS 310" syllabus "George Mason"': [{"link": url, "title": "CS 310", "snippet": "Syllabus"}]},
        downloads={url: (no_term_html, "text/html")},
    )
    counts = search.run_search(store, budget=5, api_key="k", cx="c", session=session, sleep=lambda _: None)
    assert counts["saved"] == 1
    row = store.offerings[0][2]
    assert row.term.label == "Unknown term"
    assert row.term.key == "0000-0"


def test_dry_run_makes_no_api_calls_or_writes():
    cov = {
        "_id": "gmu",
        "school": "gmu",
        "totals": {"courses": 1, "withSyllabi": 0, "withoutSyllabi": 1},
        "departments": [{"dept": "CS", "courses": 1, "withSyllabi": 0, "withoutSyllabi": 1, "missingCourses": ["CS 310"]}],
    }
    store = FakeStore(coverage_doc=cov)
    session = FakeSession()
    counts = search.run_search(store, budget=5, dry_run=True, session=session, sleep=lambda _: None)
    assert counts["queries"] == 0 and counts["saved"] == 0
    assert session.search_calls == [] and session.download_calls == []
    assert store.db["search_usage"].docs == []
    assert store.db["search_state"].docs == []
    assert store.offerings == []


def test_budget_exhaustion_stops_cleanly():
    cov = {
        "_id": "gmu",
        "school": "gmu",
        "totals": {"courses": 3, "withSyllabi": 0, "withoutSyllabi": 3},
        "departments": [
            {"dept": "CS", "courses": 3, "withSyllabi": 0, "withoutSyllabi": 3, "missingCourses": ["CS 101", "CS 102", "CS 103"]},
        ],
    }
    now = datetime(2026, 11, 28, 12, 0, 0, tzinfo=timezone.utc)
    store = FakeStore(
        coverage_doc=cov,
        search_usage=[{"_id": "2026-11-28", "queries": 94}],
    )
    session = FakeSession()
    counts = search.run_search(
        store,
        budget=95,
        api_key="k",
        cx="c",
        session=session,
        sleep=lambda _: None,
        now=now,
    )
    # Only 1 query remained (95 - 94 = 1), so only primary query for CS 101 ran (no fallback, no CS 102)
    assert counts["queries"] == 1
    assert len(session.search_calls) == 1
    assert session.search_calls[0]["q"] == '"CS 101" syllabus "George Mason"'
    assert store.db["search_usage"].find_one({"_id": "2026-11-28"})["queries"] == 95


def test_storage_full_on_copy_host_stops_cleanly(monkeypatch):
    monkeypatch.setattr(search, "extract_text", lambda data, ct: data.decode("latin-1"))
    cov = {
        "_id": "gmu",
        "school": "gmu",
        "totals": {"courses": 1, "withSyllabi": 0, "withoutSyllabi": 1},
        "departments": [{"dept": "CS", "courses": 1, "withSyllabi": 0, "withoutSyllabi": 1, "missingCourses": ["CS 310"]}],
    }
    store = FakeStore(coverage_doc=cov, full=True)
    gh_url = "https://github.com/prof/cs310/syllabus.html"
    session = FakeSession(
        search_responses={'"CS 310" syllabus "George Mason"': [{"link": gh_url, "title": "CS 310", "snippet": ""}]},
        downloads={gh_url: (VALID_HTML, "text/html")},
    )
    counts = search.run_search(store, budget=5, api_key="k", cx="c", session=session, sleep=lambda _: None)
    assert counts["full"] is True
    assert counts["saved"] == 0
    assert store.offerings == []


def test_cross_run_text_hash_dedupe_and_non_gmu_skip(monkeypatch):
    monkeypatch.setattr(search, "extract_text", lambda data, ct: data.decode("latin-1"))
    existing_hash = search.compute_text_hash(VALID_HTML.decode("latin-1"))
    cov = {
        "_id": "gmu",
        "school": "gmu",
        "totals": {"courses": 1, "withSyllabi": 0, "withoutSyllabi": 1},
        "departments": [{"dept": "CS", "courses": 1, "withSyllabi": 0, "withoutSyllabi": 1, "missingCourses": ["CS 310"]}],
    }
    store = FakeStore(coverage_doc=cov, syllabus_text=[{"_id": "old", "textHash": existing_hash}])
    url = "https://cs.gmu.edu/new-url.html"
    session = FakeSession(
        search_responses={'"CS 310" syllabus "George Mason"': [{"link": url, "title": "CS 310", "snippet": ""}]},
        downloads={url: (VALID_HTML, "text/html")},
    )
    counts = search.run_search(store, budget=5, api_key="k", cx="c", session=session, sleep=lambda _: None)
    assert counts["saved"] == 0 and counts["skipped"] >= 1
    assert store.linked == {}

    # Non-GMU skips cleanly without making any calls
    session2 = FakeSession()
    counts2 = search.run_search(store, school="unc", budget=5, api_key="k", cx="c", session=session2, sleep=lambda _: None)
    assert counts2["queries"] == 0 and session2.search_calls == []


def test_scrape_cli_search_source_and_budget_guard(monkeypatch):
    import scrape

    monkeypatch.setattr(scrape, "load_dotenv", lambda: None)

    # Budget > 100 is refused by CLI
    with pytest.raises(SystemExit) as exc:
        scrape.main(["--sources", "search", "--search-budget", "101", "--dry-run", "--no-catalog"])
    assert exc.value.code == 2

    # Dry-run works without creating a Store or making network calls
    def fail_store():
        raise AssertionError("Store() must not be called during --dry-run")

    monkeypatch.setattr(scrape, "Store", fail_store)
    assert scrape.main(["--sources", "search", "--search-budget", "50", "--dry-run", "--no-catalog"]) == 0

    # Registered in scrape.py when requested, but NOT in default sources
    seen_calls = []

    def fake_run_search(store, **kwargs):
        seen_calls.append(kwargs)
        return {"searched": 0, "queries": 0, "saved": 0, "linked": 0, "copied": 0, "hints": 0, "skipped": 0, "full": False}

    class DummyStore:
        pool = type("P", (), {"report": lambda self: []})()
        index_text = lambda self, reindex=False: 0
        resolve_names = lambda self: 0
        copy_linked_pages = lambda self, fetcher: 0
        make_pdfs = lambda self: 0
        count_syllabi = lambda self: 0
        mark_scraped = lambda self: None

    monkeypatch.setattr(scrape, "Store", DummyStore)
    monkeypatch.setattr(scrape.search, "run_search", fake_run_search)
    monkeypatch.setattr(scrape, "listing_rows", lambda fetcher, args, since: iter([]))
    for name in list(scrape.LISTING_SOURCES):
        monkeypatch.setitem(scrape.LISTING_SOURCES, name, lambda fetcher, since, **kw: iter([]))

    # Default --sources does NOT trigger search
    assert scrape.main(["--no-catalog", "--no-filenames"]) == 0
    assert seen_calls == []

    # Explicit --sources search triggers search with budget and school
    assert scrape.main(["--sources", "search", "--search-budget", "25", "--school", "gmu", "--no-catalog"]) == 0
    assert len(seen_calls) == 1
    assert seen_calls[0]["budget"] == 25 and seen_calls[0]["school"] == "gmu" and seen_calls[0]["dry_run"] is False




class TavilySession(FakeSession):
    """Answers Tavily's POST with Google-style items turned into Tavily results."""

    def __init__(self, status=200, **kw):
        super().__init__(**kw)
        self.status = status
        self.posts = []

    def post(self, url, json=None, headers=None, timeout=30):
        assert url == search.TAVILY_URL
        self.posts.append({"json": json, "headers": headers})
        if self.status != 200:
            return FakeResponse(self.status, json_data={"detail": {"error": "plan limit reached"}})
        items = self.search_responses.get(json["query"], [])
        return FakeResponse(200, json_data={"results": [
            {"url": i["link"], "title": i.get("title", ""), "content": i.get("snippet", "")} for i in items]})


def _one_course_store(usage=None):
    cov = {
        "_id": "gmu", "school": "gmu",
        "totals": {"courses": 1, "withSyllabi": 0, "withoutSyllabi": 1},
        "departments": [{"dept": "CS", "courses": 1, "withSyllabi": 0, "withoutSyllabi": 1, "missingCourses": ["CS 101"]}],
    }
    return FakeStore(coverage_doc=cov, search_usage=usage or [])


def test_tavily_search_maps_results_to_google_items():
    session = TavilySession(search_responses={"q": [{"link": "https://x.gmu.edu/a.pdf", "title": "T", "snippet": "S"}]})
    assert search.tavily_search(session, "q", api_key="tvly-k") == [
        {"link": "https://x.gmu.edu/a.pdf", "title": "T", "snippet": "S"}]
    assert session.posts[0]["headers"]["Authorization"] == "Bearer tvly-k"
    assert session.posts[0]["json"]["search_depth"] == "basic"


def test_tavily_plan_limit_stops_the_run():
    now = datetime(2026, 12, 4, 12, 0, 0, tzinfo=timezone.utc)
    session = TavilySession(status=432)
    counts = search.run_search(_one_course_store(), budget=95, tavily_key="tvly-k", session=session,
                               sleep=lambda _: None, now=now)
    assert counts["errors"] == 1 and counts["queries"] == 1
    assert session.search_calls == []  # never fell back to Google


def test_tavily_runs_use_their_own_daily_and_monthly_caps(monkeypatch):
    monkeypatch.setenv("TAVILY_API_KEY", "tvly-k")
    now = datetime(2026, 12, 4, 12, 0, 0, tzinfo=timezone.utc)
    # Google's counter for today is full, but Tavily keeps its own; this month 949 of 950 are used.
    store = _one_course_store([{"_id": "2026-12-04", "queries": 100}, {"_id": "tavily:2026-12", "queries": 949}])
    session = TavilySession()
    counts = search.run_search(store, budget=95, session=session, sleep=lambda _: None, now=now)
    assert counts["queries"] == 1  # only one left this month, so no fallback query
    assert store.db["search_usage"].find_one({"_id": "tavily:2026-12"})["queries"] == 950
    tracker = search.BudgetTracker(store.db, limit=95, today=now.date(), prefix="tavily:",
                                   monthly_limit=search.TAVILY_MONTHLY_BUDGET)
    assert not tracker.can_spend()


def test_catalog_and_schedule_pages_are_never_saved():
    assert search.is_listing_page("https://catalog.gmu.edu/courses/law/law.pdf")
    assert search.is_listing_page("https://www.law.gmu.edu/academics/schedule/2026/spring_jd")
    assert search.is_listing_page("https://registrar.gmu.edu/anything")
    assert not search.is_listing_page("https://mason.gmu.edu/~prof/cs310/syllabus.pdf")
    assert not search.is_listing_page("https://cs.gmu.edu/~prof/schedule.html")  # a course's own schedule page


def test_a_document_naming_many_courses_is_not_a_syllabus():
    syllabus = ("LAW 011 Constitutional Originalism. Grading: exam 60%. Office hours Monday. "
                "Prerequisite: LAW 001. Textbook: none.")
    content_type, text, _ = search.verify_syllabus(syllabus.encode(), "https://x.gmu.edu/a.html", "LAW011",
                                                  header_content_type="text/html")
    assert "Originalism" in text
    catalog = syllabus + " ".join(f"LAW {n:03d} Course {n}." for n in range(100, 140))
    assert search.verify_syllabus(catalog.encode(), "https://x.gmu.edu/a.html", "LAW011",
                                  header_content_type="text/html") is None



def test_archived_studocu_and_course_hero_stay_hints():
    assert search.classify_host("https://web.archive.org/web/2024/https://www.studocu.com/en-us/document/gmu/cs310/1") == "hint"
    assert search.classify_host("https://web.archive.org/web/2024/https://www.coursehero.com/file/1/cs310") == "hint"
    assert search.classify_host("https://web.archive.org/web/2024/https://cs.gmu.edu/~p/cs310.pdf") == "wayback"
    assert search.classify_host("https://web.archive.org/web/2024/https://example.com/cs310.pdf") is None


def test_a_redirect_to_another_site_is_not_downloaded():
    class Res:
        status_code = 200
        content = b"%PDF-1.4"
        headers = {"Content-Type": "application/pdf"}
        url = "https://www.studocu.com/document/1"

        def close(self):
            pass

    class Session:
        def get(self, url, timeout=30, stream=False):
            return Res()

    assert search._download(Session(), "https://cs.gmu.edu/a.pdf", 0, lambda _: None) == (None, None, 404)


def test_the_subject_and_number_must_appear_together():
    assert search.names_course("CS 310 Data Structures", "CS310")
    assert search.names_course("cs-310 data structures", "CS310")
    assert not search.names_course("IT 310 Data and Information", "CS310")
    assert not search.names_course("Room 310, grading 310 points", "CS310")
    assert not search.names_course("ECS 310", "CS310")


def test_sections_rooms_and_standards_do_not_count_as_courses():
    text = " ".join(f"SEC {n:03d} LAB {n + 200} RM {n + 100}" for n in range(1, 20)) + " CS 310 HTTP 404 IEEE 754"
    assert search.courses_named(text) == 1


class GeminiSession(TavilySession):
    """Answers Tavily and Gemini POSTs, and Google's redirect links for Gemini's sources."""

    def __init__(self, gemini_status=200, gemini_sources=None, **kw):
        super().__init__(**kw)
        self.gemini_status = gemini_status
        self.gemini_sources = gemini_sources or {}  # query -> [(redirect uri, title)]
        self.redirects = {}
        self.gemini_posts = []

    def post(self, url, json=None, headers=None, timeout=30):
        if url == search.TAVILY_URL:
            return super().post(url, json=json, headers=headers, timeout=timeout)
        assert url == search.GEMINI_URL.format(model=search.GEMINI_MODEL)
        self.gemini_posts.append({"json": json, "headers": headers})
        if self.gemini_status != 200:
            return FakeResponse(self.gemini_status, json_data={"error": {"message": "Resource has been exhausted"}})
        prompt = json["contents"][0]["parts"][0]["text"]
        chunks = [{"web": {"uri": uri, "title": title}}
                  for query, found in self.gemini_sources.items() if query in prompt for uri, title in found]
        return FakeResponse(200, json_data={"candidates": [{"groundingMetadata": {"groundingChunks": chunks}}]})

    def get(self, url, params=None, timeout=30, allow_redirects=True, stream=False):
        if url in self.redirects:
            assert allow_redirects is False  # the redirect itself is never opened
            return FakeResponse(302, headers={"Location": self.redirects[url]})
        return super().get(url, params=params, timeout=timeout)


REDIRECT = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/"


def test_gemini_search_keeps_only_the_sources_google_returned():
    session = GeminiSession(gemini_sources={'"CS 310"': [(REDIRECT + "a", "gmu.edu"), (REDIRECT + "a", "gmu.edu"),
                                                          (REDIRECT + "b", "example.com")]})
    session.redirects = {REDIRECT + "a": "https://cs.gmu.edu/cs310.pdf"}  # "b" doesn't redirect: dropped
    items = search.gemini_search(session, '"CS 310" syllabus "George Mason"', api_key="g-key")
    assert items == [{"link": "https://cs.gmu.edu/cs310.pdf", "title": "gmu.edu", "snippet": ""}]
    sent = session.gemini_posts[0]
    assert sent["headers"] == {"x-goog-api-key": "g-key"}
    assert sent["json"]["tools"] == [{"google_search": {}}]


def test_gemini_searches_the_courses_after_tavily():
    now = datetime(2026, 12, 8, 12, 0, 0, tzinfo=timezone.utc)
    cov = {
        "_id": "gmu", "school": "gmu",
        "totals": {"courses": 2, "withSyllabi": 0, "withoutSyllabi": 2},
        "departments": [{"dept": "CS", "courses": 2, "withSyllabi": 0, "withoutSyllabi": 2,
                         "missingCourses": ["CS 310", "CS 321"]}],
    }
    # Tavily has one search left this month, so Gemini takes the next course.
    store = FakeStore(coverage_doc=cov, search_usage=[{"_id": "tavily:2026-12", "queries": 949}])
    html_321 = (b"<html><body><h1>CS 321 Software Engineering, Spring 2026</h1><p>Grading: Projects 60%, exams 40%. "
                b"Office hours: Tuesday 1-3pm. Attendance is required.</p></body></html>")
    session = GeminiSession(
        search_responses={"CS 310 Data Structures syllabus George Mason University GMU": [
            {"link": "https://cs.gmu.edu/cs310.html", "title": "CS 310", "snippet": ""}]},
        gemini_sources={'"CS 321"': [(REDIRECT + "x", "gmu.edu"), (REDIRECT + "s", "studocu.com")]},
        downloads={"https://cs.gmu.edu/cs310.html": (VALID_HTML, "text/html"),
                   "https://mason.gmu.edu/~p/cs321.html": (html_321, "text/html")},
    )
    session.redirects = {REDIRECT + "x": "https://mason.gmu.edu/~p/cs321.html",
                         REDIRECT + "s": "https://www.studocu.com/en-us/document/gmu/cs321/1"}
    counts = search.run_search(store, budget=95, tavily_key="tvly-k", gemini_key="g-key", session=session,
                               sleep=lambda _: None, now=now)
    assert [p["json"]["query"] for p in session.posts] == ["CS 310 Data Structures syllabus George Mason University GMU"]
    assert len(session.gemini_posts) == 1 and '"CS 321"' in session.gemini_posts[0]["json"]["contents"][0]["parts"][0]["text"]
    assert counts["saved"] == 2 and counts["hints"] == 1 and counts["searched"] == 2
    assert "https://www.studocu.com/en-us/document/gmu/cs321/1" not in session.download_calls
    assert store.db["search_usage"].find_one({"_id": "gemini:2026-12-08"})["queries"] == 1
    assert store.db["search_usage"].find_one({"_id": "gemini:2026-12"})["queries"] == 1


def test_gemini_quota_errors_stop_only_gemini():
    now = datetime(2026, 12, 8, 12, 0, 0, tzinfo=timezone.utc)
    session = GeminiSession(gemini_status=429)
    counts = search.run_search(_one_course_store(), budget=95, gemini_key="g-key", tavily_key="",
                               session=session, sleep=lambda _: None, now=now)
    assert counts["errors"] == 1 and counts["queries"] == 1 and counts["searched"] == 0
    assert session.search_calls == []  # never fell back to Google


def test_gemini_keeps_its_own_small_daily_budget():
    now = datetime(2026, 12, 8, 12, 0, 0, tzinfo=timezone.utc)
    store = _one_course_store([{"_id": "gemini:2026-12-08", "queries": search.GEMINI_DAILY_BUDGET}])
    session = GeminiSession()
    counts = search.run_search(store, budget=95, gemini_key="g-key", tavily_key="", session=session,
                               sleep=lambda _: None, now=now)
    assert counts["queries"] == 0 and session.gemini_posts == []


class EngineSession(FakeSession):
    """Answers SerpApi, Exa, Serper and Jina, each with one result for the query it was sent."""

    def __init__(self, status=None, **kw):
        super().__init__(**kw)
        self.status = status or {}  # engine url -> status code
        self.calls = []

    def _answer(self, url, query, headers):
        self.calls.append((url, query, headers))
        if self.status.get(url, 200) != 200:
            return FakeResponse(self.status[url], json_data={"error": "Your account has run out of searches."})
        hit = {"u": f"https://x.gmu.edu/{abs(hash((url, query))) % 1000}.html", "t": query}
        return FakeResponse(200, json_data={
            search.SERPAPI_URL: {"organic_results": [{"link": hit["u"], "title": hit["t"], "snippet": "s"}]},
            search.EXA_URL: {"results": [{"url": hit["u"], "title": hit["t"]}]},
            search.SERPER_URL: {"organic": [{"link": hit["u"], "title": hit["t"], "snippet": "s"}]},
            search.JINA_URL: {"data": [{"url": hit["u"], "title": hit["t"], "description": "d"}]},
            search.KEENABLE_URL: {"results": [{"url": hit["u"], "title": hit["t"], "snippet": "s"}]},
        }[url])

    def get(self, url, params=None, timeout=30, headers=None, stream=False):
        if url in (search.SERPAPI_URL, search.JINA_URL):
            return self._answer(url, params["q"], headers or {"api_key": params.get("api_key")})
        return super().get(url, params=params, timeout=timeout)

    def post(self, url, json=None, headers=None, timeout=30):
        return self._answer(url, json.get("q") or json.get("query"), headers)


@pytest.mark.parametrize("fn, url, auth", [
    (search.serpapi_search, search.SERPAPI_URL, ("api_key", "k")),
    (search.exa_search, search.EXA_URL, ("x-api-key", "k")),
    (search.serper_search, search.SERPER_URL, ("X-API-KEY", "k")),
    (search.jina_search, search.JINA_URL, ("Authorization", "Bearer k")),
    (search.keenable_search, search.KEENABLE_URL, ("X-API-Key", "k")),
])
def test_each_engine_returns_google_style_items(fn, url, auth):
    session = EngineSession()
    items = fn(session, "q", api_key="k")
    assert len(items) == 1 and items[0]["link"].startswith("https://x.gmu.edu/") and items[0]["title"] == "q"
    called, _, headers = session.calls[0]
    assert called == url and headers[auth[0]] == auth[1]


def test_engines_take_the_next_courses_in_order_and_stop_on_their_own():
    now = datetime(2026, 12, 8, 12, 0, 0, tzinfo=timezone.utc)
    cov = {
        "_id": "gmu", "school": "gmu",
        "totals": {"courses": 4, "withSyllabi": 0, "withoutSyllabi": 4},
        "departments": [{"dept": "CS", "courses": 4, "withSyllabi": 0, "withoutSyllabi": 4,
                         "missingCourses": ["CS 101", "CS 102", "CS 103", "CS 104"]}],
    }
    # SerpApi has 1 search left this month; Exa is out of credit; Serper's one-time grant has 1 left.
    store = FakeStore(coverage_doc=cov, search_usage=[{"_id": "serpapi:2026-12", "queries": 239},
                                                      {"_id": "serper:total", "queries": 2399}])
    session = EngineSession(status={search.EXA_URL: 402})
    keys = {"SerpApi": "s", "Exa": "e", "Serper": "r", "Jina": "j"}
    counts = search.run_search(store, budget=95, tavily_key="", gemini_key="", engine_keys=keys,
                               session=session, sleep=lambda _: None, now=now)
    order = [(url, re.search(r"CS \d+", q).group()) for url, q, _ in session.calls]
    assert order == [
        (search.SERPAPI_URL, "CS 101"),
        (search.EXA_URL, "CS 102"),  # refused: Exa stops, the course isn't marked searched
        (search.SERPER_URL, "CS 102"),
        (search.JINA_URL, "CS 103"), (search.JINA_URL, "CS 104"),
    ]
    assert counts["errors"] == 1 and counts["searched"] == 4
    assert store.db["search_usage"].find_one({"_id": "serper:total"})["queries"] == 2400
    assert store.db["search_usage"].find_one({"_id": "jina:total"})["queries"] == 2


def test_one_time_engines_can_search_more_than_100_a_day():
    now = datetime(2026, 12, 9, 12, 0, 0, tzinfo=timezone.utc)
    store = FakeStore(search_usage=[{"_id": "serper:2026-12-09", "queries": 150}])
    tracker = search.BudgetTracker(store.db, limit=300, today=now.date(), prefix="serper:", total_limit=2400,
                                   max_daily=300)
    assert tracker.remaining() == 150
    google = search.BudgetTracker(store.db, limit=95, today=now.date())
    assert google.limit == 95 and search.BudgetTracker(store.db, limit=500, today=now.date()).limit == 100
    caps = {name: daily for name, _, _, daily, _, _ in search.MORE_ENGINES}
    assert caps["Serper"] == 300 and caps["Jina"] == 150


def test_search_log_records_per_query_counts_ttl_and_hit_rates(monkeypatch, caplog):
    monkeypatch.setattr(search, "extract_text", lambda data, ct: data.decode("latin-1"))
    now = datetime(2026, 12, 8, 12, 0, 0, tzinfo=timezone.utc)
    cov = {
        "_id": "gmu", "school": "gmu",
        "departments": [{"dept": "CS", "courses": 2, "missingCourses": ["CS 310", "CS 321"]}],
    }
    store = FakeStore(coverage_doc=cov)
    # Seed an older log entry (10 days ago) that should be excluded from 7-day hit_rates
    store.db["search_log"].insert_one({
        "engine": "Google", "school": "gmu", "course": "CS 101",
        "query": "old", "results": 5, "saved": 5, "hints": 0,
        "at": now - timedelta(days=10),
    })

    gmu_url = "https://cs.gmu.edu/cs310.html"
    studocu_url = "https://www.studocu.com/en-us/document/gmu/cs310/1"
    session = FakeSession(
        search_responses={
            '"CS 310" syllabus "George Mason"': [
                {"link": gmu_url, "title": "CS 310", "snippet": "Syllabus"},
                {"link": studocu_url, "title": "CS 310", "snippet": "Hint"},
            ],
            '"CS 321" syllabus "George Mason"': [],
            "CS321 syllabus gmu": [],
        },
        downloads={gmu_url: (VALID_HTML, "text/html")},
    )

    with caplog.at_level("INFO", logger="scraper"):
        search.run_search(store, budget=10, api_key="k", cx="c", session=session, sleep=lambda _: None, now=now)

    # 3 queries sent -> 3 new log docs (+1 seeded = 4 total)
    recent_logs = [d for d in store.db["search_log"].docs if d["at"] == now]
    assert len(recent_logs) == 3
    assert recent_logs[0] == {
        "engine": "Google", "school": "gmu", "course": "CS 310",
        "query": '"CS 310" syllabus "George Mason"',
        "results": 2, "saved": 1, "hints": 1, "saved_urls": [gmu_url], "skipped": {}, "at": now,
    }
    assert recent_logs[1]["course"] == "CS 321" and recent_logs[1]["results"] == 0 and recent_logs[1]["saved"] == 0
    assert recent_logs[1]["saved_urls"] == []
    assert recent_logs[2]["course"] == "CS 321" and recent_logs[2]["query"] == "CS321 syllabus gmu"
    assert recent_logs[2]["saved_urls"] == []

    # TTL index created once on search_log.at for 120 days
    assert store.db["search_log"].indexes == [("at", {"expireAfterSeconds": 120 * 86400})]

    # hit_rates(days=7) excludes the 10-day-old entry
    rates = search.hit_rates(store.db, days=7, now=now)
    assert rates == {"Google": {"queries": 3, "saved": 1, "rate": pytest.approx(1 / 3)}}
    assert "7d hit rates: Google: 1/3 (33.3%)" in caplog.text


def test_select_targets_skips_low_yield_courses_unless_requested(caplog):
    now = datetime(2026, 12, 8, 12, 0, 0, tzinfo=timezone.utc)
    missing = [
        "CS 310",   # keep: normal course
        "CS 399",   # keep: undergrad number ending 99, not grad 799/999
        "CS 490",   # keep: "Special Topics in Computer Science"
        "CS 491",   # keep: "Operations Research"
        "CS 492",   # keep: "Research Methods"
        "CS 493",   # keep: "Organic Synthesis" (must not match "thesis")
        "CS 495",   # skip: "Independent Study"
        "CS 496",   # skip: "Directed Readings"
        "CS 497",   # skip: "Internship in Computing"
        "CS 590",   # skip: "Practicum"
        "CS 690",   # skip: "Research in Artificial Intelligence"
        "CS 691",   # skip: "Directed Research"
        "CS 790",   # skip: "Continuous Registration"
        "CS 798",   # skip: grad number 798
        "CS 799",   # skip: "Master's Thesis" + grad number 799
        "CS 998",   # skip: "Doctoral Dissertation" + grad number 998
        "CS 999",   # KEEP: requested in syllabus_requests!
    ]
    courses = [
        {"_id": "CS310", "title": "Data Structures"},
        {"_id": "CS399", "title": "Topics in Computing"},
        {"_id": "CS490", "title": "Special Topics in Computer Science"},
        {"_id": "CS491", "title": "Operations Research"},
        {"_id": "CS492", "title": "Research Methods"},
        {"_id": "CS493", "title": "Organic Synthesis"},
        {"_id": "CS495", "title": "Independent Study"},
        {"_id": "CS496", "title": "Directed Readings"},
        {"_id": "CS497", "title": "Internship in Computing"},
        {"_id": "CS590", "title": "Practicum"},
        {"_id": "CS690", "title": "Research in Artificial Intelligence"},
        {"_id": "CS691", "title": "Directed Research"},
        {"_id": "CS790", "title": "Continuous Registration"},
        {"_id": "CS798", "title": "Research Project"},
        {"_id": "CS799", "title": "Master's Thesis"},
        {"_id": "CS998", "title": "Doctoral Dissertation"},
        {"_id": "CS999", "title": "Doctoral Dissertation"},
    ]
    cov = {"_id": "gmu", "school": "gmu", "departments": [{"dept": "CS", "courses": len(missing), "missingCourses": missing}]}
    store = FakeStore(coverage_doc=cov, courses=courses, requests=[{"_id": "CS999", "school": "gmu", "count": 1}])

    with caplog.at_level("INFO", logger="scraper"):
        targets = search.select_targets(store.db, school="gmu", now=now)

    assert targets == ["CS 999", "CS 310", "CS 399", "CS 490", "CS 491", "CS 492", "CS 493"]
    assert "skipped 10 low-yield courses" in caplog.text


def test_search_rejects_skips_same_course_on_later_run_but_allows_other_course(monkeypatch):
    monkeypatch.setattr(search, "extract_text", lambda data, ct: data.decode("latin-1"))
    now = datetime(2026, 12, 8, 12, 0, 0, tzinfo=timezone.utc)
    bad_url = "https://cs.gmu.edu/wrong-course.html"
    # Page is a valid syllabus for CS 321, so it's rejected for CS 310!
    cs321_html = (
        b"<!doctype html><html><body>"
        b"<h1>CS 321 Software Engineering - Fall 2025</h1>"
        b"<p>Grading: 100% exams. Office hours: Mon 2pm. Attendance required.</p>"
        b"</body></html>"
    )
    cov_310 = {"_id": "gmu", "school": "gmu", "departments": [{"dept": "CS", "courses": 1, "missingCourses": ["CS 310"]}]}
    store = FakeStore(coverage_doc=cov_310)
    session1 = FakeSession(
        search_responses={
            '"CS 310" syllabus "George Mason"': [{"link": bad_url, "title": "Syllabus", "snippet": ""}],
            "CS310 syllabus gmu": [],
        },
        downloads={bad_url: (cs321_html, "text/html")},
    )
    counts1 = search.run_search(store, budget=10, api_key="k", cx="c", session=session1, sleep=lambda _: None, now=now)
    assert counts1["saved"] == 0
    assert len(session1.download_calls) == 1
    assert len(store.db["search_rejects"].docs) == 1
    assert store.db["search_rejects"].docs[0]["url"] == bad_url
    assert store.db["search_rejects"].docs[0]["course"] == "CS 310"
    assert store.db["search_rejects"].indexes == [("at", {"expireAfterSeconds": 180 * 86400})]

    # Second run for CS 310 (after cooldown): same URL is skipped WITHOUT downloading
    store.db["search_state"].docs.clear()
    session2 = FakeSession(
        search_responses={
            '"CS 310" syllabus "George Mason"': [{"link": bad_url, "title": "Syllabus", "snippet": ""}],
            "CS310 syllabus gmu": [],
        },
        downloads={bad_url: (cs321_html, "text/html")},
    )
    counts2 = search.run_search(store, budget=10, api_key="k", cx="c", session=session2, sleep=lambda _: None, now=now)
    assert counts2["saved"] == 0
    assert session2.download_calls == []

    # Run for CS 321: same URL IS downloaded and saved because it was only rejected for CS 310!
    store.db["coverage"].replace_one(
        {"_id": "gmu"},
        {"_id": "gmu", "school": "gmu", "departments": [{"dept": "CS", "courses": 1, "missingCourses": ["CS 321"]}]},
    )
    session3 = FakeSession(
        search_responses={'"CS 321" syllabus "George Mason"': [{"link": bad_url, "title": "CS 321", "snippet": ""}]},
        downloads={bad_url: (cs321_html, "text/html")},
    )
    counts3 = search.run_search(store, budget=10, api_key="k", cx="c", session=session3, sleep=lambda _: None, now=now)
    assert counts3["saved"] == 1
    assert session3.download_calls == [bad_url]


def test_classify_host_accepts_github_io_as_copy():
    assert search.classify_host("https://prof.github.io/cs310/syllabus.html") == "copy"
    assert search.classify_host("https://web.archive.org/web/2024/https://prof.github.io/cs310.pdf") == "wayback"


def test_should_skip_course_extended_numbers_and_titles():
    # Numbers 000-099, ZREG, and grad 796/898/899 skipped
    for code in ("AE 010", "MATH 046", "ZREG 200", "HIST 796", "COMM 898", "LING 899"):
        assert search._should_skip_course(code) is True

    # Undergrad 399/496 and normal grad courses are NOT skipped by number
    for code in ("CS 399", "CS 496", "CS 583"):
        assert search._should_skip_course(code, "Topics in Computing") is False

    # Extended title patterns skipped
    skip_titles = [
        "Comprehensive Exam",
        "Qualifying Exam",
        "Qualifying Research",
        "Individual Study",
        "Individualized Study",
        "Individual Research",
        "Individualized Research",
        "Mentored Research",
        "Scholarly Project",
        "Externship",
        "Field Experience",
        "Student Teaching",
        "Co-op",
        "Special Registration",
        "Private Instruction",
        "Individual Instruction",
        "Applied Music",
    ]
    for title in skip_titles:
        assert search._should_skip_course("CS 400", title) is True, title

    # "Clinical" alone must NOT be skipped
    assert search._should_skip_course("PSYC 325", "Clinical Psychology") is False
    assert search._should_skip_course("NURS 410", "Clinical Care") is False


def test_build_engine_queries_per_engine_and_non_gmu():
    long_title = "Introduction to Computing: Algorithms, Data-Structures & Design"
    # Shortened to first 5 words with punctuation dropped: "Introduction to Computing Algorithms Data"
    assert search.build_engine_queries("CS 310", engine="SerpApi", title=long_title) == (
        '("CS 310" OR CS310) Introduction to Computing Algorithms Data syllabus '
        '(GMU OR "George Mason") -site:studocu.com -site:coursehero.com -site:catalog.gmu.edu '
        '-site:advancesuccess.gmu.edu -site:advising.gmu.edu',
    )
    assert search.build_engine_queries("CS 310", engine="Serper", title="Data Structures") == (
        '("CS 310" OR CS310) Data Structures syllabus '
        '(GMU OR "George Mason") -site:studocu.com -site:coursehero.com -site:catalog.gmu.edu '
        '-site:advancesuccess.gmu.edu -site:advising.gmu.edu',
    )
    assert search.build_engine_queries("CS 310", engine="Jina", title="") == (
        '("CS 310" OR CS310) syllabus '
        '(GMU OR "George Mason") -site:studocu.com -site:coursehero.com -site:catalog.gmu.edu '
        '-site:advancesuccess.gmu.edu -site:advising.gmu.edu',
    )
    assert search.build_engine_queries("CS 310", engine="Tavily", title="Data Structures", requested=False) == (
        "CS 310 Data Structures syllabus George Mason University GMU",
    )
    assert search.build_engine_queries("CS 310", engine="Tavily", title="Data Structures", requested=True) == (
        "CS 310 Data Structures syllabus George Mason University GMU",
        "CS310 syllabus gmu",
    )
    assert search.build_engine_queries("CS 310", engine="Exa", title="Data Structures") == (
        "Course syllabus for George Mason University (GMU) CS 310 Data Structures",
    )
    assert search.build_engine_queries("CS 310", engine="Keenable", title="Data Structures") == (
        '"CS 310" Data Structures syllabus site:gmu.edu',
    )
    assert search.build_engine_queries("CS 310", engine="Keenable", instructors=["Ada B Lovelace", "Alan Turing", "X Y"]) == (
        '"CS 310" syllabus site:gmu.edu',
        '"CS 310" Lovelace syllabus "George Mason"',
        '"CS 310" Turing syllabus "George Mason"',
    )
    assert search.build_engine_queries("CS 310", engine="Keenable", title="") == (
        '"CS 310" syllabus site:gmu.edu',
    )

    # Non-GMU school keeps school-neutral query without GMU / George Mason
    unc_q = search.build_engine_queries("COMP 110", engine="SerpApi", title="Intro", school="unc")
    assert unc_q == ('"COMP 110" syllabus',)
    assert "GMU" not in unc_q[0] and "George Mason" not in unc_q[0]


def test_engine_params_and_exclude_domains():
    recorded = []

    class ParamSession:
        def get(self, url, params=None, headers=None, timeout=30):
            recorded.append(("GET", url, dict(params or {}), dict(headers or {})))
            if url == search.SERPAPI_URL:
                return FakeResponse(200, json_data={"organic_results": []})
            return FakeResponse(200, json_data={"data": []})

        def post(self, url, json=None, headers=None, timeout=30):
            recorded.append(("POST", url, dict(json or {}), dict(headers or {})))
            return FakeResponse(200, json_data={"results": [], "organic": []})

    sess = ParamSession()
    search.serpapi_search(sess, "q1", api_key="k")
    search.serper_search(sess, "q2", api_key="k")
    search.jina_search(sess, "q3", api_key="k")
    search.tavily_search(sess, "q4", api_key="k", exclude_domains=search.EXCLUDE_DOMAINS)
    search.exa_search(sess, "q5", api_key="k", exclude_domains=search.EXCLUDE_DOMAINS)
    search.keenable_search(sess, "q6", api_key="k", exclude_domains=search.EXCLUDE_DOMAINS)
    search.keenable_search(sess, "q7", api_key=None)

    assert recorded[0][2] == {"engine": "google", "q": "q1", "num": 10, "gl": "us", "hl": "en", "api_key": "k"}
    assert recorded[1][2] == {"q": "q2", "num": 10, "gl": "us", "hl": "en"}
    assert recorded[2][2] == {"q": "q3", "num": 10}
    assert recorded[2][3]["X-Respond-With"] == "no-content"
    assert recorded[3][2]["exclude_domains"] == list(search.EXCLUDE_DOMAINS)
    assert recorded[4][2]["excludeDomains"] == list(search.EXCLUDE_DOMAINS)
    assert recorded[5] == (
        "POST",
        search.KEENABLE_URL,
        {"query": "q6", "max_results": 20, "exclude_domains": list(search.EXCLUDE_DOMAINS)},
        {"X-API-Key": "k"},
    )
    assert recorded[6] == (
        "POST",
        search.KEENABLE_PUBLIC_URL,
        {"query": "q7", "max_results": 20},
        {"X-Keenable-Title": "Syllabus Searcher"},
    )


def test_keenable_search_caps_num_maps_fields_and_more_engines_entry():
    class CapSession:
        def post(self, url, json=None, headers=None, timeout=30):
            return FakeResponse(200, json_data={
                "results": [
                    {"url": f"https://gmu.edu/{i}.pdf", "title": f"T{i}", "snippet": f"S{i}"}
                    for i in range(5)
                ],
            })

    items = search.keenable_search(CapSession(), "q", api_key="k", num=2)
    assert items == [
        {"link": "https://gmu.edu/0.pdf", "title": "T0", "snippet": "S0"},
        {"link": "https://gmu.edu/1.pdf", "title": "T1", "snippet": "S1"},
    ]
    assert ("Keenable", "KEENABLE_API_KEY", search.keenable_search, 1500, 95000, None) in search.MORE_ENGINES


def test_tavily_fallback_runs_only_when_requested():
    now = datetime(2026, 12, 8, 12, 0, 0, tzinfo=timezone.utc)
    cov = {
        "_id": "gmu", "school": "gmu",
        "departments": [{"dept": "CS", "courses": 2, "missingCourses": ["CS 101", "CS 310"]}],
    }
    courses = [{"_id": "CS101", "title": "Intro to CS"}]
    # CS 310 is requested; CS 101 is not. Both miss on primary.
    store = FakeStore(
        coverage_doc=cov,
        courses=courses,
        requests=[{"_id": "CS310", "school": "gmu", "count": 2}],
    )
    session = TavilySession()
    counts = search.run_search(store, budget=10, tavily_key="tvly-k", session=session, sleep=lambda _: None, now=now)

    sent_queries = [p["json"]["query"] for p in session.posts]
    assert sent_queries == [
        "CS 310 Data Structures syllabus George Mason University GMU",
        "CS310 syllabus gmu",
        "CS 101 Intro to CS syllabus George Mason University GMU",
    ]
    assert counts["queries"] == 3
    assert all(p["json"]["exclude_domains"] == list(search.EXCLUDE_DOMAINS) for p in session.posts)


def test_select_targets_reaches_departments_with_no_syllabi_first():
    now = datetime(2026, 12, 9, 12, 0, 0, tzinfo=timezone.utc)
    cov = {"_id": "gmu", "school": "gmu", "totals": {}, "departments": [
        {"dept": "CS", "courses": 200, "withSyllabi": 150, "missingCourses": ["CS 100", "CS 101", "CS 102"]},
        {"dept": "ME", "courses": 87, "withSyllabi": 0, "missingCourses": ["ME 211", "ME 212"]},
        {"dept": "CHEM", "courses": 97, "withSyllabi": 10, "missingCourses": ["CHEM 211"]},
    ]}
    targets = search.select_targets(FakeStore(coverage_doc=cov).db, school="gmu", now=now)
    assert targets == ["ME 211", "CHEM 211", "CS 100", "ME 212", "CS 101", "CS 102"]


def test_search_report_sections_low_out_and_missing_saved_urls():
    now = datetime(2026, 12, 9, 12, 0, 0, tzinfo=timezone.utc)
    run_started = now - timedelta(minutes=10)
    usage = [
        {"_id": "tavily:2026-12-09", "queries": 10},
        {"_id": "tavily:2026-12", "queries": 810},   # >= 85% of 950 -> LOW
        {"_id": "serper:2026-12-09", "queries": 5},
        {"_id": "serper:total", "queries": 2400},    # 2400/2400 -> OUT
        {"_id": "gemini:2026-12-09", "queries": 2},
        {"_id": "gemini:2026-12", "queries": 2},
    ]
    store = FakeStore(search_usage=usage)
    # Old doc without saved_urls (4 days ago) + current run doc
    store.db["search_log"].insert_one({
        "engine": "Tavily", "school": "gmu", "course": "MATH 113",
        "query": "q1", "results": 3, "saved": 1, "hints": 0,
        "at": now - timedelta(days=4),
    })
    store.db["search_log"].insert_one({
        "engine": "Tavily", "school": "gmu", "course": "CS 310",
        "query": "q2", "results": 4, "saved": 2, "hints": 1,
        "saved_urls": ["https://cs.gmu.edu/a.pdf", "https://mason.gmu.edu/b.pdf"],
        "at": now,
    })
    for i in range(12):
        store.db["search_log"].insert_one({
            "engine": "Serper", "school": "gmu", "course": f"ACCT {200 + i}",
            "query": f"aq{i}", "results": 0, "saved": 0, "hints": 0,
            "saved_urls": [], "at": now - timedelta(days=2),
        })

    report = search.search_report(store.db, run_started=run_started, now=now)
    assert "## This run" in report
    assert "Tavily: 1 queries, 4 results, 2 saved, 1 hints (200.0%)" in report
    assert "## Last 7 days" in report
    assert "Tavily: 3/2 (150.0%)" in report
    assert "## Quota used (our counts, used/cap)" in report
    assert "Tavily: today 10/30, month 810/950 LOW" in report
    assert "Serper: today 5/300, total 2400/2400 OUT for good (one-time quota)" in report
    assert "Gemini: today 2/25, month 2/700" in report
    assert "Google:" not in report  # no counter exists
    assert "## Departments" in report
    assert "CS (2/1)" in report
    assert "MATH (1/1)" in report
    assert "ACCT (12q)" in report
    assert "## Hosts that gave syllabi" in report
    assert "cs.gmu.edu: 1" in report
    assert "mason.gmu.edu: 1" in report
    assert "## Tuning for next run" in report
    assert "Dry departments: ACCT" in report


def test_engine_ordering_by_7d_hit_rate_and_min_queries(monkeypatch, caplog):
    now = datetime(2026, 12, 9, 12, 0, 0, tzinfo=timezone.utc)
    cov = {
        "_id": "gmu", "school": "gmu",
        "departments": [{"dept": "CS", "courses": 4, "missingCourses": ["CS 101", "CS 102", "CS 103", "CS 104"]}],
    }
    store = FakeStore(coverage_doc=cov)
    # Tavily: 25 queries, 2 saved (8%); SerpApi: 20 queries, 6 saved (30%); Exa: 5 queries (<20 -> goes first).
    for i in range(25):
        store.db["search_log"].insert_one({
            "engine": "Tavily", "school": "gmu", "course": "HIST 100",
            "query": f"t{i}", "results": 1, "saved": 1 if i < 2 else 0, "hints": 0,
            "at": now - timedelta(days=1),
        })
    for i in range(20):
        store.db["search_log"].insert_one({
            "engine": "SerpApi", "school": "gmu", "course": "HIST 100",
            "query": f"s{i}", "results": 1, "saved": 1 if i < 6 else 0, "hints": 0,
            "at": now - timedelta(days=1),
        })
    for i in range(5):
        store.db["search_log"].insert_one({
            "engine": "Exa", "school": "gmu", "course": "HIST 100",
            "query": f"e{i}", "results": 0, "saved": 0, "hints": 0,
            "at": now - timedelta(days=1),
        })

    call_order = []

    class OrderSession:
        headers = {}

        def post(self, url, json=None, headers=None, timeout=None):
            if "tavily" in url:
                call_order.append("Tavily")
                return FakeResponse(200, {"results": []})
            call_order.append("Exa")
            return FakeResponse(200, {"results": []})

        def get(self, url, params=None, headers=None, timeout=None):
            call_order.append("SerpApi")
            return FakeResponse(200, {"organic_results": []})

    with caplog.at_level("INFO", logger="scraper"):
        search.run_search(
            store, budget=1, tavily_key="tk",
            engine_keys={"SerpApi": "sk", "Exa": "ek"},
            session=OrderSession(), sleep=lambda _: None, now=now,
        )

    assert "search: engine order by 7d hit rate: Exa, SerpApi, Tavily" in caplog.text
    assert call_order[:3] == ["Exa", "SerpApi", "Tavily"]


def test_dry_departments_and_select_targets_ordering(caplog):
    now = datetime(2026, 12, 9, 12, 0, 0, tzinfo=timezone.utc)
    cov = {
        "_id": "gmu", "school": "gmu", "totals": {},
        "departments": [
            {"dept": "ACCT", "courses": 50, "withSyllabi": 0, "missingCourses": ["ACCT 203", "ACCT 303"]},
            {"dept": "CS", "courses": 50, "withSyllabi": 10, "missingCourses": ["CS 310"]},
        ],
    }
    store = FakeStore(
        coverage_doc=cov,
        requests=[{"_id": "ACCT303", "school": "gmu", "count": 1}],
    )
    # 12 queries for ACCT in last 14 days with 0 saved -> dry; 15-day-old queries ignored.
    for i in range(12):
        store.db["search_log"].insert_one({
            "engine": "Tavily", "school": "gmu", "course": "ACCT 101",
            "query": f"q{i}", "results": 0, "saved": 0, "hints": 0,
            "at": now - timedelta(days=3),
        })
    for i in range(15):
        store.db["search_log"].insert_one({
            "engine": "Tavily", "school": "gmu", "course": "CS 101",
            "query": f"old{i}", "results": 0, "saved": 0, "hints": 0,
            "at": now - timedelta(days=15),
        })

    assert search.dry_departments(store.db, now=now) == {"ACCT": 12}

    with caplog.at_level("INFO", logger="scraper"):
        targets = search.select_targets(store.db, school="gmu", now=now)
    # Requested ACCT 303 stays first; non-dry CS 310 comes before unrequested dry ACCT 203.
    assert targets == ["ACCT 303", "CS 310", "ACCT 203"]
    assert "moved 1 dry department(s) back (ACCT)" in caplog.text


def test_run_search_writes_github_step_summary_and_logs_report(monkeypatch, tmp_path, caplog):
    now = datetime(2026, 12, 9, 12, 0, 0, tzinfo=timezone.utc)
    cov = {"_id": "gmu", "school": "gmu", "departments": [{"dept": "CS", "courses": 1, "missingCourses": ["CS 310"]}]}
    store = FakeStore(coverage_doc=cov)
    summary_file = tmp_path / "step_summary.md"
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(summary_file))

    session = FakeSession(search_responses={})
    with caplog.at_level("INFO", logger="scraper"):
        search.run_search(store, budget=2, api_key="k", cx="c", session=session, sleep=lambda _: None, now=now)

    content = summary_file.read_text(encoding="utf-8")
    assert "## This run" in content
    assert "## Tuning for next run" in content
    assert "search report: ## This run" in caplog.text


def test_hosts_without_syllabi_are_dropped():
    assert search.classify_host("https://advising.gmu.edu/wp-content/uploads/VSE-ME-19-20-combined.pdf") is None
    assert search.classify_host("https://infoguides.gmu.edu/BENG") is None
    assert search.classify_host("https://catalog.gmu.edu/courses/cs/") == "link"
    assert search.classify_host("https://cs.gmu.edu/syllabus.pdf") == "link"


def test_skipped_results_count_their_reason():
    reasons = {}
    out = search._process_result(
        None, None, {"link": ""}, school="gmu", display_code="CS 310", compact_code="CS310",
        delay=0, sleep=lambda _: None, now=datetime.now(timezone.utc), seen_urls=set(), seen_hashes=set(),
        reasons=reasons,
    )
    assert out == "skipped"
    assert reasons == {"no link": 1}
    assert search._skip(reasons, "no link") == "skipped"
    assert reasons == {"no link": 2}


def _all_on_cooldown_store(now):
    cov = {"_id": "gmu", "school": "gmu", "departments": [
        {"dept": "CS", "courses": 3, "withSyllabi": 0, "missingCourses": ["CS 310", "CS 321", "CS 799"]}]}
    state = [
        {"_id": "gmu:CS 310", "school": "gmu", "code": "CS 310", "lastSearched": now - timedelta(days=10), "ok": True},
        {"_id": "gmu:CS 321", "school": "gmu", "code": "CS 321", "lastSearched": now - timedelta(days=12), "ok": True},
    ]
    return FakeStore(coverage_doc=cov, search_state=state)


def test_run_says_every_course_was_searched_and_does_not_try_each_engine(monkeypatch, caplog):
    """December 2026: six engines each spent minutes finding no course to search, with quota to spare."""
    now = datetime(2026, 12, 22, 5, 17, 0, tzinfo=timezone.utc)
    store = _all_on_cooldown_store(now)
    calls = []
    real = search.coverage.get_or_compute_coverage
    monkeypatch.setattr(search.coverage, "get_or_compute_coverage",
                        lambda *a, **k: calls.append(1) or real(*a, **k))

    with caplog.at_level("INFO", logger="scraper"):
        counts = search.run_search(
            store, tavily_key="t", gemini_key="", engine_keys={"Exa": "e", "Serper": "s", "Keenable": "k"},
            session=FakeSession(), sleep=lambda s: None, now=now,
        )

    assert counts["queries"] == 0
    assert len(calls) == 1  # one look at the course list, not one per engine
    note = ("no course to search: all 2 eligible courses without a syllabus were searched in the last 90 days; "
            "the first is due again on 2027-03-10")
    assert f"search: {note}" in caplog.text
    assert f"search report: - {note[0].upper()}{note[1:]}" in caplog.text
    assert "saved 0 syllabi" not in caplog.text


def test_select_targets_reads_search_state_once():
    now = datetime(2026, 12, 22, tzinfo=timezone.utc)
    store = _all_on_cooldown_store(now)
    store.db["search_state"].find_one = lambda *a, **k: pytest.fail("one query per course")
    assert search.select_targets(store.db, now=now) == []


def test_budget_tracker_says_when_an_engine_comes_back():
    day = datetime(2026, 12, 22).date()

    def tracker(usage, **kw):
        return search.BudgetTracker(FakeStore(search_usage=usage).db, limit=30, today=day, prefix="x:", **kw)

    assert tracker([]).out_until() is None
    assert tracker([{"_id": "x:2026-12-22", "queries": 30}], monthly_limit=950).out_until() == "until 2026-12-23"
    assert tracker([{"_id": "x:2026-12", "queries": 950}], monthly_limit=950).out_until() == "until 2027-01-01"
    assert tracker([{"_id": "x:total", "queries": 900}], total_limit=900).out_until() == "for good (one-time quota)"


def test_engine_out_of_quota_does_not_stop_the_others(monkeypatch, caplog):
    now = datetime(2026, 12, 22, tzinfo=timezone.utc)
    cov = {"_id": "gmu", "school": "gmu", "departments": [{"dept": "CS", "courses": 1, "missingCourses": ["CS 310"]}]}
    store = FakeStore(coverage_doc=cov, search_usage=[{"_id": "tavily:2026-12", "queries": 950}])
    asked = []
    monkeypatch.setattr(search, "MORE_ENGINES", (
        ("Exa", "EXA_API_KEY", lambda s, q, **k: asked.append(q) or [], 60, 1500, None),))
    with caplog.at_level("INFO", logger="scraper"):
        search.run_search(store, tavily_key="t", gemini_key="", engine_keys={"Exa": "e"},
                          session=FakeSession(), sleep=lambda s: None, now=now)
    assert "search: Tavily quota used up until 2027-01-01" in caplog.text
    assert len(asked) == 1


@pytest.mark.parametrize("status, remembered", [(503, False), (429, False), (404, True)])
def test_a_download_that_failed_for_now_is_tried_again_later(status, remembered):
    class Session(FakeSession):
        def get(self, url, **kwargs):
            return FakeResponse(status)

    class Rejects(dict):
        def find_one(self, query):
            return self.get(query["_id"])

        def replace_one(self, query, doc, upsert=False):
            self[query["_id"]] = doc

        def create_index(self, *args, **kwargs):
            pass

    class Store:
        db = {"search_rejects": Rejects()}

        def is_curated(self, url):
            return False

        def file_for(self, url):
            return None

    Store.db["search_rejects"].clear()
    url = "https://mason.gmu.edu/~a/CS310.pdf"
    assert search._download(Session(), url, 0, lambda _: None) == (None, None, status)
    search._process_result(Store(), Session(), {"link": url, "title": "", "snippet": ""}, school="gmu", display_code="CS 310",
                           compact_code="CS310", delay=0, sleep=lambda _: None, now=None, seen_urls=set(),
                           seen_hashes=set(), reasons={})
    assert bool(Store.db["search_rejects"]) is remembered


def test_one_assignment_is_not_a_syllabus():
    rest = "Grading: correctness 60%, style 20%, tests 20%. See the textbook, chapter 5. Late work loses 10% a day."
    assert not search.is_syllabus_text("CS 310 Data Structures - Homework 3. " + rest)
    assert not search.is_syllabus_text("CS 310 Study Guide for the midterm. " + rest)
    assert search.is_syllabus_text("CS 310 Data Structures. Homework 30%, exams 70%. " + rest)
    assert search.is_syllabus_text("CS 310 Syllabus. Homework 1 is due in week 2. " + rest)


def test_catalog_pages_of_departments_are_listings_but_old_course_pages_are_not():
    assert search.is_listing_page("https://economics.gmu.edu/courses/econ306")
    assert search.is_listing_page("https://history.gmu.edu/courses/hist-615/course_sections/57437")
    assert not search.is_listing_page("https://ece.gmu.edu/courses/ECE545/index.html")


@pytest.mark.parametrize("text, section", [
    ("NURS 701-001: Health Policy. In compliance with Section 504 of the Rehabilitation Act", "001"),
    ("LAW 625-002 Antitrust. Sec. 102 of the Clayton Act", "002"),
    ("CS 310 Section 003. Section 508 applies", "003"),
    ("CHEM 211 Section DL1", "DL1"),
    ("Section 504 of the Rehabilitation Act", None),
    ("Read CS 330-331 first", None),
])
def test_the_section_is_not_a_law(text, section):
    assert search.section_in(text) == section


@pytest.mark.parametrize("url, saved", [
    ("https://physics.gmu.edu/a.pdf", "linked"),
    ("http://physics.gmu.edu/a.pdf", "copied"),  # the site only sends visitors to https addresses
    ("https://physics.gmu.edu/Syllabus%20%231.pdf", "copied"),  # "#" would cut the address short
])
def test_only_addresses_the_site_can_open_are_saved_as_links(monkeypatch, url, saved):
    monkeypatch.setattr(search, "extract_text", lambda data, ct: data.decode("latin-1"))
    pdf = b"%PDF-1.4 CS 310 Spring 2025 Grading policy: exams 100%. Office hours: Mon 1-3pm. Attendance required."
    result = search._process_result(FakeStore(), FakeSession(downloads={url: (pdf, "application/pdf")}),
                                    {"link": url, "title": "", "snippet": ""}, school="gmu", display_code="CS 310",
                                    compact_code="CS310", delay=0, sleep=lambda _: None, now=None, seen_urls=set(),
                                    seen_hashes=set(), reasons={})
    assert result == saved


def test_program_pages_and_portfolios_are_listings():
    assert search.is_listing_page("https://science.gmu.edu/academics/departments-units/chemistry-biochemistry/seminars")
    assert search.is_listing_page("https://mason.gmu.edu/~someone/portfolio/public/html/educ897.html")
    assert search.is_listing_page("https://mcl.gmu.edu/german/syllabi/index.html")
    assert search.is_listing_page("https://chhs.gmu.edu/nsg/nsg-syllabi.html")
    assert not search.is_listing_page("https://science.gmu.edu/media/phys-260-fall-2022")
    assert not search.is_listing_page("https://mason.gmu.edu/~someone/portfolio/public/syllabus/edrs797_syllabus.pdf")
