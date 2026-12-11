from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

from collections import defaultdict

from syllabus_scraper import discover, extra, schedule, search
from tests.test_discover import SYLLABUS_HTML, FakeCache, FakeFetcher, Res
from tests.test_search import FakeMongoCollection

NOW = datetime(2026, 12, 11, tzinfo=timezone.utc)

TERMS_HTML = """<select name="p_term"><OPTION VALUE="">None
<OPTION VALUE="202710">Spring 2027<OPTION VALUE="202670">Fall 2026 (View only)
<OPTION VALUE="202640">Summer 2026 (View only)</select>"""

SECTIONS_HTML = """
<th CLASS="ddtitle" scope="colgroup" ><a href="/x">Intro to ME - 70001 - ME 151 - 001</a></th>
<tr><td CLASS="dddefault">Samuel   Acuna (<ABBR title= "Primary">P</ABBR>)<a href="mailto:SAcuna2@gmu.edu" ></a></td></tr>
<th CLASS="ddtitle" scope="colgroup" ><a href="/x">Intro to ME - 70002 - ME 151 - 002</a></th>
<tr><td CLASS="dddefault">Zelalem Eshete (<ABBR title= "Primary">P</ABBR>)<a href="mailto:zeshete@gmu.edu" ></a></td></tr>
<th CLASS="ddtitle" scope="colgroup" ><a href="/x">Statics - 70003 - ME 211L - 001</a></th>
<tr><td CLASS="dddefault">TBA</td></tr>
"""


class PostFetcher(FakeFetcher):
    def __init__(self, pages, posts):
        super().__init__(pages)
        self.posts = []
        outer = self

        class Session:
            def post(self, url, data, timeout, headers):
                outer.posts.append(data)
                term = data.split("term_in=")[1][:6]
                return SimpleNamespace(status_code=200, text=posts.get(term, ""))

        self.session = Session()


def test_schedule_parses_terms_and_primary_instructors():
    assert schedule.parse_terms(TERMS_HTML) == ["202710", "202670", "202640"]
    assert schedule.parse_sections(SECTIONS_HTML) == {
        "ME 151": [["Samuel Acuna", "sacuna2"], ["Zelalem Eshete", "zeshete"]],
        "ME 211": [],
    }


def test_schedule_reads_each_subject_once_and_rereads_only_live_terms():
    cache = FakeCache()
    fetcher = PostFetcher({schedule.TERMS_URL: TERMS_HTML.encode()}, {"202640": SECTIONS_HTML})
    assert schedule.read(fetcher, cache, {"ME"}, now=NOW) == 3
    assert schedule.instructors(cache, "ME 151") == [["Samuel Acuna", "sacuna2"], ["Zelalem Eshete", "zeshete"]]
    assert schedule.read(fetcher, cache, {"ME"}, now=NOW + timedelta(days=1)) == 0
    # After REFRESH_DAYS only the two newest (live) terms are asked again.
    assert schedule.read(fetcher, cache, {"ME"}, now=NOW + timedelta(days=40)) == 2
    assert schedule.read(fetcher, cache, {"ME", "CS"}, now=NOW + timedelta(days=41), requests_per_run=1) == 1


def test_psych_archive_picks_newest_files_of_missing_courses():
    pages = {
        "https://psychsyllabi.gmu.edu/Fall%202010.html": b'<a href="Fall10/211001.doc">1</a><a href="Fall10/100001.doc">2</a>',
        "https://psychsyllabi.gmu.edu/syllfa04.html": b'<a href="syllfall04/211003.doc">3</a>',
        "https://psychsyllabi.gmu.edu/SyllFall95/x.html": b'<a href="a/211009.doc">old</a>',
        extra.PSYCH_INDEX: (b'<a href="Fall 2010.html">F10</a><a href="syllfa04.html">F04</a>'
                            b'<a href="/SyllFall95/x.html">F95</a><a href="http://chss.gmu.edu/">x</a>'),
    }
    fetcher = FakeFetcher(pages)
    fetcher.get = lambda url, retries=3: Res(pages[url.replace(" ", "%20")], url) if url.replace(" ", "%20") in pages else None
    cache = FakeCache()
    urls = extra.psych_archive(fetcher, cache, {"PSYC 211", "CS 101"}, now=NOW)
    assert urls == ["https://psychsyllabi.gmu.edu/Fall10/211001.doc", "https://psychsyllabi.gmu.edu/syllfall04/211003.doc"]
    assert extra.psych_archive(None, cache, {"PSYC 211"}, now=NOW) == urls  # cached: no fetcher needed
    assert extra.psych_archive(None, cache, {"CS 101"}, now=NOW) == []


