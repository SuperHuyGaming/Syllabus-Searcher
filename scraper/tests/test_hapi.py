from datetime import datetime, timedelta, timezone
from pathlib import Path

import scrape
from syllabus_scraper import hapi, listings
from syllabus_scraper.parse import Term

FIXTURES = Path(__file__).parent / "fixtures"
MSHI_HTML = (FIXTURES / "hapi_mshi.html").read_text(encoding="utf-8")
BSHI_HTML = (FIXTURES / "hapi_bshi.html").read_text(encoding="utf-8")


class FakeFetcher:
    def __init__(self, pages):
        self.pages = pages
        self.asked = []

    def get(self, url):
        self.asked.append(url)
        html = self.pages.get(url)
        if html is None:
            return None
        return type("Res", (), {"content": html.encode("utf-8")})()


class Cache(dict):
    def listing_page(self, url):
        return self.get(url)

    def save_listing_page(self, url, doc):
        self[url] = doc


def test_registration_in_scrape():
    assert scrape.LISTING_SOURCES["hapi"] is hapi.rows
    assert "hapi" in scrape.CACHED_SOURCES
    assert "hapi" not in scrape.LINK_ONLY_SOURCES


def test_parse_mshi_fixture():
    rows = hapi.parse_page(MSHI_HTML, hapi.PAGES[0])
    # 6 Fall 2026 emma links + 3 Spring 2026 webdocs links; mymasonportal link is ignored.
    assert len(rows) == 9
    by_code = {r.codes[0]: r for r in rows}

    assert by_code["HAP602"].term == Term("Fall", 2026)
    assert by_code["HAP602"].title == "Statistics Health Services Mgt"
    assert by_code["HAP602"].instructors == ["Ko"]
    assert by_code["HAP602"].section == "N/A"
    assert by_code["HAP602"].source == "gmu-hapi"

    assert by_code["HAP635"].section == "001"
    assert by_code["HAP635"].instructors == ["Cohen"]
    assert by_code["HAP702"].instructors == ["Staff"]
    assert by_code["HAP704"].instructors == ["Staff"]
    assert by_code["HI719"].section == "DL1"
    assert by_code["HI719"].instructors == ["Jones"]

    assert by_code["HI618"].term == Term("Spring", 2026)
    assert by_code["HI618"].instructors == ["Durban, Naren"]
    assert by_code["HI670"].instructors == ["Li, Yikuan"]
    # Filename without a term still gets Spring 2026 from its accordion heading; HAP_795 wins over HI 795.
    assert by_code["HAP795"].term == Term("Spring", 2026)
    assert by_code["HAP795"].title == "Health Informatics Pre-Capstone"


def test_parse_bshi_fixture():
    rows = hapi.parse_page(BSHI_HTML, hapi.PAGES[1])
    assert len(rows) == 7
    by_code = {r.codes[0]: r for r in rows}

    assert by_code["HAP201"].term == Term("Fall", 2026)
    assert by_code["HAP445"].section == "DL1"
    assert by_code["HAP445"].instructors == ["Hightower"]

    assert by_code["HAP361"].term == Term("Summer", 2026)
    assert by_code["HAP361"].section == "B01"
    assert by_code["HAP361"].instructors == ["Aljoudi"]

    # Protocol-relative //webdocs.gmu.edu links normalize to https:// and strip trailing (DL2)/(DL).
    assert by_code["HAP301"].href == "https://webdocs.gmu.edu/wp-content/uploads/HAP-301_DL2_DL4_Spring_2026_Cantiello.pdf"
    assert by_code["HAP301"].section == "DL2"
    assert by_code["HAP301"].title == "Health Care Delivery in the US"
    assert by_code["HI360"].section == "DL"
    assert by_code["HI360"].title == "Introduction to Health Information Systems"

    # Trailing "-Final" noise word is dropped from instructor name.
    assert by_code["HAP461"].instructors == ["Pashai"]
    # Generic link text ("Syllabus") falls back to course code in filename.
    assert by_code["HAP416"].term == Term("Spring", 2026)


def test_rows_caching_and_offline_fallback():
    fetcher = FakeFetcher({hapi.PAGES[0]: MSHI_HTML, hapi.PAGES[1]: BSHI_HTML})
    cache = Cache()
    now = datetime(2026, 12, 8, tzinfo=timezone.utc)

    first = list(hapi.rows(fetcher, listings.SINCE, cache=cache, now=now))
    assert len(first) == 16
    assert fetcher.asked == list(hapi.PAGES)

    # Within REFRESH_DAYS, cached rows are reused without network fetches.
    fetcher.asked.clear()
    second = list(hapi.rows(fetcher, listings.SINCE, cache=cache, now=now + timedelta(days=2)))
    assert len(second) == 16
    assert fetcher.asked == []

    # Past REFRESH_DAYS, live pages are re-fetched; if offline, stale cache is used.
    offline = FakeFetcher({})
    third = list(hapi.rows(offline, listings.SINCE, cache=cache, now=now + timedelta(days=hapi.REFRESH_DAYS + 1)))
    assert len(third) == 16
    assert offline.asked == list(hapi.PAGES)


