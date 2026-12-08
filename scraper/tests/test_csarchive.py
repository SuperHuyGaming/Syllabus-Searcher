import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

import scrape
from syllabus_scraper import csarchive, listings
from syllabus_scraper.parse import Term

FIXTURES = Path(__file__).parent / "fixtures"
TREE_JSON = (FIXTURES / "csarchive_tree.json").read_text(encoding="utf-8")
FALL2024_MD = (FIXTURES / "csarchive_fall2024.md").read_text(encoding="utf-8")
SPRING2024_MD = (FIXTURES / "csarchive_spring2024.md").read_text(encoding="utf-8")
FALL2017_MD = (FIXTURES / "csarchive_fall2017.md").read_text(encoding="utf-8")
SAMPLE_HTML = (FIXTURES / "csarchive_sample.html").read_bytes()


class FakeFetcher:
    def __init__(self, pages):
        self.pages = pages
        self.asked = []

    def get(self, url, retries=3):
        self.asked.append(url)
        body = self.pages.get(url)
        if body is None:
            return None
        raw = body.encode("utf-8") if isinstance(body, str) else body

        class Res:
            content = raw

            @staticmethod
            def json():
                return json.loads(raw.decode("utf-8"))

        return Res()


class CatalogCache(dict):
    def __init__(self, catalog=None):
        super().__init__()
        self.catalog = catalog

    def listing_page(self, url):
        return self.get(url)

    def save_listing_page(self, url, doc):
        self[url] = doc

    def course_title(self, code):
        if self.catalog is None:
            return code
        return self.catalog.get(code)


def test_registration_in_scrape():
    assert scrape.LISTING_SOURCES["csarchive"] is csarchive.rows
    assert "csarchive" in scrape.CACHED_SOURCES
    assert "csarchive" not in scrape.LINK_ONLY_SOURCES
    assert "csarchive" in scrape.FILL_ONLY_SOURCES  # only fills courses with no syllabus, never duplicates cs.gmu.edu files


@pytest.mark.parametrize(
    "raw, expected",
    [
        ("Fall2024", Term("Fall", 2024)),
        ("Spring2007", Term("Spring", 2007)),
        ("Summer2020", Term("Summer", 2020)),
        ("", None),
        ("README", None),
    ],
)
def test_parse_folder_term(raw, expected):
    assert csarchive.parse_folder_term(raw) == expected


@pytest.mark.parametrize(
    "raw, expected",
    [
        ("CS 310", ["CS310"]),
        ("cs600", ["CS600"]),
        ("COMP 502", ["COMP502"]),
        ("112", ["CS112"]),
        ("CS 450/550", ["CS450", "CS550"]),
        ("CS 480 / CS 580", ["CS480", "CS580"]),
        ("SWE/CS 795", ["SWE795", "CS795"]),
        ("CS/SWE-795", ["CS795", "SWE795"]),
        ("CS 695 / SWE 699", ["CS695", "SWE699"]),
        ("CS 499 / ISA 564", ["CS499", "ISA564"]),
        ("cs 4583", []),
    ],
)
def test_parse_codes(raw, expected):
    assert csarchive.parse_codes(raw) == expected


@pytest.mark.parametrize(
    "raw, expected",
    [
        ("", "N/A"),
        ("All Sections", "All"),
        ("-001/-002", "001, 002"),
        ("001, 003, and 004", "001, 003, 004"),
        ("001 (DL)", "001, DL"),
        ("1", "001"),
        ("450-004/550-005", "004, 005"),
    ],
)
def test_parse_sections(raw, expected):
    assert csarchive.parse_sections(raw) == expected


@pytest.mark.parametrize(
    "raw, expected",
    [
        ("Kamranfar, P", ["Kamranfar, P"]),
        ("richards, d", ["Richards, D"]),
        ("All,", ["All instructors"]),
        ("All Instructors,", ["All instructors"]),
        ("Abdelmoumin, Gopalkrishna, Zaman,", ["Abdelmoumin", "Gopalkrishna", "Zaman"]),
        ("Luke, S; Otten, J", ["Luke, S", "Otten, J"]),
        ("Otten, J    Luke, S", ["Otten, J", "Luke, S"]),
        ("", ["Staff"]),
    ],
)
def test_parse_instructors(raw, expected):
    assert csarchive.parse_instructors(raw) == expected