def test_templates_skip_files_named_with_titles_or_people():
    known = [
        ("ECE331", "https://people-ece.vse.gmu.edu/~jkaps/courses/ece331/syllabus.pdf"),
        ("CS 367", "https://people.cs.gmu.edu/~kandrea/courses/F24/CS367_Syllabus_F24.html"),
        ("HAP417", "https://webdocs.gmu.edu/wp-content/uploads/HAP-417-Spring-2026-Syllabus-Geschke.pdf"),
        ("bad", "https://x.gmu.edu/a.pdf"),
    ]
    assert extra.templates(known) == [
        ("https://people-ece.vse.gmu.edu/~jkaps/courses/ece{n}/syllabus.pdf", "ECE", "331"),
        ("https://people.cs.gmu.edu/~kandrea/courses/F24/CS{n}_Syllabus_F24.html", "CS", "367"),
    ]
    assert extra._order("431", {"531", "432", "499", "331", "101"}) == ["531", "331", "432", "499"]


def test_sibling_guesses_try_each_url_once_and_keep_answers_for_classify():
    hit = "https://people-ece.vse.gmu.edu/~jkaps/courses/ece431/syllabus.pdf"
    fetcher = FakeFetcher({hit: SYLLABUS_HTML})
    cache = FakeCache()
    known = [("ECE331", "https://people-ece.vse.gmu.edu/~jkaps/courses/ece331/syllabus.pdf")]
    missing = {"ECE 431", "ECE 332", "CS 101"}
    assert extra.sibling_guesses(fetcher, cache, missing, known, now=NOW) == [hit]
    assert len(fetcher.calls) == 2
    assert hit in fetcher.memo
    again = FakeFetcher({})
    assert extra.sibling_guesses(again, cache, missing, known, now=NOW + timedelta(days=1)) == [hit]
    assert again.calls == []


def test_teachers_of_missing_courses_and_search_leads_are_read_first():
    class Cache(FakeCache):
        def search_leads(self):
            return ["https://cos.gmu.edu/course-page/"]

    cache = Cache()
    cache.save_faculty_page("schedule:ME", {"terms": {"202670": {"courses": {"ME 151": [["S A", "sacuna2"]]}}}})
    fetcher = FakeFetcher({})
    discover.faculty_candidates(fetcher, cache=cache, people_pages=[], pages_per_run=2, now=NOW,
                                missing={"ME 151"})
    live = [u for u in fetcher.calls if "web.archive.org" not in u]
    assert sorted(live) == ["https://cos.gmu.edu/course-page/", "https://mason.gmu.edu/~sacuna2/"]


def test_gone_people_pages_are_read_from_the_archive():
    page = "https://mason.gmu.edu/~old/"
    archived = discover.wayback_url(discover.ARCHIVE_NEAR, page)

    class ArchiveFetcher(FakeFetcher):
        def get(self, url, retries=3):
            self.calls.append(url)
            return Res(b'<a href="cs211_syllabus.pdf">CS 211</a>', url) if url == archived else None

    found = set()
    links = discover.faculty_candidates(ArchiveFetcher({}), cache=FakeCache(), people_pages=[], now=NOW,
                                        archived=found)
    assert links == []  # no people page lists it, so nothing is read
    fetcher = ArchiveFetcher({})
    assert discover._scrape_personal_page(fetcher, page, True, 3, float("inf"), archive=[1]) == [
        "https://mason.gmu.edu/~old/cs211_syllabus.pdf"]
    assert discover._scrape_personal_page(ArchiveFetcher({}), page, True, 3, float("inf"), archive=[0]) == []


def test_search_keeps_gmu_pages_that_link_to_syllabi_as_leads():
    db = defaultdict(FakeMongoCollection)
    page = b'<html><a href="/files/x.pdf">CS 211 Syllabus</a></html>'
    search._save_lead(db, "https://cs.gmu.edu/courses/211/", "CS 211", page, "text/html", NOW)
    search._save_lead(db, "https://example.com/c/", "CS 211", page, "text/html", NOW)
    search._save_lead(db, "https://cs.gmu.edu/news/", "CS 211", b"<html>no links</html>", "text/html", NOW)
    search._save_lead(db, "https://cs.gmu.edu/x.pdf", "CS 211", b"%PDF-1.4 syllabus", "application/pdf", NOW)
    assert [d["_id"] for d in db["search_leads"].find()] == ["https://cs.gmu.edu/courses/211/"]