def test_short_parent_with_multiple_links_and_subject_mismatch():
    html = """
    <main>
      <section class="accordion">
        <header class="accordion__label"><p>Fall 2026</p></header>
        <div class="accordion__content">
          <p>
            <a href="https://webdocs.gmu.edu/wp-content/uploads/HAP_301_Fall_2026.pdf">HAP 301</a>
            <a href="https://webdocs.gmu.edu/wp-content/uploads/HAP_302_Fall_2026.pdf">Syllabus</a>
            <a href="https://webdocs.gmu.edu/wp-content/uploads/HAP_361_Fall_2026.pdf">HI 361 — Databases</a>
          </p>
        </div>
      </section>
    </main>
    """
    rows = hapi.parse_page(html, hapi.PAGES[0])
    assert [r.codes for r in rows] == [["HAP301"], ["HAP302"], ["HAP361"]]
    assert rows[2].title == "Databases"


def test_filename_term_wins_and_accordion_term_resets():
    html = """
    <main>
      <section class="accordion">
        <header class="accordion__label"><p>Fall 2026</p></header>
        <div class="accordion__content">
          <p><a href="https://webdocs.gmu.edu/wp-content/uploads/HAP_302_Spring_2019.pdf">HAP 302</a></p>
        </div>
      </section>
      <p><a href="https://webdocs.gmu.edu/wp-content/uploads/HAP_303.pdf">HAP 303</a></p>
      <p><a href="https://webdocs.gmu.edu/wp-content/uploads/HAP_304_Fall2026.pdf">HAP 304</a></p>
    </main>
    """
    rows = hapi.parse_page(html, hapi.PAGES[0])
    by_code = {r.codes[0]: r for r in rows}
    assert by_code["HAP302"].term == Term("Spring", 2019)
    assert "HAP303" not in by_code  # did not inherit Fall 2026 after leaving accordion
    assert by_code["HAP304"].term == Term("Fall", 2026)


def test_instructor_resolution_and_staff_trailing_surname():
    html = """
    <main>
      <section class="accordion">
        <header class="accordion__label"><p>Spring 2026</p></header>
        <div class="accordion__content">
          <p>
            <a href="https://webdocs.gmu.edu/wp-content/uploads/HAP_601_Spring_2026_Hamid_Abdul.pdf">HAP 601</a>
            <a href="https://webdocs.gmu.edu/wp-content/uploads/HAP_602_Spring_2026_Abdul.pdf">HAP 602</a>
            <a href="https://webdocs.gmu.edu/wp-content/uploads/HAP_603_Spring_2026_Janusz_Wotusiak.pdf">HAP 603</a>
            <a href="https://webdocs.gmu.edu/wp-content/uploads/HAP_604_Spring_2026_Janusz.pdf">HAP 604</a>
            <a href="https://webdocs.gmu.edu/wp-content/uploads/HI-462-Spring-2026-Syllabi_Zane.pdf">HI 462</a>
            <a href="https://webdocs.gmu.edu/wp-content/uploads/HI_677_Spring_2026_John_Zane.pdf">HI 677</a>
          </p>
        </div>
      </section>
    </main>
    """
    rows = hapi.parse_page(html, hapi.PAGES[0])
    by_code = {r.codes[0]: r for r in rows}
    assert by_code["HAP602"].instructors == ["Abdul, Hamid"]
    assert by_code["HAP604"].instructors == ["Wotusiak, Janusz"]
    assert by_code["HI462"].instructors == ["Zane, John"]


def test_empty_parse_does_not_overwrite_cache():
    cache = Cache()
    now = datetime(2026, 12, 8, tzinfo=timezone.utc)
    fetcher = FakeFetcher({hapi.PAGES[0]: MSHI_HTML, hapi.PAGES[1]: BSHI_HTML})
    assert len(list(hapi.rows(fetcher, listings.SINCE, cache=cache, now=now))) == 16

    empty_fetcher = FakeFetcher({hapi.PAGES[0]: "<html><body>empty</body></html>", hapi.PAGES[1]: "<html><body>empty</body></html>"})
    later = now + timedelta(days=hapi.REFRESH_DAYS + 1)
    kept = list(hapi.rows(empty_fetcher, listings.SINCE, cache=cache, now=later))
    assert len(kept) == 16
    assert len(cache[hapi.PAGES[0]]["rows"]) == 9
    assert len(cache[hapi.PAGES[1]]["rows"]) == 7