def test_parse_archive_filename():
    term = Term("Fall", 2024)
    r1 = csarchive.parse_archive_filename("docs/pdf_html/Fall2024/SWE_621SoundararajanSDL1_002.pdf", term)
    assert r1.codes == ["SWE621"]
    assert r1.section == "DL1, 002"
    assert r1.instructors == ["Soundararajan, S"]
    assert r1.href == f"{csarchive.RAW_BASE}/docs/pdf_html/Fall2024/SWE_621SoundararajanSDL1_002.pdf"

    r2 = csarchive.parse_archive_filename("docs/pdf_html/Spring2022/SWE-795MoranK001004.html", Term("Spring", 2022))
    assert r2.codes == ["SWE795"]
    assert r2.section == "001, 004"
    assert r2.instructors == ["Moran, K"]

    r3 = csarchive.parse_archive_filename("docs/pdf_html/Fall2024/cs330richardsd005.html", term)
    assert r3.codes == ["CS330"]
    assert r3.section == "005"

    r4 = csarchive.parse_archive_filename("docs/pdf_html/Summer2020/112NearyMB01.html", Term("Summer", 2020))
    assert r4.codes == ["CS112"]
    assert r4.section == "B01"
    assert r4.instructors == ["Neary, M"]

    assert csarchive.parse_archive_filename("docs/pdf_html/Fall2024/002.pdf", term) is None


def test_parse_tree_and_markdown_fixtures():
    md_terms, files_by_term = csarchive.parse_tree(json.loads(TREE_JSON))
    assert [t.label for t, _ in md_terms] == ["Fall 2024", "Spring 2024", "Fall 2017"]
    assert len(files_by_term[Term("Fall", 2024)]) == 7

    fall24 = csarchive.parse_term_markdown(FALL2024_MD, Term("Fall", 2024))
    assert len(fall24) == 6
    by_href = {r.href.rsplit("/", 1)[-1]: r for r in fall24}
    assert by_href["CS_310AllAll.html"].codes == ["CS310"]
    assert by_href["CS_310AllAll.html"].section == "All"
    assert by_href["CS_310AllAll.html"].title == "Data Structures"
    assert by_href["CS_310AllAll.html"].instructors == ["All instructors"]
    assert by_href["CS_310AllAll.html"].source == "gmu-csarchive"
    assert by_href["002.pdf"].codes == ["CS450"]
    assert by_href["002.pdf"].section == "001, 002"
    assert by_href["CS_499_ISA564SeymerPAll.pdf"].codes == ["CS499", "ISA564"]

    # Shifted Spring 2024 row uses filename metadata; misaligned bare section '010.pdf' is dropped.
    spring24 = csarchive.parse_term_markdown(SPRING2024_MD, Term("Spring", 2024))
    assert [(r.codes, r.href.rsplit("/", 1)[-1]) for r in spring24] == [
        (["COMP502"], "COMP_502EllisW.pdf"),
        (["CS110"], "CS_110Dimitriadis_Maddox-002_-003.html"),
    ]
    assert spring24[1].section == "002, 003"
    assert spring24[1].instructors == ["Dimitriadis", "Maddox"]

    fall17 = csarchive.parse_term_markdown(FALL2017_MD, Term("Fall", 2017))
    assert [r.codes for r in fall17] == [["CS469"], ["SWE795", "CS795"], ["INFS612"], ["EC511"]]


def test_rows_covers_older_terms_filters_catalog_and_caches():
    pages = {
        csarchive.TREE_URL: TREE_JSON,
        csarchive.raw_url("docs/Markdown/Fall2024.md"): FALL2024_MD,
        csarchive.raw_url("docs/Markdown/Spring2024.md"): SPRING2024_MD,
        csarchive.raw_url("docs/Markdown/Fall2017.md"): FALL2017_MD,
    }
    catalog = {
        "CS109": "Intro B", "CS110": "Essentials", "CS310": "Data Structures",
        "CS450": "Databases", "CS550": "Database Systems", "CS499": "Topics",
        "ISA564": "Security", "SWE621": "Software Design", "COMP502": "Foundations",
        "CS469": "Security Eng", "SWE795": "Topics", "CS795": "Topics", "INFS612": "Intrusion",
    }
    cache = CatalogCache(catalog)
    fetcher = FakeFetcher(pages)
    now = datetime(2026, 12, 8, tzinfo=timezone.utc)

    items = list(csarchive.rows(fetcher, listings.SINCE, cache=cache, now=now))
    # 6 Fall2024 MD + 1 unlinked SWE621 + 2 Spring2024 + 3 Fall2017 catalog rows (EC511 dropped) = 12
    assert len(items) == 12
    terms = {item.row.term for item in items}
    assert Term("Fall", 2017) in terms  # older than Spring 2018 is still covered
    assert any(item.row.codes == ["SWE621"] for item in items)
    assert not any("EC511" in item.row.codes for item in items)
    assert len(fetcher.asked) == 4  # 1 tree call + 3 raw markdown calls

    # Cached within REFRESH_DAYS: no network requests.
    fetcher.asked.clear()
    cached_items = list(csarchive.rows(fetcher, listings.SINCE, cache=cache, now=now + timedelta(days=2)))
    assert len(cached_items) == 12
    assert fetcher.asked == []

    # Offline past REFRESH_DAYS: stale cache is reused.
    offline = FakeFetcher({})
    stale_items = list(csarchive.rows(offline, listings.SINCE, cache=cache, now=now + timedelta(days=csarchive.REFRESH_DAYS + 1)))
    assert len(stale_items) == 12


