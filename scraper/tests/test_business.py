from datetime import date
from pathlib import Path

import scrape
from syllabus_scraper import business, listings
from syllabus_scraper.parse import Term, current_term

FIXTURES = Path(__file__).parent / "fixtures"
UNDERGRAD_HTML = (FIXTURES / "business_undergrad.html").read_text(encoding="utf-8")
GRAD_HTML = (FIXTURES / "business_grad.html").read_text(encoding="utf-8")
UNDERGRAD_URL, GRAD_URL = business.INDEX_URLS


def test_registration_in_scrape():
    assert scrape.LISTING_SOURCES["business"] is business.rows
    assert "business" in scrape.CACHED_SOURCES
    assert "business" not in scrape.LINK_ONLY_SOURCES
    assert "business" in scrape.FILL_ONLY_SOURCES


def test_undergrad_fixture_parsing():
    today = date(2026, 12, 5)
    rows = business.parse_page(UNDERGRAD_HTML, UNDERGRAD_URL, today=today)
    assert len(rows) == 113
    by_href = {r.href: r for r in rows}

    acct203 = by_href["https://business.gmu.edu/acct-203-survey-accounting-master-syllabus-0"]
    assert acct203.codes == ["ACCT203"]
    assert acct203.section == "All"
    assert acct203.title == "Survey of Accounting"
    assert acct203.instructors == ["Staff"]
    assert acct203.term == Term("Fall", 2026)
    assert acct203.source == "gmu-business"

    acct361_dl = by_href["https://business.gmu.edu/acct-361-dl-accounting-analytics-master-syllabus"]
    assert acct361_dl.codes == ["ACCT361"]
    assert acct361_dl.section == "DL"
    assert acct361_dl.title == "Accounting Analytics"

    fnan441_v1 = by_href["https://business.gmu.edu/fnan-441-master-syllabus-online-v1"]
    assert fnan441_v1.codes == ["FNAN441"]
    assert fnan441_v1.section == "Online V1"
    assert fnan441_v1.title == "Advanced Topics in Firm Valuation"

    mgmt303_h = by_href["https://business.gmu.edu/mgmt-303-master-syllabus"]
    assert mgmt303_h.section == "Hybrid"
    assert mgmt303_h.title == "Principles of Management"

    # Typo in URL slug still gets course code from listing text.
    oscm330 = by_href["https://business.gmu.edu/ocsm-330-master-syllabus"]
    assert oscm330.codes == ["OSCM330"]
    assert oscm330.title == "Service Operations"


def test_grad_fixture_parsing():
    today = date(2026, 12, 5)
    rows = business.parse_page(GRAD_HTML, GRAD_URL, today=today)
    assert len(rows) == 154
    by_code_href = {(r.codes[0], r.href): r for r in rows}

    # MSF 683 has both a mymasonportal link and a business.gmu.edu link; prefers business.gmu.edu.
    msf683_rows = [r for r in rows if r.codes == ["MSF683"]]
    assert len(msf683_rows) == 1
    assert msf683_rows[0].href == "https://business.gmu.edu/msf-683-master-syllabus"
    assert msf683_rows[0].section == "Online"
    assert msf683_rows[0].title == "Ethical and Professional Standards in Finance"

    # Protocol-relative or direct mymasonportal PDFs are kept with https.
    assert ("REAL703", "https://mymasonportal.gmu.edu/bbcswebdav/xid-355941001_1") in by_code_href
    assert ("REAL710", "https://mymasonportal.gmu.edu/bbcswebdav/xid-242219403_1") in by_code_href

    # Unlinked catalog placeholders on the graduate page are skipped.
    assert all(r.codes[0] != "MBA653" for r in rows)
    assert all(r.codes[0] != "CEIE573" for r in rows)

    # MBA 623 lacks a colon in the listing text.
    mba623 = by_code_href[("MBA623", "https://business.gmu.edu/mba-623-master-syllabus")]
    assert mba623.title == "Marketing Management"


