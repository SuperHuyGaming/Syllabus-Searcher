import scrape
from syllabus_scraper import scharold
from syllabus_scraper.parse import Term

BASE = "https://mymasonportal.gmu.edu/bbcswebdav/orgs/AU_Schar_Web/course-syllabi/spring-2023/GOVT/"
PAGE = f"""<nav><a href="/news-media">News</a></nav><div>
<p><a href="{BASE}Bolling-GOVT-304-001-SP-23.pdf" target="_blank">GOVT-304-001: American State and Local Government</a><br />
Instructor: William Bolling</p>
<p><a href="{BASE}Rehr-GOVT-318-DL1-SP-23.pdf">GOVT-318-DL1: Interest Groups, Lobbying and the Political Process</a><br /><a href="{BASE}x.pdf"></a>
Instructor: David Rehr</p>
<p><a href="{BASE}Deitz-GOVT-442-001-SP-23.pdf">GOVT-422-001: Constitutional Interpretation</a><br />Instructor: Robert Deitz</p>
<p><a href="{BASE}Smith-GOVT-133-001-SP-23.pdf">GOVT 133: Politics of Old Things</a><br />Instructor: Ann Smith and Bo Lee</p>
<p><a href="{BASE}Lee-GOVT-319-001-SP-23.pdf">GOVT-319-001: Virginia Elections</a><br />
Instructor: Bo Lee</p>
</div><!-- sidebar --><footer>Contact, Apply</footer>"""


# As the archive's index has them: another case, other escapes.
INDEX = [["original"], [f"{BASE}Bolling-GOVT-304-001-SP-23.pdf"], [f"{BASE}Lee%2DGOVT-319-001-SP-23.PDF"],
         [f"{BASE}Smith-GOVT-133-001-SP-23.pdf"]]


class Res:
    def __init__(self, text):
        self.text = text

    def json(self):
        return INDEX


class Fetcher:
    def __init__(self, text):
        self.text, self.calls = text, []

    def get(self, url, retries=3):
        self.calls.append(url)
        return Res(self.text) if self.text or "/cdx/" in url else None


class Cache:
    TITLES = {"GOVT304": "American State and Local Government", "GOVT318": "Interest Groups, Lobbying, and Political Process",
              "GOVT133": "Introduction to Comparative Politics",
              "GOVT319": "Issues in Government and Politics"}

    def __init__(self):
        self.pages = {}

    def course_title(self, code):
        return self.TITLES.get(code)

    def is_special_topics(self, code):
        return code == "GOVT319"

    def listing_page(self, key):
        return self.pages.get(key)

    def save_listing_page(self, key, doc):
        self.pages[key] = doc


def test_registered_and_replaces_older_syllabi():
    assert scrape.LISTING_SOURCES["scharold"] is scharold.rows
    assert "scharold" in scrape.CACHED_SOURCES and "scharold" not in scrape.FILL_ONLY_SOURCES


def test_every_page_has_a_term_and_an_address():
    assert len(scharold.PAGES) == len(set(scharold.PAGES)) > 100
    for timestamp, slug in scharold.PAGES:
        assert len(timestamp) == 14 and 2019 <= scharold.page_term(slug).year <= 2024
    assert scharold.page_url("govt-fall-2019").startswith("https://schar.gmu.edu/programs/")
    assert scharold.page_url("govt-fall-2020").startswith("https://schar.gmu.edu/current-students/")


def test_a_page_gives_class_instructor_and_archived_file():
    found = scharold.parse_page(PAGE, "20230207220222", Term("Spring", 2023))
    # GOVT 422 links to a file named GOVT 442: one of them is wrong.
    assert [(r.codes, r.section, r.instructors) for r in found] == [
        (["GOVT304"], "001", ["Bolling, William"]), (["GOVT318"], "DL1", ["Rehr, David"]),
        (["GOVT133"], "All", ["Smith, Ann", "Lee, Bo"]), (["GOVT319"], "001", ["Lee, Bo"])]
    assert found[0].href == f"https://web.archive.org/web/20230207220222id_/{BASE}Bolling-GOVT-304-001-SP-23.pdf"
    assert found[0].title == "American State and Local Government" and found[0].term == Term("Spring", 2023)


def test_pages_are_read_once_and_reused_numbers_are_left_out(monkeypatch):
    monkeypatch.setattr(scharold, "PAGES", (("20230207220222", "govt-spring-2023"),))
    cache, fetcher = Cache(), Fetcher(PAGE)
    for _ in range(2):
        items = list(scharold.rows(fetcher, None, cache=cache))
        # GOVT 133 had another title; each class of a topics course has its own. GOVT 318's file isn't archived.
        assert [(i.row.codes[0], i.row.title) for i in items] == [("GOVT304", ""), ("GOVT319", "Virginia Elections")]
        assert items[0].row.href == f"https://web.archive.org/web/20230207220222id_/{BASE}Bolling-GOVT-304-001-SP-23.pdf"
        assert all(i.row.source == "gmu-schar" for i in items)
    assert len(fetcher.calls) == 2 and "/cdx/" in fetcher.calls[0]
    assert fetcher.calls[1:] == ["https://web.archive.org/web/20230207220222id_/https://schar.gmu.edu/current-students/"
                             "academic-advising-student-services/course-syllabi/govt-spring-2023"]
    assert items[0].accepts("GOVT 304 Syllabus " + "x " * 200) and items[0].accepts("")  # a scan
    assert not items[0].accepts("GOVT 500 Syllabus " + "x " * 200)


def test_stops_asking_when_the_archive_is_down(monkeypatch):
    monkeypatch.setattr(scharold, "PAGES", tuple(("20230207220222", f"govt-spring-20{y}") for y in range(19, 25)))
    cache, fetcher = Cache(), Fetcher("")
    assert list(scharold.rows(fetcher, None, cache=cache)) == [] and list(cache.pages) == [scharold.INDEX_ID]
    assert len(fetcher.calls) == 1 + scharold.FAILURES_IN_A_ROW


def test_without_the_index_everything_waits(monkeypatch):
    monkeypatch.setattr(scharold, "cdx_query", lambda *a, **k: None)
    cache, fetcher = Cache(), Fetcher(PAGE)
    assert list(scharold.rows(fetcher, None, cache=cache)) == [] and not cache.pages and not fetcher.calls
