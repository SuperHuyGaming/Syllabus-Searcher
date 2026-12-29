import gzip
import io
from html import escape
import json
import re
import zipfile

import pytest
import requests

from syllabus_scraper import discover, docx, listings, sources
from syllabus_scraper.parse import Term
from syllabus_scraper.search import UNKNOWN_TERM

W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"


def make_docx(paragraphs, table=None):
    body = "".join(
        f'<w:p>{"<w:pPr><w:pStyle w:val=\"Heading1\"/></w:pPr>" if i == 0 else ""}<w:r><w:t>{escape(p)}</w:t></w:r></w:p>'
        for i, p in enumerate(paragraphs)
    )
    if table:
        rows = "".join(
            "<w:tr>" + "".join(f"<w:tc><w:p><w:r><w:t>{c}</w:t></w:r></w:p></w:tc>" for c in row) + "</w:tr>"
            for row in table
        )
        body += f"<w:tbl>{rows}</w:tbl>"
    xml = f'<?xml version="1.0"?><w:document xmlns:w="{W}"><w:body>{body}</w:body></w:document>'
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("word/document.xml", xml)
    return buf.getvalue()


SYLLABUS_HTML = (
    "<html><body><h1>CHEM 211 General Chemistry I - Fall 2020</h1>"
    "<p>Section 002. Instructor: Gerald Roberts</p>"
    "<p>Prerequisite: MATH 105. Office hours: Tue 2-4. Grading: exams 60%, labs 40%.</p>"
    "<p>CHEM 211 meets twice a week. Attendance is expected.</p></body></html>"
).encode()


class Res:
    def __init__(self, content, url=""):
        self.content = content
        self.url = url
        self.status_code = 200

    def json(self):
        return json.loads(self.content)


class FakeFetcher(sources.Fetcher):
    """A real Fetcher (memo included) whose network answers come from a dict of URL -> bytes."""

    def __init__(self, pages):
        super().__init__(delay=0)
        self.pages = pages
        self.calls = []

    def get(self, url, retries=3):
        if url in self.memo:
            return self.memo.pop(url)
        self.calls.append(url)
        for key, body in self.pages.items():
            if key in url:
                return Res(body, url)
        return None


class FakeCache:
    def __init__(self, catalog=(), instructors=()):
        self.catalog = set(catalog)
        self.pages = {}
        self.faculty = {}
        self._instructors = list(instructors)

    def listing_page(self, key):
        return self.pages.get(key)

    def save_listing_page(self, key, doc):
        self.pages[key] = {"_id": key, **doc}

    def faculty_page(self, key):
        return self.faculty.get(key)

    def save_faculty_page(self, key, doc):
        self.faculty[key] = {"_id": key, **doc}

    def instructor_names(self, now=None, refresh_days=30):
        return list(self._instructors)

    def course_title(self, code):
        return code if code in self.catalog else None


# ---------- Word files ----------

def test_docx_becomes_a_readable_web_page():
    data = make_docx(["BIOL 580 Syllabus", "Grading: exams 50% & labs <50%>"], table=[["Week", "Topic"], ["1", "Cells"]])
    assert docx.is_docx(data)
    page = docx.to_html(data, title="BIOL580 Fall 2026 syllabus").decode()
    assert page.startswith("<!doctype html>")
    assert "<h1>BIOL 580 Syllabus</h1>" in page
    assert "exams 50% &amp; labs &lt;50%&gt;" in page
    assert "<td>Week</td><td>Topic</td>" in page
    assert not docx.is_docx(b"%PDF-1.4")
    assert docx.to_html(b"PK\x03\x04 not really a zip") is None


def test_shared_path_saves_word_syllabi_as_html():
    data = make_docx(["BIOL 580 Advanced Topics", "Grading and office hours"])

    class Store:
        saved = {}

        def is_curated(self, url):
            return False

        def file_for(self, url):
            return None

        def course_offerings(self, code):
            return []

        def content_type(self, data, url):
            from syllabus_scraper.store import detect_content_type

            return detect_content_type(data, url)

        def save_file(self, data, url, content_type):
            self.saved[url] = (data, content_type)
            return "f1"

        def course_title(self, code):
            return "Advanced Topics"

        def save_offering(self, *args, **kwargs):
            pass

        def save_text(self, *args):
            pass

        def save_summary(self, *args):
            pass

    from syllabus_scraper.parse import Row

    row = Row(codes=["BIOL580"], section="001", title="", instructors=["Staff"],
              href="http://binf.gmu.edu/Syllabi/Fall2026/BIOL580.docx", term=Term("Fall", 2026), source="gmu-cos")
    store = Store()
    fetcher = FakeFetcher({"BIOL580.docx": data})
    assert listings.save_one(store, fetcher, listings.Listed(row)) == "saved"
    saved, content_type = store.saved["http://binf.gmu.edu/Syllabi/Fall2026/BIOL580.docx"]
    assert content_type.startswith("text/html") and b"BIOL 580 Advanced Topics" in saved


# ---------- reading a file ----------

def test_course_term_section_and_instructor_from_text():
    known = lambda code: code in {"CHEM211", "MATH105"}  # noqa: E731
    text = SYLLABUS_HTML.decode()
    assert discover.course_in_text(text, known) == "CHEM211"  # not the prerequisite
    assert discover.course_in_text("ROOM 101 and BLDG 200", known) is None
    assert discover.section_in_text(text) == "002"
    assert discover.instructor_in_text(text) == ["Roberts, Gerald"]
    assert discover.instructor_in_text("no names here") == ["Staff"]


def test_url_term():
    assert discover.url_term("https://mason.gmu.edu/~alaemmer/bio103/syllabus-summer-2025.pdf") == Term("Summer", 2025)
    assert discover.url_term("https://mason.gmu.edu/~grobert1/211syl_Fall2020.htm") == Term("Fall", 2020)
    assert discover.url_term("https://mason.gmu.edu/~x/bio103_S19.pdf") == Term("Spring", 2019)
    # F01 and S02 are sections when the term is written out.
    assert discover.url_term("https://mason.gmu.edu/~x/BIOL-103-F01-Spring-2026.pdf") == Term("Spring", 2026)
    assert discover.url_term("https://x.gmu.edu/2025/08/MUSI-100-S02-Fall-2025.pdf") == Term("Fall", 2025)
    assert discover.url_term("https://mason.gmu.edu/~kdavies/211SYL-07.html") is None


def test_wanted_skips_other_sources_and_non_documents():
    assert discover.wanted("http://mason.gmu.edu/~kdavies/211SYL-07.html")
    assert discover.wanted("https://mason.gmu.edu/~x/syllabus/")
    assert discover.wanted("https://mason.gmu.edu/~x/syllabus.docx")
    assert not discover.wanted("https://mason.gmu.edu/~x/syllabus.jpg")
    assert not discover.wanted("https://cs.gmu.edu/syllabi/x.pdf")  # cs source
    assert not discover.wanted("https://www3.gmu.edu/schools/vse/seor/syllabi/x.pdf")  # seor source
    assert not discover.wanted("https://example.com/gmu.edu/syllabus.pdf")
    assert not discover.wanted("https://notgmu.edu/syllabus.pdf")


def test_classify_reads_the_file_and_keeps_it_for_saving():
    url = "https://mason.gmu.edu/~grobert1/211syl_Fall2020.htm"
    fetcher = FakeFetcher({url: SYLLABUS_HTML})
    _, row = discover.classify(fetcher, url, "20201001000000", lambda c: c in {"CHEM211", "MATH105"})
    assert row.codes == ["CHEM211"] and row.term == Term("Fall", 2020) and row.section == "002"
    assert row.href == url and row.source == "gmu-discover"
    # Saving gets the same response without a second download.
    assert fetcher.get(url) is not None and fetcher.calls == [url]


