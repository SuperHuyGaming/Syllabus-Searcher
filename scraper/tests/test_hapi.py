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
    # Filename without a term still gets Spring 2026 from its accordion heading.
    assert by_code["HI795"].term == Term("Spring", 2026)
    assert by_code["HI795"].title == "Health Informatics Pre-Capstone"


def test_parse_bshi_fixture():
    rows = hapi.parse_page(BSHI_HTML, hapi.PAGES[1])
    assert len(rows) == 7
    by_code = {r.codes[0]: r for r in rows}

    assert by_code["HAP201"].term == Term("Fall", 2026)
    assert by_code["HAP445"].section == "DL1"
    assert by_code["HAP445"].instructors == ["Hightower"]

    assert by_code["HI361"].term == Term("Summer", 2026)
    assert by_code["HI361"].section == "B01"
    assert by_code["HI361"].instructors == ["Aljoudi"]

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
