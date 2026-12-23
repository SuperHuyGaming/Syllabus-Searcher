import pytest
import scrape
from syllabus_scraper import law, lawold
from syllabus_scraper.listings import Listed
from syllabus_scraper.parse import Term

HEAD = ("<table id='course-schedule'><tr><th>Sched.</th><th>Course Name</th><th>Num.&nbsp;(Sec.)<br />CRN</th>"
        "<th>Instructor(s)</th><th>Room</th><th>Additional Information</th></tr>")


def row(title, num, who, info):
    return f"<tr><td>Day</td><td>{title} (2cr)</td><td>LAW {num} (001)<br />77417</td><td>{who}</td><td>221</td><td>{info}</td></tr>"


FALL_2014 = HEAD + "".join([
    row("SURVEILLANCE LAW SEMINAR", 641, "<a href='/faculty/directory/adjunct/phillips_joel'>PHILLIPS</a>",
        "<a href='/assets/files/academics/schedule/2014/fall/Case.pdf'>First reading</a>"
        "<a href='/assets/files/academics/schedule/2014/fall/Phillips_641-S.pdf'>Syllabus</a>"),
    row("Constitutional Law: The Founding", 131, "Malcolm", "<a href='/assets/files/academics/schedule/2014/fall/Malcolm-S.pdf'>Syllabus</a>"),
    row("Mental Illness Law", 357, "Stettin", "<a href='/assets/files/academics/schedule/2014/fall/Notes.pdf'>Hardin Reading</a>"),
    row("Water Resources Law", 225, "MEHAN", "<a href='/assets/files/academics/schedule/2014/fall/Mehan-S.pdf'>Syllabus</a>"),
]) + "</table>"


class Res:
    def __init__(self, body):
        self.content = body.encode()
        self.text = body


class Fetcher:
    def __init__(self, pages):
        self.pages, self.calls = pages, []

    def get(self, url, retries=3):
        self.calls.append(url)
        return next((Res(body) for part, body in self.pages.items() if url.endswith(part)), None)


class Cache:
    TITLES = {"LAW641": "Surveillance Law Seminar", "LAW131": "Intelligence Law", "LAW357": "Mental Illness Law",
              "LAW225": "Water Resource Law"}

    def __init__(self, missing=("LAW 641", "LAW 131", "LAW 357")):
        self.missing, self.pages = missing, {}

    def missing_courses(self):
        return set(self.missing)

    def course_title(self, code):
        return self.TITLES.get(code)

    def listing_page(self, key):
        return self.pages.get(key)

    def save_listing_page(self, key, doc):
        self.pages[key] = doc


@pytest.fixture
def two_pages(monkeypatch):
    monkeypatch.setattr(lawold, "PAGES", (("2014", "fall"), ("2013", "summer")))


def test_registered_as_a_source_that_only_fills_gaps():
    assert scrape.LISTING_SOURCES["lawold"] is lawold.rows
    assert "lawold" in scrape.CACHED_SOURCES and "lawold" in scrape.FILL_ONLY_SOURCES


def test_only_missing_courses_whose_title_is_still_the_same(two_pages):
    found = list(lawold.rows(Fetcher({"/2014/fall": FALL_2014}), None, cache=Cache()))
    # LAW 131 was another course then, LAW 357 has no syllabus link, LAW 225 isn't missing.
    assert [item.row.codes for item in found] == [["LAW641"]]
    assert isinstance(found[0], Listed)
    only = found[0].row
    assert only.term == Term("Fall", 2014) and only.section == "001"
    assert only.instructors == ["Phillips, Joel"]
    assert only.href == ("https://web.archive.org/web/20141015000000id_/"
                         "https://www.law.gmu.edu/assets/files/academics/schedule/2014/fall/Phillips_641-S.pdf")


def test_a_course_the_web_search_leaves_out(two_pages):
    html = FALL_2014.replace("LAW 225", "LAW 087").replace("Water Resources Law", "State Constitutional Law")
    cache = Cache(missing=("LAW 087",))
    cache.TITLES = {"LAW087": "State Constitutional Law"}
    assert [item.row.codes for item in lawold.rows(Fetcher({"/2014/fall": html}), None, cache=cache)] == [["LAW087"]]


def test_a_page_is_read_once_and_an_unanswered_one_again(two_pages):
    cache, fetcher = Cache(), Fetcher({"/2014/fall": FALL_2014})
    list(lawold.rows(fetcher, None, cache=cache))
    again = list(lawold.rows(fetcher, None, cache=cache))
    assert [item.row.codes for item in again] == [["LAW641"]]
    assert again[0].row.term == Term("Fall", 2014)
    assert sum("/2014/fall" in url for url in fetcher.calls) == 1
    assert sum("/2013/summer" in url for url in fetcher.calls) == 2


def test_the_archives_offline_page_is_not_an_empty_table(two_pages):
    cache = Cache()
    assert list(lawold.rows(Fetcher({"/2014/fall": "<h1>Temporarily Offline</h1>"}), None, cache=cache)) == []
    assert cache.pages == {}


def test_nothing_is_asked_when_no_law_course_is_missing(two_pages):
    fetcher = Fetcher({"/2014/fall": FALL_2014})
    assert list(lawold.rows(fetcher, None, cache=Cache(missing=("ECE 450",)))) == []
    assert fetcher.calls == []


def test_stops_asking_an_archive_that_is_down(monkeypatch):
    monkeypatch.setattr(lawold, "PAGES", tuple((str(year), "fall") for year in range(2008, 2018)))
    fetcher = Fetcher({})
    assert list(lawold.rows(fetcher, None, cache=Cache())) == []
    assert len(fetcher.calls) == lawold.FAILURES_IN_A_ROW


@pytest.mark.parametrize("old, today, same", [
    ("PATENT LITIGATION AT THE ITC", "Patent Litigation at Int'l Trade Commission", True),
    ("ACCOUNTING FOR LAWYERS", "Accounting and Financial Concepts for Lawyers", True),
    ("Expert and Scientific Evidence", "Scientific & Expert Evidence", True),
    ("INTRO TO U.S. LAW", "Intro to US Law", True),
    ("CORPORATE TAX (ONLINE)", "Corporate Tax", True),
    ("Patent Law", "Patent Remedies", False),
    ("Proof", "Advanced Public Interest Litigation", False),
    ("Federalism Litigation Practice", "Advanced Federal Courts", False),
    ("Contracts", "Government & Commercial Contracts", False),
    ("Contracts", "", False),
])
def test_same_course(old, today, same):
    assert lawold.same_course(old, today) is same


def test_names_joined_by_a_slash_are_two_people(two_pages):
    html = FALL_2014.replace("MEHAN", "COVERT/EISENBERG")
    found = list(lawold.rows(Fetcher({"/2014/fall": html}), None, cache=Cache(missing=("LAW 225",))))
    assert found[0].row.instructors == ["Covert", "Eisenberg"]


def test_every_page_names_its_term():
    assert len(set(lawold.PAGES)) == len(lawold.PAGES) > 40
    for year, slug in lawold.PAGES:
        assert law.term_from_url(f"{law.INDEX}{year}/{slug}").year == int(year)
        assert any(season in slug for season in lawold.MIDDLE)


def test_todays_pages_still_read_the_syllabus_column():
    html = FALL_2014.replace("Additional Information", "Syllabus").replace(">Syllabus</a>", ">PDF</a>")
    rows = law.parse_term_page(html, Term("Fall", 2014), law.INDEX)
    assert "LAW641" in [r.codes[0] for r in rows]