def test_classify_falls_back_to_the_archive_and_rejects_non_syllabi():
    url = "https://mason.gmu.edu/~x/bio103.pdf"
    archived = "https://web.archive.org/web/20190101000000id_/" + url
    fetcher = FakeFetcher({archived: SYLLABUS_HTML.replace(b"Fall 2020", b"")})
    _, row = discover.classify(fetcher, url, "20190101000000", lambda c: c == "CHEM211")
    assert row.href == archived and row.term is UNKNOWN_TERM

    news = b"<html><body>CHEM 211 students win award. Read more news.</body></html>"
    assert discover.classify(FakeFetcher({url: news}), url, "2019", lambda c: True)[1] is None
    not_catalog = FakeFetcher({url: SYLLABUS_HTML})
    assert discover.classify(not_catalog, url, "2019", lambda c: False)[1] is None


# ---------- candidates and the run ----------

def cdx(*rows):
    return json.dumps([["timestamp", "original"], *[list(r) for r in rows]]).encode()


def test_rows_reads_each_file_once_and_caps_a_run():
    a = "https://mason.gmu.edu/~a/chem211_syllabus.htm"
    b = "https://mason.gmu.edu/~b/syllabus_news.htm"
    c = "https://mason.gmu.edu/~c/chem211_syllabus_spring2021.htm"
    pages = {
        "showNumPages": b"1",  # every index is one page here
        "url=mason.gmu.edu": cdx(("20201001000000", "http://mason.gmu.edu:80/~a/chem211_syllabus.htm"),
                                 ("20201101000000", b), ("20210301000000", c), ("20200101000000", "http://mason.gmu.edu/~a/pic.jpg")),
        "/cdx/search/cdx": cdx(),  # every other host: nothing
        a: SYLLABUS_HTML,
        b: b"<html><body>Syllabus news</body></html>",
        c: SYLLABUS_HTML.replace(b"Fall 2020", b"Spring 2021"),
    }
    cache = FakeCache(catalog={"CHEM211"})
    fetcher = FakeFetcher(pages)
    first = list(discover.rows(fetcher, listings.SINCE, cache=cache, classify_per_run=2, pages_per_run=100))
    # Newest captures first: c and b read this run, a waits.
    assert [i.row.term.label for i in first] == ["Spring 2021"]
    assert cache.pages[f"discover:file:{b}"] == {"_id": f"discover:file:{b}", "syllabus": False, "rules": discover.RULES}

    fetcher = FakeFetcher(pages)
    second = list(discover.rows(fetcher, listings.SINCE, cache=cache, classify_per_run=2, pages_per_run=100))
    assert sorted(i.row.term.label for i in second) == ["Fall 2020", "Spring 2021"]
    assert fetcher.calls == [a]  # finished indexes aren't asked again; only the new file is downloaded
    assert [i.row.term.label for i in listings.choose(second)] == ["Spring 2021"]


def test_big_index_is_read_a_few_pages_per_run_and_walked_again_later():
    from datetime import datetime, timedelta, timezone

    pages = {
        "showNumPages": b"3",
        "page=0": cdx(("20100101000000", "http://unknown.gmu.edu/syllabus.pdf")),
        "page=1": cdx(),
        "page=2": cdx(("20120101000000", "http://other.gmu.edu/x/syllabus.htm")),
    }
    now = datetime(2026, 11, 29, tzinfo=timezone.utc)
    cache = FakeCache()
    key = "discover:index:domain:gmu.edu"
    budget = [2]
    rows = discover.walk(FakeFetcher(pages), "gmu.edu", "domain", budget, cache=cache, now=now)
    assert rows == [("20100101000000", "http://unknown.gmu.edu/syllabus.pdf")] and budget == [0]
    assert cache.pages[key]["next"] == 2 and cache.pages[key]["doneAt"] is None
    rows = discover.walk(FakeFetcher(pages), "gmu.edu", "domain", [2], cache=cache, now=now)
    assert len(rows) == 2 and cache.pages[key]["next"] == 3 and cache.pages[key]["doneAt"] == now
    # Finished: no index queries until REWALK_DAYS have passed, but the rows are still returned.
    fetcher = FakeFetcher(pages)
    assert len(discover.walk(fetcher, "gmu.edu", "domain", [2], cache=cache, now=now + timedelta(days=5))) == 2
    assert fetcher.calls == []
    fetcher = FakeFetcher(pages)
    later = now + timedelta(days=discover.REWALK_DAYS + 1)
    assert len(discover.walk(fetcher, "gmu.edu", "domain", [5], cache=cache, now=later)) == 2
    assert any("showNumPages" in u for u in fetcher.calls) and cache.pages[key]["doneAt"] == later


def test_walk_while_offline():
    offline = b"<html><title>Internet Archive: Temporarily Offline</title></html>"
    fetcher = FakeFetcher({"/cdx/search/cdx": offline})
    assert discover.walk(fetcher, "mason.gmu.edu/", "prefix", [5], cache=FakeCache(), sleep=lambda _: None) is None


def test_spelled_out_subjects_file_name_number_and_syllabus_word():
    known = lambda code: code in {"CHEM211", "CHEM212", "BIOL103"}  # noqa: E731
    lab = "CHEMISTRY 211 George Mason University CHEMISTRY 211 Laboratory Syllabus Fall 2002. Attendance is required."
    assert discover.course_in_text(lab, known) == "CHEM211"
    assert discover.course_in_text("Bio 103 Summer 2025 syllabus", known) == "BIOL103"
    assert discover.looks_like_syllabus(lab)
    assert not discover.looks_like_syllabus("CHEMISTRY 211 club news. Attendance at the picnic is welcome.")
    # A CHEM 212 syllabus names its prerequisite CHEM 211 more often; the file name settles it.
    text = "CHEM 212 General Chemistry II. Prerequisite: CHEM 211. Review of CHEM 211 topics. CHEM 211 grade C."
    assert discover.course_in_text(text, known, "https://mason.gmu.edu/~g/212syl_Summer2019.htm") == "CHEM212"


def test_index_reading_stops_at_the_time_limit():
    import time as _time

    pages = {"showNumPages": b"5", "page=": cdx(("20100101000000", "http://x.gmu.edu/syllabus.pdf"))}
    budget = [100, _time.monotonic() - 1]  # already past the deadline
    fetcher = FakeFetcher(pages)
    assert discover.walk(fetcher, "gmu.edu", "domain", budget, cache=FakeCache()) == []
    assert fetcher.calls == []  # nothing asked once time is up
    assert discover._has_budget([3]) and not discover._has_budget([0])

# ---------- faculty pages ----------

@pytest.fixture(autouse=True)
def no_seeds(monkeypatch):
    """Other tests count every file read; the live seed list, Common Crawl and people pages would add to them."""
    monkeypatch.setattr(discover, "SEEDS", [])
    monkeypatch.setattr(discover, "COURSE_SITES", {})
    monkeypatch.setattr(discover, "CC_CRAWLS", 0)
    monkeypatch.setattr(discover, "PEOPLE_PAGES", [])
    monkeypatch.setattr(discover, "CHHS_PATHS", [])


def test_file_name_pattern_finds_faculty_syllabi_without_the_word():
    pattern = re.compile(discover.FILE_NAME_URL.removeprefix("urlkey:"))
    for key in ["edu,gmu,cs,people)/~white/cs367/syllabus.html", "edu,gmu,mason)/~grobert1/211syl-07.html",
                "edu,gmu,people,cs)/~kandrea/courses/f24/cs367.html", "edu,gmu,mason)/~x/math_113-fall.pdf"]:
        assert pattern.fullmatch(key), key
    for key in ["edu,gmu,mason)/~x/photo.jpg", "edu,gmu,mason)/~x/index.html", "edu,gmu,mason)/~x/cv2019.pdf"]:
        assert not pattern.fullmatch(key), key