def test_page_term_stated_updated_header_and_fallback():
    stated = "<html><body><article><h1>Master Syllabi - Spring 2025</h1></article></body></html>"
    assert business.page_term(stated, today=date(2026, 12, 5)) == Term("Spring", 2025)

    meta = '<html><head><meta property="article:modified_time" content="2024-10-15T09:00:00Z"></head><body></body></html>'
    assert business.page_term(meta, today=date(2026, 12, 5)) == Term("Fall", 2024)

    updated_text = "<html><body><article><p>Last updated: 2/28/25</p></article></body></html>"
    assert business.page_term(updated_text, today=date(2026, 12, 5)) == Term("Spring", 2025)

    time_tag = '<html><body><article><time datetime="2025-07-10">July 10, 2025</time></article></body></html>'
    assert business.page_term(time_tag, today=date(2026, 12, 5)) == Term("Summer", 2025)

    plain = "<html><body><article><p>Master syllabi</p></article></body></html>"
    assert business.page_term(plain, headers={"Last-Modified": "Wed, 15 Jan 2025 12:00:00 GMT"}) == Term("Spring", 2025)
    assert business.page_term(plain, today=date(2026, 12, 5)) == current_term(date(2026, 12, 5))


def test_cross_listing_instructors_and_table_layout():
    assert business.parse_entry("ACCT 461/561: Assurance Services Master Syllabus (Jane Doe)") == (
        ["ACCT461", "ACCT561"], "All", "Assurance Services", ["Doe, Jane"],
    )
    assert business.parse_entry("MSF 732 / FNAN 732: Fixed Income Securities (Smith, John)") == (
        ["MSF732", "FNAN732"], "All", "Fixed Income Securities", ["Smith, John"],
    )
    assert business.parse_instructors("Jane Doe / John Smith") == ["Doe, Jane", "Smith, John"]
    assert business.parse_instructors("TBD") == ["Staff"]

    table_html = """<html><body><article>
      <h2>Fall 2025 Master Syllabi</h2>
      <table>
        <tr><td>ACCT 203</td><td>001</td><td>Survey of Accounting</td><td>Jane Doe</td>
            <td><a href="/acct-203">Syllabus</a></td></tr>
        <tr><td>BUS 100</td><td>Business and Society</td><td>Staff</td>
            <td><a href="https://example.edu/external.pdf">Skip external</a></td></tr>
      </table>
    </article></body></html>"""
    rows = business.parse_page(table_html, UNDERGRAD_URL)
    assert len(rows) == 1
    assert rows[0].codes == ["ACCT203"]
    assert rows[0].section == "001"
    assert rows[0].instructors == ["Doe, Jane"]
    assert rows[0].term == Term("Fall", 2025)
    assert rows[0].href == "https://business.gmu.edu/acct-203"


class FakeFetcher:
    def __init__(self, pages):
        self.pages = pages

    def get(self, url):
        page = self.pages.get(url)
        if page is None:
            return None
        html, headers = page if isinstance(page, tuple) else (page, {})
        return type("Res", (), {"content": html.encode("utf-8"), "headers": headers})()


class FakeCache:
    def __init__(self, codes):
        self.codes = set(codes)
        self.asked = []

    def course_title(self, code):
        self.asked.append(code)
        return code if code in self.codes else None


def test_rows_validates_catalog_and_integrates_with_choose():
    fetcher = FakeFetcher({UNDERGRAD_URL: UNDERGRAD_HTML, GRAD_URL: GRAD_HTML})
    all_items = list(business.rows(fetcher, listings.SINCE, today=date(2026, 12, 5)))
    assert len(all_items) == 267
    chosen = listings.choose(all_items)
    assert len(chosen) == 210
    assert len({i.row.codes[0] for i in chosen}) == 209  # unique course codes across both index pages

    # With catalog cache, unlisted codes (like MSBA/OSCM if absent from catalog) are dropped.
    cache = FakeCache({"ACCT203", "MBA603", "REAL703"})
    filtered = list(business.rows(fetcher, listings.SINCE, cache=cache, today=date(2026, 12, 5)))
    assert [i.row.codes[0] for i in filtered] == ["ACCT203", "MBA603", "REAL703"]
    # Repeated codes on the index page only query the cache once.
    assert cache.asked.count("ACCT661") == 1