def test_rows_falls_back_to_index_md_when_tree_api_fails():
    index_md = "* [Fall 2024](Markdown/Fall2024.md)\n"
    fetcher = FakeFetcher({
        csarchive.INDEX_MD_URL: index_md,
        csarchive.raw_url("docs/Markdown/Fall2024.md"): FALL2024_MD,
    })
    items = list(csarchive.rows(fetcher, listings.SINCE))
    assert len(items) == 6


def test_sample_html_saves_copy_and_never_replaces_newer_syllabus(monkeypatch):
    class Store:
        def __init__(self):
            self.saved = {}
            self.removed = []
            self.offerings = {
                "INFS612": [{"PK": "COURSE#INFS612", "SK": "TERM#2023-3#SEC#001#f0", "termKey": "2023-3", "termLabel": "Fall 2023", "fileId": "f0", "code": "INFS612"}],
                "CS310": [{"PK": "COURSE#CS310", "SK": "TERM#2025-3#SEC#001#f1", "termKey": "2025-3", "termLabel": "Fall 2025", "fileId": "f1", "code": "CS310"}],
            }

        def is_curated(self, url):
            return False

        def file_for(self, url):
            return None

        def course_offerings(self, code):
            return self.offerings.get(code, [])

        def remove_offering(self, offering):
            self.removed.append(offering)

        def content_type(self, data, url):
            from syllabus_scraper.store import detect_content_type
            return detect_content_type(data, url)

        def save_file(self, data, url, content_type):
            self.saved[url] = (data, content_type)
            return "f_new"

        def course_title(self, code):
            return "Data Structures"

        def save_offering(self, *args, **kwargs):
            pass

        def save_text(self, *args):
            pass

        def save_summary(self, *args):
            pass

    monkeypatch.setattr(listings.sources, "fetch_file", lambda fetcher, href, ts=None: (SAMPLE_HTML, href))
    store = Store()
    cs_row = csarchive.parse_term_markdown(FALL2024_MD, Term("Fall", 2024))[2]
    assert cs_row.codes == ["CS310"]
    assert listings.save_one(store, None, listings.Listed(cs_row), link_only=False) == "saved"
    assert cs_row.href in store.saved

    older_infs = csarchive.parse_term_markdown(FALL2017_MD, Term("Fall", 2017))[2]
    assert older_infs.codes == ["INFS612"]
    assert listings.save_one(store, None, listings.Listed(older_infs), link_only=False) == "skipped"
    assert store.removed == []


def test_csarchive_bug_regressions():
    # _file_instructors: "AllbeckJ" is Allbeck, J; trailing "All" is stripped ("OttenAll" -> "Otten"); exact "All" only.
    term = Term("Fall", 2024)
    assert csarchive.parse_archive_filename("docs/pdf_html/Fall2024/CS_112AllbeckJ001.pdf", term).instructors == ["Allbeck, J"]
    assert csarchive.parse_archive_filename("docs/pdf_html/Fall2024/CS_310OttenAll.html", term).instructors == ["Otten"]
    assert csarchive.parse_archive_filename("docs/pdf_html/Fall2024/CS_310AllAll.html", term).instructors == ["All instructors"]
    assert csarchive._file_instructors("all") == ["All"]

    # parse_sections: "001-002" must not drop "001" and become "002".
    assert csarchive.parse_sections("001-002") == "001, 002"

    # parse_codes: ignore bare 3-digit section after code and conjunctions like "and".
    assert csarchive.parse_codes("CS 211 001") == ["CS211"]
    assert csarchive.parse_codes("INFS 501 and 519") == ["INFS501", "INFS519"]