def test_faculty_hosts_get_their_own_walk_and_seeds_are_read_live_only(monkeypatch):
    seed = "https://people.cs.gmu.edu/~white/CS367/syllabus.html"
    monkeypatch.setattr(discover, "SEEDS", [seed])
    pages = {
        "showNumPages": b"1",
        "/cdx/search/cdx": cdx(("20240101000000", "http://people.cs.gmu.edu/~k/cs367.html")),
    }
    cache = FakeCache()
    found = discover.candidates(FakeFetcher(pages), cache=cache, hosts=[], faculty_hosts=["people.cs.gmu.edu"])
    assert found == {"https://people.cs.gmu.edu/~k/cs367.html": "20240101000000", seed: None}
    assert "discover:index:prefix:people.cs.gmu.edu/:names" in cache.pages
    assert "discover:index:prefix:people.cs.gmu.edu/" not in cache.pages

    fetcher = FakeFetcher({})
    assert discover.classify(fetcher, seed, None, lambda c: True)[1] is None
    assert fetcher.calls == [seed]  # no archive copy to fall back to


def test_a_file_named_after_a_cross_listed_course_is_that_course():
    text = "HAP 361 / HI 361 Health Informatics Foundations. HAP 361 meets online. HAP 361 grading: exams."
    known = lambda code: code in {"HAP361", "HI361"}
    assert discover.course_in_text(text, known, "https://webdocs.gmu.edu/wp-content/uploads/HI-361_Syllabus.pdf") == "HI361"
    # Without the subject in the file name, the most-named code still wins.
    assert discover.course_in_text(text, known, "https://webdocs.gmu.edu/wp-content/uploads/361-syllabus.pdf") == "HAP361"
    # Named after a course that left the catalog: the other course is its prerequisite.
    text = "ACCT 330 Financial Accounting. Prerequisite: ACCT 203."
    assert discover.course_in_text(text, {"ACCT203"}.__contains__, "https://x.gmu.edu/ACCT 330 Syllabus.pdf") is None
    assert discover.course_in_text(text, {"ACCT203", "ACCT330"}.__contains__, "https://x.gmu.edu/ACCT 330 Syllabus.pdf") == "ACCT330"


def test_a_blank_instructor_line_is_staff_not_the_next_label():
    assert discover.instructor_in_text("Instructor:\nOffice Hours: by appointment") == ["Staff"]
    assert discover.instructor_in_text("Instructor: Renee Geschke\nOffice Hours: Tue") == ["Geschke, Renee"]


def test_a_term_in_the_file_name_beats_a_date_in_the_text():
    # The text's first date is an old revision; the file is for Spring 2026.
    html = SYLLABUS_HTML.replace(b"Fall 2020", b"revised Fall 2025")
    url = "https://webdocs.gmu.edu/wp-content/uploads/CHEM-211-Syllabus_Spring_2026.pdf"
    _, row = discover.classify(FakeFetcher({url: html}), url, "20260101000000", lambda c: c in {"CHEM211", "MATH105"})
    assert row.codes == ["CHEM211"] and row.term == Term("Spring", 2026)


# ---------- Common Crawl ----------

def cdx_member(*entries):
    """One gzip member of '<surt> <timestamp> <json>\\n' lines, as stored in a CC cdx-*.gz file."""
    lines = [f"{surt} {ts} {json.dumps(obj)}" for surt, ts, obj in entries]
    return gzip.compress(("\n".join(lines) + "\n").encode())


def build_cdx_index(blocks):
    """Builds (cluster_idx_bytes, {cdx_file: file_bytes}) from [(surt, ts, cdx_file, member_bytes), ...]."""
    files, idx_lines = {}, []
    for block_no, (surt, ts, cdx_file, member) in enumerate(blocks):
        buf = files.setdefault(cdx_file, bytearray())
        offset = len(buf)
        buf.extend(member)
        idx_lines.append(f"{surt} {ts}\t{cdx_file}\t{offset}\t{len(member)}\t{block_no}")
    return ("\n".join(idx_lines) + "\n").encode(), {k: bytes(v) for k, v in files.items()}


class SessionRes:
    def __init__(self, content, status_code=200, headers=None):
        self.content = content
        self.status_code = status_code
        self.headers = headers or {}
        self.closed = False

    def close(self):
        self.closed = True


class FakeSession:
    """Fake requests.Session serving byte-range blobs and/or scripted response queues."""

    def __init__(self, routes):
        self.routes = routes
        self.calls = []

    def get(self, url, headers=None, timeout=None, stream=False):
        range_hdr = (headers or {}).get("Range")
        self.calls.append((url, range_hdr))
        for key, target in self.routes.items():
            if key in url:
                item = target.pop(0) if isinstance(target, list) else target
                if isinstance(item, Exception):
                    raise item
                if isinstance(item, int):
                    return SessionRes(b"", status_code=item)
                if isinstance(item, SessionRes):
                    return item
                if callable(item):
                    return item(url, range_hdr)
                blob = item
                if range_hdr and range_hdr.startswith("bytes="):
                    start_s, end_s = range_hdr.removeprefix("bytes=").split("-", 1)
                    start = int(start_s)
                    end = min(int(end_s), len(blob) - 1)
                    if start >= len(blob):
                        return SessionRes(b"", status_code=416,
                                          headers={"Content-Range": f"bytes */{len(blob)}"})
                    slice_bytes = blob[start:end + 1]
                    return SessionRes(
                        slice_bytes, status_code=206,
                        headers={"Content-Range": f"bytes {start}-{end}/{len(blob)}"},
                    )
                return SessionRes(blob, status_code=200,
                                  headers={"Content-Length": str(len(blob))})
        return SessionRes(b"", status_code=404)


def _fetcher_with_session(pages=None, routes=None):
    fetcher = FakeFetcher(pages or {})
    fetcher.session = FakeSession(routes or {})
    return fetcher


def test_commoncrawl_binary_search_finds_block_range_including_block_before(monkeypatch):
    monkeypatch.setattr(discover, "CC_CLUSTER_WINDOW", 180)
    before = cdx_member(
        ("edu,gmf)/a.pdf", "20260101000000", {"url": "https://gmf.edu/syllabus.pdf", "status": "200", "mime": "application/pdf"}),
        ("edu,gmu)/early_syllabus.pdf", "20260101000000", {"url": "https://gmu.edu/early_syllabus.pdf", "status": "200", "mime": "application/pdf"}),
    )
    gmu_root = cdx_member(
        ("edu,gmu)/Syllabus.html", "20260101000000", {"url": "https://www.gmu.edu/Syllabus.html", "status": "200", "mime": "text/html"}),
    )
    gmu_sub = cdx_member(
        ("edu,gmu,mason)/~a/syl_syllabus.pdf", "20260101000000", {"url": "https://mason.gmu.edu/~a/syl_syllabus.pdf", "status": "200", "mime": "application/pdf"}),
    )
    after = cdx_member(
        ("edu,gmw)/syllabus.pdf", "20260101000000", {"url": "https://gmw.edu/syllabus.pdf", "status": "200", "mime": "application/pdf"}),
    )
    blocks = []
    for i in range(30):
        blocks.append((f"com,site{i:02d})/index.html", "20260101000000", "cdx-00000.gz", cdx_member()))
    blocks.append(("edu,gmf)/a.pdf", "20260101000000", "cdx-00001.gz", before))
    blocks.append(("edu,gmu)/Syllabus.html", "20260101000000", "cdx-00001.gz", gmu_root))
    blocks.append(("edu,gmu,mason)/~a/syl_syllabus.pdf", "20260101000000", "cdx-00002.gz", gmu_sub))
    for i in range(30):
        key = "edu,gmw)/syllabus.pdf" if i == 0 else f"org,site{i:02d})/index.html"
        blocks.append((key, "20260101000000", "cdx-00003.gz", after))

    cluster_idx, cdx_files = build_cdx_index(blocks)
    collinfo = json.dumps([{"id": "CC-MAIN-2026-47"}]).encode()
    routes = {"collinfo.json": collinfo, "cluster.idx": cluster_idx, **cdx_files}
    fetcher = _fetcher_with_session(routes=routes)
    cache = FakeCache()
    urls = discover.commoncrawl_urls(fetcher, cache=cache, crawls=1, sleep=lambda _: None)

    assert urls == [
        "https://gmu.edu/early_syllabus.pdf",
        "https://www.gmu.edu/Syllabus.html",
        "https://mason.gmu.edu/~a/syl_syllabus.pdf",
    ]
    cluster_calls = [c for c in fetcher.session.calls if "cluster.idx" in c[0]]
    # Binary search read only a small fraction of the ~3.5 KB cluster.idx (not all ~20 windows).
    assert len(cluster_calls) < 10
    assert len(cache.pages["discover:commoncrawl:CC-MAIN-2026-47"]["blocks"]) == 3


