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
    def __init__(self, catalog=()):
        self.catalog = set(catalog)
        self.pages = {}

    def listing_page(self, key):
        return self.pages.get(key)

    def save_listing_page(self, key, doc):
        self.pages[key] = {"_id": key, **doc}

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
    row = discover.classify(fetcher, url, "20201001000000", lambda c: c in {"CHEM211", "MATH105"})
    assert row.codes == ["CHEM211"] and row.term == Term("Fall", 2020) and row.section == "002"
    assert row.href == url and row.source == "gmu-discover"
    # Saving gets the same response without a second download.
    assert fetcher.get(url) is not None and fetcher.calls == [url]


def test_classify_falls_back_to_the_archive_and_rejects_non_syllabi():
    url = "https://mason.gmu.edu/~x/bio103.pdf"
    archived = "https://web.archive.org/web/20190101000000id_/" + url
    fetcher = FakeFetcher({archived: SYLLABUS_HTML.replace(b"Fall 2020", b"")})
    row = discover.classify(fetcher, url, "20190101000000", lambda c: c == "CHEM211")
    assert row.href == archived and row.term is UNKNOWN_TERM

    news = b"<html><body>CHEM 211 students win award. Read more news.</body></html>"
    assert discover.classify(FakeFetcher({url: news}), url, "2019", lambda c: True) is None
    not_catalog = FakeFetcher({url: SYLLABUS_HTML})
    assert discover.classify(not_catalog, url, "2019", lambda c: False) is None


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
    assert cache.pages[f"discover:file:{b}"] == {"_id": f"discover:file:{b}", "syllabus": False}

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
    """Other tests count every file read; the live seed list and Common Crawl would add to them."""
    monkeypatch.setattr(discover, "SEEDS", [])
    monkeypatch.setattr(discover, "CC_CRAWLS", 0)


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
    assert discover.classify(fetcher, seed, None, lambda c: True) is None
    assert fetcher.calls == [seed]  # no archive copy to fall back to


def test_a_file_named_after_a_cross_listed_course_is_that_course():
    text = "HAP 361 / HI 361 Health Informatics Foundations. HAP 361 meets online. HAP 361 grading: exams."
    known = lambda code: code in {"HAP361", "HI361"}
    assert discover.course_in_text(text, known, "https://webdocs.gmu.edu/wp-content/uploads/HI-361_Syllabus.pdf") == "HI361"
    # Without the subject in the file name, the most-named code still wins.
    assert discover.course_in_text(text, known, "https://webdocs.gmu.edu/wp-content/uploads/361-syllabus.pdf") == "HAP361"


def test_a_blank_instructor_line_is_staff_not_the_next_label():
    assert discover.instructor_in_text("Instructor:\nOffice Hours: by appointment") == ["Staff"]
    assert discover.instructor_in_text("Instructor: Renee Geschke\nOffice Hours: Tue") == ["Geschke, Renee"]


def test_a_term_in_the_file_name_beats_a_date_in_the_text():
    # The text's first date is an old revision; the file is for Spring 2026.
    html = SYLLABUS_HTML.replace(b"Fall 2020", b"revised Fall 2025")
    url = "https://webdocs.gmu.edu/wp-content/uploads/CHEM-211-Syllabus_Spring_2026.pdf"
    row = discover.classify(FakeFetcher({url: html}), url, "20260101000000", lambda c: c in {"CHEM211", "MATH105"})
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
        assert discover.classify(fetcher, url, "20240101000000", lambda _: True) is None
        assert fetcher.calls == []


def test_offsite_faculty_hosts_are_wanted_but_other_sites_are_not():
    assert discover.wanted("https://dkepplinger.org/pub/syllabus/stat463_f2023.pdf")
    assert not discover.wanted("https://example.org/stat463.pdf")
    assert "https://coscc.science.gmu.edu/wp-content/uploads/2024/05/CHEM-322_Quantitative-Chemical-Analysis-Lecture.pdf" in open(discover.__file__, encoding="utf-8").read()