def test_rows_handles_missing_index_page():
    fetcher = FakeFetcher({UNDERGRAD_URL: UNDERGRAD_HTML})
    items = list(business.rows(fetcher, listings.SINCE, today=date(2026, 12, 5)))
    assert len(items) == 113


def test_business_scrape_uses_fill_only_and_never_removes_existing_offerings(monkeypatch):
    from tests.test_listings import FakeStore as ListingsFakeStore
    from tests.test_status import FakeStore as MainFakeStore

    # 1. scrape.main passes fill_only=True for business and fill_only=False for other sources.
    seen = []
    main_store = MainFakeStore()
    monkeypatch.setattr(scrape, "Store", lambda: main_store)
    monkeypatch.setattr(scrape, "load_dotenv", lambda: None)
    monkeypatch.setitem(scrape.LISTING_SOURCES, "math", lambda fetcher, since, **kw: iter([]))
    monkeypatch.setitem(scrape.LISTING_SOURCES, "business", lambda fetcher, since, **kw: iter([]))

    def spy_save_all(store, fetcher, items, limit=0, link_only=False, room_left=None, fill_only=False):
        seen.append(fill_only)
        return {"saved": 0, "exists": 0, "skipped": 0}

    monkeypatch.setattr(scrape.listings, "save_all", spy_save_all)
    assert scrape.main(["--no-catalog", "--sources", "math,business"]) == 0
    assert seen == [False, True]

    # 2. End-to-end with business.rows and listings.save_all(..., fill_only=True):
    #    - ACCT203 already has an older real syllabus -> skipped
    #    - MGMT303 has no syllabus -> saved
    #    - remove_older is never called for business
    html = """<html><body><article><ul>
      <li>ACCT 203: Survey of Accounting Master Syllabus (<a href="/acct-203">PDF</a>)</li>
      <li>MGMT 303: Principles of Management Master Syllabus (<a href="/mgmt-303">PDF</a>)</li>
    </ul></article></body></html>"""
    fetcher = FakeFetcher({UNDERGRAD_URL: html})
    items = list(business.rows(fetcher, listings.SINCE, today=date(2026, 12, 5)))

    monkeypatch.undo()
    remove_calls = []
    monkeypatch.setattr(listings, "remove_older", lambda *a: remove_calls.append(a))
    monkeypatch.setattr(
        listings.sources,
        "fetch_file",
        lambda f, href, ts=None: (b"<html><body>MGMT 303 ACCT 203 Grading: 100%</body></html>", href),
    )
    monkeypatch.setattr(listings, "extract_text", lambda data, ct: "MGMT 303 ACCT 203 Grading: 100%")

    older_real = {
        "PK": "COURSE#ACCT203", "SK": "TERM#2022-3#SEC#001#old",
        "termKey": "2022-3", "termLabel": "Fall 2022", "source": "gmu-discover",
        "sourceUrl": "https://mason.gmu.edu/~prof/acct203.pdf", "code": "ACCT203", "fileId": "old",
    }
    store = ListingsFakeStore({"ACCT203": [older_real]})
    counts = listings.save_all(store, fetcher, items, fill_only="business" in scrape.FILL_ONLY_SOURCES)
    assert counts == {"saved": 1, "exists": 0, "skipped": 1}
    assert [code for _, code, *_ in store.saved] == ["MGMT303"]
    assert store.removed == []
    assert remove_calls == []