def test_commoncrawl_binary_search_no_exact_gmu_line_still_reads_block_before(monkeypatch):
    monkeypatch.setattr(discover, "CC_CLUSTER_WINDOW", 180)
    before = cdx_member(
        ("edu,gmf)/a.html", "20260101000000", {"url": "https://gmf.edu/syllabus.html", "status": "200"}),
        ("edu,gmu,webdocs)/syl.pdf", "20260101000000", {"url": "https://webdocs.gmu.edu/syllabus.pdf", "status": "200"}),
    )
    blocks = [(f"com,a{i:02d})/", "20260101000000", "cdx-00000.gz", cdx_member()) for i in range(20)]
    blocks.append(("edu,gmf)/a.html", "20260101000000", "cdx-00001.gz", before))
    blocks.extend((f"edu,gmw{i:02d})/", "20260101000000", "cdx-00002.gz", cdx_member()) for i in range(20))

    cluster_idx, cdx_files = build_cdx_index(blocks)
    collinfo = json.dumps([{"id": "CC-MAIN-2026-47"}]).encode()
    fetcher = _fetcher_with_session(routes={"collinfo.json": collinfo, "cluster.idx": cluster_idx, **cdx_files})
    urls = discover.commoncrawl_urls(fetcher, cache=FakeCache(), crawls=1, sleep=lambda _: None)
    assert urls == ["https://webdocs.gmu.edu/syllabus.pdf"]


def test_commoncrawl_gzip_parsing_filtering_and_oversized_200_rejected():
    from datetime import datetime, timezone

    member = cdx_member(
        ("edu,gmu)/", "20260101000000", {"url": "https://gmu.edu/Syllabus-2026.pdf", "status": "200", "mime": "application/pdf"}),
        ("edu,gmu,mason)/", "20260101000000", {"url": "https://mason.gmu.edu/~a/404_syllabus.pdf", "status": "404", "mime": "text/html"}),
        ("edu,gmu,mason)/", "20260101000000", {"url": "https://mason.gmu.edu/~a/about.html", "status": "200", "mime": "text/html"}),
        ("edu,gmu,webdocs)/", "20260101000000", {"url": "https://webdocs.gmu.edu/SYLLABUS.docx", "status": 200, "mime": "application/vnd.openxmlformats-officedocument.wordprocessingml.document"}),
        ("edu,notgmu)/", "20260101000000", {"url": "https://notgmu.edu/syllabus.pdf", "status": "200", "mime": "application/pdf"}),
        ("com,example)/", "20260101000000", {"url": "https://example.com/gmu.edu/syllabus.pdf", "status": "200", "mime": "application/pdf"}),
    )
    cluster_idx, cdx_files = build_cdx_index([("edu,gmu)/", "20260101000000", "cdx-00000.gz", member)])
    collinfo = json.dumps([{"id": "CC-MAIN-2026-47"}]).encode()
    now = datetime(2026, 12, 8, tzinfo=timezone.utc)
    cache = FakeCache()
    fetcher = _fetcher_with_session(routes={"collinfo.json": collinfo, "cluster.idx": cluster_idx, **cdx_files})
    urls = discover.commoncrawl_urls(fetcher, cache=cache, crawls=1, sleep=lambda _: None, now=now)
    assert urls == ["https://gmu.edu/Syllabus-2026.pdf", "https://webdocs.gmu.edu/SYLLABUS.docx"]
    assert cache.pages["discover:commoncrawl:CC-MAIN-2026-47"]["doneAt"] == now

    # Finished crawl is never read again; only collinfo.json is requested.
    fetcher2 = _fetcher_with_session(routes={"collinfo.json": collinfo})
    assert discover.commoncrawl_urls(fetcher2, cache=cache, crawls=1, sleep=lambda _: None, now=now) == urls
    assert fetcher2.session.calls == [(discover.CC_COLLINFO, None)]

    # Oversized HTTP 200 on a Range request (server ignoring Range) is rejected without crashing.
    huge_200 = SessionRes(b"", status_code=200, headers={"Content-Length": str(discover.CC_MAX_200_BYTES + 1)})
    fetcher3 = _fetcher_with_session(routes={"collinfo.json": collinfo, "cluster.idx": huge_200})
    assert discover.commoncrawl_urls(fetcher3, cache=FakeCache(), crawls=1, sleep=lambda _: None) == []


def test_commoncrawl_resumes_at_next_block():
    cluster_idx, cdx_files = build_cdx_index([
        ("edu,gmu)/a", "20260101000000", "cdx-00000.gz",
         cdx_member(("edu,gmu)/a", "20260101000000", {"url": "https://gmu.edu/syl0_syllabus.pdf", "status": "200"}))),
        ("edu,gmu)/b", "20260101000000", "cdx-00000.gz",
         cdx_member(("edu,gmu)/b", "20260101000000", {"url": "https://gmu.edu/syl1_syllabus.pdf", "status": "200"}))),
        ("edu,gmu)/c", "20260101000000", "cdx-00001.gz",
         cdx_member(("edu,gmu)/c", "20260101000000", {"url": "https://gmu.edu/syl2_syllabus.pdf", "status": "200"}))),
    ])
    collinfo = json.dumps([{"id": "CC-MAIN-2026-47"}]).encode()
    routes = {"collinfo.json": collinfo, "cluster.idx": cluster_idx, **cdx_files}
    cache = FakeCache()

    urls1 = discover.commoncrawl_urls(_fetcher_with_session(routes=routes), cache=cache, crawls=1,
                                    blocks_per_run=2, sleep=lambda _: None)
    assert urls1 == ["https://gmu.edu/syl0_syllabus.pdf", "https://gmu.edu/syl1_syllabus.pdf"]
    state = cache.pages["discover:commoncrawl:CC-MAIN-2026-47"]
    assert state["next"] == 2 and state["doneAt"] is None and len(state["blocks"]) == 3

    fetcher2 = _fetcher_with_session(routes=routes)
    urls2 = discover.commoncrawl_urls(fetcher2, cache=cache, crawls=1, blocks_per_run=2, sleep=lambda _: None)
    assert urls2 == [
        "https://gmu.edu/syl0_syllabus.pdf",
        "https://gmu.edu/syl1_syllabus.pdf",
        "https://gmu.edu/syl2_syllabus.pdf",
    ]
    assert cache.pages["discover:commoncrawl:CC-MAIN-2026-47"]["doneAt"] is not None
    # Resumed directly at block 2 (cdx-00001.gz), without re-reading cluster.idx or cdx-00000.gz.
    assert not any("cluster.idx" in u or "cdx-00000.gz" in u for u, _ in fetcher2.session.calls)
    assert any("cdx-00001.gz" in u for u, _ in fetcher2.session.calls)


def test_commoncrawl_retries_and_skips_failures_without_crashing():
    assert discover.commoncrawl_urls(_fetcher_with_session(routes={}), cache=FakeCache(),
                                     crawls=2, sleep=lambda _: None) == []

    cluster_idx, cdx_files = build_cdx_index([
        ("edu,gmu)/ok", "20260101000000", "cdx-00000.gz",
         cdx_member(("edu,gmu)/ok", "20260101000000", {"url": "https://mason.gmu.edu/~ok/syllabus.pdf", "status": "200"}))),
    ])
    collinfo = json.dumps([{"id": "CC-MAIN-2026-47"}, {"id": "CC-MAIN-2026-40"}]).encode()
    routes = {
        "collinfo.json": collinfo,
        "CC-MAIN-2026-47/indexes/cluster.idx": 503,
        "CC-MAIN-2026-40/indexes/cluster.idx": cluster_idx,
        "CC-MAIN-2026-40/indexes/cdx-00000.gz": [
            requests.ConnectionError("reset"),
            504,
            b"not-gzip",
            SessionRes(cdx_files["cdx-00000.gz"], status_code=206),
        ],
    }
    pauses = []
    urls = discover.commoncrawl_urls(_fetcher_with_session(routes=routes), cache=FakeCache(),
                                    crawls=2, sleep=pauses.append)
    assert urls == ["https://mason.gmu.edu/~ok/syllabus.pdf"]
    assert discover.CC_PAUSE in pauses and discover.CC_PAUSE * 2 in pauses


def test_commoncrawl_respects_own_deadline_independently_of_archive_walk(monkeypatch):
    import time as _time

    cluster_idx, cdx_files = build_cdx_index([
        ("edu,gmu)/a", "20260101000000", "cdx-00000.gz",
         cdx_member(("edu,gmu)/a", "20260101000000", {"url": "https://mason.gmu.edu/~cc/syllabus.pdf", "status": "200"}))),
    ])
    collinfo = json.dumps([{"id": "CC-MAIN-2026-47"}]).encode()
    fetcher = _fetcher_with_session(routes={"collinfo.json": collinfo, "cluster.idx": cluster_idx, **cdx_files})

    # Expired own deadline makes zero requests.
    assert discover.commoncrawl_urls(fetcher, cache=FakeCache(), crawls=1,
                                     deadline=_time.monotonic() - 1, sleep=lambda _: None) == []
    assert fetcher.session.calls == []

    # In candidates(), Common Crawl still runs with its own CC_MINUTES even when INDEX_MINUTES is 0.
    monkeypatch.setattr(discover, "INDEX_MINUTES", 0)
    fetcher2 = _fetcher_with_session(
        pages={"showNumPages": b"1", "/cdx/search/cdx": cdx(("20240101000000", "http://mason.gmu.edu/ia_syllabus.pdf"))},
        routes={"collinfo.json": collinfo, "cluster.idx": cluster_idx, **cdx_files},
    )
    found = discover.candidates(fetcher2, cache=FakeCache(), hosts=["mason.gmu.edu"], faculty_hosts=[],
                                cc_crawls=1, sleep=lambda _: None)
    assert found == {"https://mason.gmu.edu/~cc/syllabus.pdf": None}
    assert fetcher2.calls == []  # archive walk skipped due to INDEX_MINUTES=0, CC still ran


def test_candidates_adds_commoncrawl_live_only_without_overriding_archive():
    member = cdx_member(
        ("edu,gmu,mason)/a", "20260101000000", {"url": "https://mason.gmu.edu/~a/syllabus.pdf", "status": "200"}),
        ("edu,gmu,mason)/b", "20260101000000", {"url": "https://mason.gmu.edu/~b/new_syllabus.pdf", "status": "200"}),
        ("edu,gmu,mason)/c", "20260101000000", {"url": "https://mason.gmu.edu/~b/syllabus.jpg", "status": "200"}),
        ("edu,gmu,cs)/x", "20260101000000", {"url": "https://cs.gmu.edu/syllabi/x.pdf", "status": "200"}),
    )
    cluster_idx, cdx_files = build_cdx_index([("edu,gmu)/", "20260101000000", "cdx-00000.gz", member)])
    collinfo = json.dumps([{"id": "CC-MAIN-2026-47"}]).encode()
    fetcher = _fetcher_with_session(
        pages={
            "showNumPages": b"1",
            "url=mason.gmu.edu": cdx(("20240101000000", "http://mason.gmu.edu:80/~a/syllabus.pdf")),
            "/cdx/search/cdx": cdx(),
        },
        routes={"collinfo.json": collinfo, "cluster.idx": cluster_idx, **cdx_files},
    )
    found = discover.candidates(
        fetcher, cache=FakeCache(), hosts=["mason.gmu.edu"], faculty_hosts=[],
        cc_crawls=1, sleep=lambda _: None,
    )
    assert found == {
        "https://mason.gmu.edu/~a/syllabus.pdf": "20240101000000",
        "https://mason.gmu.edu/~b/new_syllabus.pdf": None,
    }

def test_new_discover_hosts_and_wanted():
    assert "people-ece.vse.gmu.edu" in discover.HOSTS
    assert "people-ece.vse.gmu.edu" in discover.FACULTY_HOSTS
    for host in ("art.gmu.edu", "carterschool.gmu.edu", "mechanical.gmu.edu",
                 "nlp.cs.gmu.edu", "c4i.gmu.edu", "seor.vse.gmu.edu"):
        assert host in discover.HOSTS
    for host in ("c4i.gmu.edu", "seor.vse.gmu.edu", "physics.gmu.edu"):
        assert host in discover.FACULTY_HOSTS
    assert discover.wanted("https://people-ece.vse.gmu.edu/~kgaj/syllabi/ECE545_Syllabus_Fall2026_001_DL1.pdf")
    assert discover.wanted("https://carterschool.gmu.edu/syllabus.pdf")
    assert discover.wanted("https://nlp.cs.gmu.edu/course/cs678-fall26/syllabus/")
    assert discover.wanted("https://c4i.gmu.edu/~pcosta/syllabi/CYSE700_S25_Syllabus.pdf")
    assert discover.wanted("https://seor.vse.gmu.edu/~klaskey/SYST664/Syllabus.html")
    assert discover.wanted("http://physics.gmu.edu/~dmaria/phys260spring2011/syllabusphys260.html")


def test_rejects_catalog_and_cehd_course_description_pages():
    from syllabus_scraper import search

    cehd_course = "https://cehd.gmu.edu/courses/HIST-100"
    catalog_course = "https://catalog.gmu.edu/courses/cs/"
    for url in (cehd_course, catalog_course, f"https://web.archive.org/web/20240101000000id_/{cehd_course}"):
        assert not discover.wanted(url)
        assert search.is_listing_page(url)
        fetcher = FakeFetcher({url: SYLLABUS_HTML})
        assert discover.classify(fetcher, url, "20240101000000", lambda _: True)[1] is None
        assert fetcher.calls == []


def test_offsite_faculty_hosts_are_wanted_but_other_sites_are_not():
    assert discover.wanted("https://dkepplinger.org/pub/syllabus/stat463_f2023.pdf")
    assert not discover.wanted("https://example.org/stat463.pdf")
    assert "https://coscc.science.gmu.edu/wp-content/uploads/2024/05/CHEM-322_Quantitative-Chemical-Analysis-Lecture.pdf" in open(discover.__file__, encoding="utf-8").read()


# ---------- faculty directory & personal pages ----------

def test_people_page_to_profile_to_teaching_subpage_to_syllabus(monkeypatch):
    people_url = "https://cs.gmu.edu/people/faculty"
    people_html = b"""<html><body>
        <a href="/profiles/kandrea">Kevin Andrea</a>
        <a href="/people/faculty/adjunct-faculty">Adjunct Faculty</a>
        <a href="https://mason.gmu.edu/~jsmith/">Jane Smith</a>
        <a href="https://maps.app.goo.gl/abc">Campus Map</a>
    </body></html>"""
    profile_html = b"""<html><body>
        <a href="https://people.cs.gmu.edu/~kandrea/">Kevin Andrea web page</a>
        <a href="https://scholar.google.com/citations?user=xyz">Google Scholar</a>
        <a href="https://twitter.com/kandrea">Twitter</a>
    </body></html>"""
    personal_html = b"""<html><body>
        <a href="/~kandrea/teaching.html">Teaching</a>
        <a href="/~kandrea/research.html">Research</a>
        <a href="/~kandrea/courses/cs367.html">CS 367</a>
        <a href="/~kandrea/c1.html">Course 1</a>
        <a href="/~kandrea/c2.html">Course 2</a>
        <a href="/~kandrea/c3.html">Course 3</a>
    </body></html>"""
    teaching_html = b"""<html><body>
        <a href="/~kandrea/syllabi/cs367_fall2025.html">CS 367 Syllabus</a>
        <a href="/~kandrea/photo.jpg">Photo</a>
    </body></html>"""
    jsmith_html = b"<html><body><a href='chem211_syl.html'>CHEM 211</a></body></html>"

    pages = {
        people_url: people_html,
        "https://cs.gmu.edu/profiles/kandrea": profile_html,
        "https://people.cs.gmu.edu/~kandrea/teaching.html": teaching_html,
        "https://people.cs.gmu.edu/~kandrea/courses/cs367.html": b"<html></html>",
        "https://people.cs.gmu.edu/~kandrea/c1.html": b"<html></html>",
        "https://people.cs.gmu.edu/~kandrea/c2.html": b"<html></html>",
        "https://people.cs.gmu.edu/~kandrea/c3.html": b"<html></html>",
        "https://people.cs.gmu.edu/~kandrea/": personal_html,
        "https://mason.gmu.edu/~jsmith/chem211_syl.html": SYLLABUS_HTML,
        "https://mason.gmu.edu/~jsmith/": jsmith_html,
    }
    monkeypatch.setattr(discover, "PEOPLE_PAGES", [people_url])
    cache = FakeCache(catalog={"CHEM211"})
    fetcher = FakeFetcher(pages)
    found = discover.candidates(fetcher, cache=cache, hosts=[], faculty_hosts=[], sleep=lambda _: None)

    assert "https://people.cs.gmu.edu/~kandrea/syllabi/cs367_fall2025.html" in found
    assert "https://mason.gmu.edu/~jsmith/chem211_syl.html" in found
    assert not any("photo.jpg" in u for u in found)
    # At most FACULTY_SUBPAGES_LIMIT (3) teaching subpages fetched (c2.html and c3.html skipped).
    assert "https://people.cs.gmu.edu/~kandrea/c2.html" not in fetcher.calls
    assert "https://people.cs.gmu.edu/~kandrea/c3.html" not in fetcher.calls
    # Feeds into discover.rows() like normal candidates.
    rows = list(discover.rows(FakeFetcher(pages), listings.SINCE, cache=cache, classify_per_run=10, pages_per_run=0))
    assert any(r.row.codes == ["CHEM211"] for r in rows)


def test_offsite_allowlist_is_scoped_to_people_page_discoveries():
    people_url = "https://statistics.gmu.edu/people/faculty"
    people_html = b'<html><body><a href="/profiles/rbai2">Ray Bai</a></body></html>'
    profile_html = b'<html><body><a href="https://raybai.org/">Personal Website</a></body></html>'
    raybai_html = b"""<html><body>
        <a href="/teaching/">Teaching</a>
        <a href="https://arbitrary-other.org/stat100.pdf">Other host</a>
    </body></html>"""
    teaching_html = b'<html><body><a href="/files/stat554.pdf">STAT 554 Syllabus</a></body></html>'

    pages = {
        people_url: people_html,
        "https://statistics.gmu.edu/profiles/rbai2": profile_html,
        "https://raybai.org/teaching/": teaching_html,
        "https://raybai.org/": raybai_html,
    }
    found = discover.candidates(FakeFetcher(pages), cache=FakeCache(), hosts=[], faculty_hosts=[],
                                people_pages=[people_url], sleep=lambda _: None)
    assert "https://raybai.org/files/stat554.pdf" in found
    assert "https://arbitrary-other.org/stat100.pdf" not in found
    # Global wanted() is NOT opened to raybai.org or arbitrary hosts.
    assert not discover.wanted("https://raybai.org/files/stat554.pdf")
    assert not discover.wanted("https://arbitrary-other.org/stat100.pdf")


def test_faculty_pages_rotate_and_respect_limit_and_deadline():
    from datetime import datetime, timedelta, timezone
    import time as _time

    people_url = "https://ece.gmu.edu/people/faculty"
    people_html = b"""<html><body>
        <a href="https://mason.gmu.edu/~u1/">U1</a>
        <a href="https://mason.gmu.edu/~u2/">U2</a>
        <a href="https://mason.gmu.edu/~u3/">U3</a>
    </body></html>"""
    pages = {
        people_url: people_html,
        "https://mason.gmu.edu/~u1/": b'<html><body><a href="s1.pdf">S1</a></body></html>',
        "https://mason.gmu.edu/~u2/": b'<html><body><a href="s2.pdf">S2</a></body></html>',
        "https://mason.gmu.edu/~u3/": b'<html><body><a href="s3.pdf">S3</a></body></html>',
    }
    cache = FakeCache()
    t0 = datetime(2026, 12, 1, tzinfo=timezone.utc)
    f1 = FakeFetcher(pages)
    u1 = discover.faculty_candidates(f1, cache=cache, people_pages=[people_url], pages_per_run=2, now=t0)
    assert len(u1) == 2
    assert "faculty:page:https://mason.gmu.edu/~u1/" in cache.faculty
    assert "faculty:page:https://mason.gmu.edu/~u2/" in cache.faculty
    assert "faculty:page:https://mason.gmu.edu/~u3/" not in cache.faculty

    # Run 2 picks up u3 (unchecked) and u1 (oldest checked).
    t1 = t0 + timedelta(days=1)
    f2 = FakeFetcher(pages)
    u2 = discover.faculty_candidates(f2, cache=cache, people_pages=[people_url], pages_per_run=2, now=t1)
    assert len(u2) == 3
    assert "https://mason.gmu.edu/~u3/" in f2.calls
    assert "https://mason.gmu.edu/~u1/" in f2.calls
    assert "https://mason.gmu.edu/~u2/" not in f2.calls

    # Expired deadline makes zero requests.
    f3 = FakeFetcher(pages)
    assert discover.faculty_candidates(f3, cache=cache, people_pages=[people_url],
                                       deadline=_time.monotonic() - 1, now=t1) == []
    assert f3.calls == []


def test_store_instructor_names_caches_in_faculty_pages_and_feeds_netid_guesses():
    from datetime import datetime, timedelta, timezone
    from unittest.mock import MagicMock
    from syllabus_scraper.store import Store

    store = Store.__new__(Store)
    faculty_docs = {}

    class Col:
        def find_one(self, q):
            return faculty_docs.get(q["_id"])

        def replace_one(self, q, doc, upsert=False):
            faculty_docs[q["_id"]] = doc

    store.db = {"faculty_pages": Col()}
    store.table = MagicMock()
    store.table.scan.return_value = {
        "Items": [
            {"instructors": ["Andrea, Kevin", "Staff"]},
            {"instructors": ["Andrea, Kevin", "Roberts, Gerald"]},
        ]
    }
    t0 = datetime(2026, 12, 1, tzinfo=timezone.utc)
    names = store.instructor_names(now=t0)
    assert names == ["Andrea, Kevin", "Roberts, Gerald"]
    assert store.table.scan.call_count == 1
    assert faculty_docs["discover:instructors"]["names"] == names

    # Cached within 30 days: no second DynamoDB scan.
    assert store.instructor_names(now=t0 + timedelta(days=10)) == names
    assert store.table.scan.call_count == 1

    # Refreshes after 30 days.
    store.instructor_names(now=t0 + timedelta(days=31))
    assert store.table.scan.call_count == 2

    # NetID guess from instructor_names() is fetched as mason.gmu.edu/~kandrea/.
    cache = FakeCache(instructors=["Andrea, Kevin"])
    fetcher = FakeFetcher({"https://mason.gmu.edu/~kandrea/": b'<html><a href="cs367.pdf">Syl</a></html>'})
    urls = discover.faculty_candidates(fetcher, cache=cache, people_pages=[], pages_per_run=5, now=t0)
    assert urls == ["https://mason.gmu.edu/~kandrea/cs367.pdf"]


def test_biology_in_hosts_and_chhs_paths_walked_2008_to_2015():
    assert "biology.gmu.edu" in discover.HOSTS
    pages = {
        "showNumPages": b"1",
        "url=chhs.gmu.edu%2Fnursing%2F": cdx(("20120101000000", "http://chhs.gmu.edu/nursing/nurs310.pdf")),
        "/cdx/search/cdx": cdx(),
    }
    fetcher = FakeFetcher(pages)
    found = discover.candidates(fetcher, cache=FakeCache(), hosts=[], faculty_hosts=[],
                                chhs_paths=["chhs.gmu.edu/nursing/"], sleep=lambda _: None)
    assert found == {"https://chhs.gmu.edu/nursing/nurs310.pdf": "20120101000000"}
    assert any("from=2008" in c and "to=2015" in c for c in fetcher.calls)


def test_a_file_that_only_failed_to_download_is_read_in_a_later_run(monkeypatch):
    monkeypatch.setattr(discover.time, "sleep", lambda _: None)
    url = "https://mason.gmu.edu/~a/chem211_syllabus.htm"
    old = "https://mason.gmu.edu/~b/chem211_syllabus.htm"
    monkeypatch.setattr(discover, "candidates", lambda *args, **kwargs: {url: "20201001000000", old: "20190101000000"})
    cache = FakeCache(catalog={"CHEM211"})
    # Saved before refusals said by which rules: it may only have failed to download.
    cache.save_listing_page(f"discover:file:{old}", {"syllabus": False})
    assert list(discover.rows(FakeFetcher({}), listings.SINCE, cache=cache)) == []
    assert cache.pages[f"discover:file:{url}"]["unanswered"] == 1
    found = list(discover.rows(FakeFetcher({url: SYLLABUS_HTML, old: SYLLABUS_HTML}), listings.SINCE, cache=cache))
    assert len(found) == 2
    again = FakeFetcher({})
    assert len(list(discover.rows(again, listings.SINCE, cache=cache))) == 2 and again.calls == []


def test_a_file_that_never_answers_is_given_up(monkeypatch):
    url = "https://mason.gmu.edu/~a/chem211_syllabus.htm"
    monkeypatch.setattr(discover, "candidates", lambda *args, **kwargs: {url: None})
    cache, fetcher = FakeCache(catalog={"CHEM211"}), FakeFetcher({})
    for _ in range(5):
        assert list(discover.rows(fetcher, listings.SINCE, cache=cache)) == []
    assert fetcher.calls == [url] * discover.GIVE_UP_AFTER


def test_docx_form_fields_headers_and_text_boxes_are_read():
    w = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
    mc = 'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"'
    par = lambda text: f"<w:p><w:r><w:t>{text}</w:t></w:r></w:p>"  # noqa: E731
    field = lambda inner: f"<w:sdt><w:sdtPr/><w:sdtContent>{inner}</w:sdtContent></w:sdt>"  # noqa: E731
    box = f"<w:p><mc:AlternateContent><mc:Choice><w:r><w:t>Box</w:t></w:r></mc:Choice><mc:Fallback><w:r><w:t>Box</w:t></w:r></mc:Fallback></mc:AlternateContent></w:p>"
    row = "<w:tbl>" + field("<w:tr><w:tc>" + par("Week 1") + "</w:tc></w:tr>") + "</w:tbl>"
    body = field(par("Instructor: Jane Smith")) + box + row
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as zf:
        zf.writestr("word/document.xml", f"<w:document {w} {mc}><w:body>{body}</w:body></w:document>")
        zf.writestr("word/header1.xml", f"<w:hdr {w}>{par('BIOL 580 Fall 2024')}</w:hdr>")
        zf.writestr("word/header2.xml", f"<w:hdr {w}>{par('BIOL 580 Fall 2024')}</w:hdr>")
    page = docx.to_html(buffer.getvalue()).decode()
    assert page.count("BIOL 580 Fall 2024") == 1 and page.count("Box") == 1
    assert "Instructor: Jane Smith" in page and "<td>Week 1</td>" in page


def test_dead_links_at_the_start_do_not_stop_the_run(monkeypatch):
    monkeypatch.setattr("syllabus_scraper.unanswered.time.sleep", lambda _: None)
    old, new = "https://mason.gmu.edu/~b/chem211_syllabus.htm", "https://mason.gmu.edu/~c/chem211_syllabus.htm"
    dead = [f"https://mason.gmu.edu/~a{i}/chem211_syllabus.htm" for i in range(6)]
    found = {**dict.fromkeys(dead), new: "20190101000000", old: "20180101000000"}
    monkeypatch.setattr(discover, "candidates", lambda *args, **kwargs: found)
    cache = FakeCache(catalog={"CHEM211"})
    saved = discover.wayback_url("20180101000000", old)
    cache.save_listing_page(f"discover:file:{old}", {
        "syllabus": True, "codes": ["CHEM211"], "section": "All", "instructors": ["Staff"], "href": saved,
        "season": "Fall", "year": 2018})

    class Archive(FakeFetcher):
        def get(self, url, retries=3):
            return super().get(url.removesuffix("#again"), retries)

    assert len(list(discover.rows(Archive({saved: SYLLABUS_HTML, new: SYLLABUS_HTML}), listings.SINCE, cache=cache))) == 2
    assert cache.pages[f"discover:file:{dead[0]}"]["unanswered"] == 1


def test_a_page_that_lists_syllabi_is_not_one():
    listing = "PUAD - Spring 2017 Syllabi. PUAD 502 Administration. PUAD 540 Policy. Grading and attendance rules are in each file."
    assert not discover.looks_like_syllabus(listing.replace("Grading and attendance rules are in each file.", "Grading, final exam."))
    assert not discover.looks_like_syllabus("MPA program. Grading and attendance rules follow the catalog. Honor code.")


def test_a_retired_course_is_not_filed_under_its_prerequisite():
    page = ("<html><body>CHEM 617 Organic Structural Spectroscopy Fall 2012 syllabus. Grading policy: two exams. "
            + "Office hours: Monday. " * 100 + "Prerequisite: CHEM 314.</body></html>").encode()
    row = discover._row_of(None, "https://mason.gmu.edu/~p/617syllb.html", "x", None, page, lambda code: code == "CHEM314")
    assert row is None
    row = discover._row_of(None, "https://mason.gmu.edu/~p/617syllb.html", "x", None, page, lambda code: code == "CHEM617")
    assert row.codes == ["CHEM617"]


def test_a_course_website_that_never_says_its_number_gets_the_course_checked_by_hand(monkeypatch):
    site = "https://gd.example.org/junior24-spring/"
    text = ("George Mason University Junior Core Spring 24 Semester: Spring 2024 Instructor: Pat Doe Office hours: Thursdays. Grading: projects 80%, "
            "attendance 20%. Course schedule by week. Prerequisites: AVT 110 and AVT 180. Late work policy.")
    pages = {site: f"<html><body>{text}</body></html>".encode()}
    known = {"AVT110", "AVT180", "AVT303"}.__contains__
    assert discover.classify(FakeFetcher(pages), site, None, known)[1].codes == ["AVT110"]  # a prerequisite

    monkeypatch.setattr(discover, "COURSE_SITES", {site: ("AVT303", "Spring 2024")})
    row = discover.classify(FakeFetcher(pages), site, None, known)[1]
    assert (row.codes, row.term.label) == (["AVT303"], "Spring 2024")
    # Neither a course that left the catalog nor a site that now shows something else.
    assert discover.classify(FakeFetcher(pages), site, None, {"AVT180"}.__contains__)[1] is None
    moved = {site: b"<html><body>AVT 303 has a new website. Office hours moved.</body></html>"}
    assert discover.classify(FakeFetcher(moved), site, None, known)[1] is None


def test_course_websites_are_read_on_every_host_and_judged_again_after_a_refusal(monkeypatch):
    site = "https://gd.example.org/web22-spring/"
    monkeypatch.setattr(discover, "COURSE_SITES", {site: ("AVT420 AVT619", "Spring 2022")})
    pages = {site: b"<html><body>Syllabus. Office hours: Monday. Grading: projects. Course schedule. AVT 415.</body></html>"}
    cache = FakeCache(catalog={"AVT415", "AVT420", "AVT619"})
    cache.pages[f"discover:file:{site}"] = {"syllabus": False, "rules": discover.RULES}
    items = list(discover.rows(FakeFetcher(pages), listings.SINCE, cache=cache, pages_per_run=0, sleep=lambda s: None))
    assert [(i.row.codes, i.row.term.label) for i in items] == [(["AVT420", "AVT619"], "Spring 2022")]


def test_a_corrected_course_website_replaces_the_saved_verdict(monkeypatch):
    site = "https://gd.example.org/web22-spring/"
    pages = {site: b"<html><body>Syllabus. Office hours: Monday. Grading: projects. Course schedule. gmu.edu</body></html>"}
    cache = FakeCache(catalog={"AVT415", "AVT420", "AVT619"})
    for codes in ("AVT420 AVT619", "AVT415 AVT619"):
        monkeypatch.setattr(discover, "COURSE_SITES", {site: (codes, "Spring 2022")})
        items = list(discover.rows(FakeFetcher(pages), listings.SINCE, cache=cache, pages_per_run=0, sleep=lambda s: None))
        assert [(i.row.codes, i.checked) for i in items] == [(codes.split(), True)]


REAL_COURSE_SITES = dict(discover.COURSE_SITES)  # before no_seeds empties it


def test_the_course_websites_are_well_formed():
    assert REAL_COURSE_SITES
    for url, (codes, term) in REAL_COURSE_SITES.items():
        assert discover.canonical(url) == url
        assert all(discover.CODE.fullmatch(code) for code in codes.split()) and (not term or discover.parse_term(term))


def test_a_syllabus_on_an_outside_site_must_name_the_university():
    text = "<html><body>BIOL 213 Syllabus. Office hours: Monday. Grading: exams 60%. Course schedule. {}</body></html>"
    site = "https://pat-doe.org/teaching/biol213.html"
    other = {site: text.format("University of Somewhere").encode()}
    ours = {site: text.format("Email: pdoe@gmu.edu").encode()}
    assert discover.classify(FakeFetcher(other), site, None, lambda c: True)[1] is None
    assert discover.classify(FakeFetcher(ours), site, None, lambda c: True)[1].codes == ["BIOL213"]
    own = "https://mason.gmu.edu/~pdoe/biol213.html"
    assert discover.classify(FakeFetcher({own: other[site]}), own, None, lambda c: True)[1].codes == ["BIOL213"]


def test_only_home_pages_linked_from_a_profile_are_read_as_personal_sites():
    for url in ["https://robertmatz.com/", "http://elizabethsgpaul.com", "https://jdoe.github.io/teaching",
                "https://www.indiana.edu/~jdoe/home.html", "https://sites.google.com/view/jdoe/teaching"]:
        assert discover._is_home_page(url), url
    for url in ["https://www.cnn.com/2018/08/22/opinions/some-story/index.html", "https://uncpress.org/book/9781469625362/a/",
                "https://news.example.com/view.php?ud=2023", "https://example.org/cv.pdf", "http://Watershed Lit",
                "https://example.org/a-very-long-title-of-a-news-story"]:
        assert not discover._is_home_page(url), url


def test_outside_sites_give_only_links_that_look_like_courses():
    people_url = "https://english.gmu.edu/people/all_faculty"
    pages = {
        people_url: b'<a href="/people/pdoe">Pat Doe</a>',
        "https://english.gmu.edu/people/pdoe": b'<a href="https://pat-doe.org/">Site</a>'
                                               b'<a href="https://news.example.com/2020/01/02/story/">Story</a>',
        "https://pat-doe.org/": b'<a href="/english-324/">English 324</a><a href="/about/">About</a>'
                                b'<a href="/files/f19.pdf">Syllabus</a><a href="/files/paper.pdf">Paper</a>',
    }
    fetcher = FakeFetcher(pages)
    urls = discover.faculty_candidates(fetcher, cache=FakeCache(), people_pages=[people_url], pages_per_run=5)
    assert urls == ["https://pat-doe.org/english-324/", "https://pat-doe.org/files/f19.pdf"]
    assert not any("news.example.com" in url for url in fetcher.calls)


def test_a_file_accepted_by_older_rules_is_judged_again_before_saving():
    url = "http://mason.gmu.edu/~a/puad_syllabus.htm"
    pages = {"showNumPages": b"1", "url=mason.gmu.edu": cdx(("20201001000000", url)), "/cdx/search/cdx": cdx()}
    key = f"discover:file:{discover.canonical(url)}"
    cache = FakeCache(catalog={"PUAD622"})
    cache.pages[key] = {"syllabus": True, "codes": ["PUAD622"], "section": "All", "instructors": ["Staff"],
                        "href": url, "season": "Fall", "year": 2006}
    item, = discover.rows(FakeFetcher(pages), listings.SINCE, cache=cache, pages_per_run=100, sleep=lambda s: None)
    parts = " Office hours: Monday. Grading: exam 50%, paper 50%. Required readings. Course schedule: Week 1, Week 2. "
    assert item.accepts("PUAD 622 Program Evaluation Syllabus." + parts)
    assert item.accepts("PUAD 622 Program Evaluation." + parts)  # never calls itself a syllabus
    assert cache.pages[key]["syllabus"]
    # PUAD 741 left the catalog; its syllabus names PUAD 622 further down.
    assert not item.accepts("PUAD 741 Policy Analysis Syllabus." + parts + "x " * 900 + "Covered in PUAD 622.")
    assert cache.pages[key]["syllabus"] is False
    assert not item.accepts("Course Syllabi and Schedule. Skip to content. PUAD 622 Fall 2006")


def test_files_named_after_a_missing_course_are_read_first():
    urls = ["https://mason.gmu.edu/~a/math113.pdf", "https://mason.gmu.edu/~b/syllabus.pdf",
            "https://mason.gmu.edu/~c/fall2023/hist387_syl.pdf", "https://mason.gmu.edu/~d/csi-899/syllabus.pdf",
            "https://mason.gmu.edu/~e/room101.pdf"]
    missing = {"CSI 899", "HIST 387", "MATH 999"}
    assert sorted(urls, key=lambda url: discover.reading_rank(url, missing)) == [urls[2], urls[3], urls[1], urls[4], urls[0]]


def test_without_a_coverage_report_the_order_stays():
    assert {discover.reading_rank(url, set()) for url in ("https://a.edu/math113.pdf", "https://a.edu/x.pdf")} == {1}


def test_the_old_course_portal_is_left_alone():
    assert not discover.wanted("https://mymasonportal.gmu.edu/bbcswebdav/orgs/X/GOVT-319-001-FA-23.pdf")
    assert discover.wanted("https://mason.gmu.edu/~a/GOVT-319-001-FA-23.pdf")
