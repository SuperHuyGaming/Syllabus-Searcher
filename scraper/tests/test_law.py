import json
from datetime import date
from pathlib import Path

from syllabus_scraper import law, listings
from syllabus_scraper.parse import Term
import scrape

FIXTURES = Path(__file__).parent / "fixtures"


def fixture(name):
    return (FIXTURES / name).read_text(encoding="utf-8")


INDEX_HTML = fixture("law_schedule_index.html")
ARCHIVES_HTML = fixture("law_schedule_archives.html")
FALL2026_HTML = fixture("law_fall2026.html")
SPRING2026_HTML = fixture("law_spring2026.html")
SUMMER2026_HTML = fixture("law_summer2026.html")
WINTER2026_HTML = fixture("law_winter2026.html")
FALL2025_HTML = fixture("law_fall2025.html")
PROFILE_SCHERRER = fixture("law_profile_scherrer.html")
PROFILE_SOPRANA = fixture("law_profile_soprana.html")


class Res:
    def __init__(self, body, url=""):
        self.content = body if isinstance(body, bytes) else body.encode("utf-8")
        self.text = self.content.decode("utf-8")
        self.url = url

    def json(self):
        return json.loads(self.content)


class FakeFetcher:
    def __init__(self, pages):
        self.pages = dict(pages)
        self.calls = []

    def get(self, url):
        self.calls.append(url)
        body = self.pages.get(url)
        return None if body is None else Res(body, url)


class FakeCache:
    def __init__(self, catalog=()):
        self.catalog = set(catalog)
        self.pages = {}
        self.title_calls = []

    def listing_page(self, url):
        return self.pages.get(url)

    def save_listing_page(self, url, doc):
        self.pages[url] = {"_id": url, **doc}

    def course_title(self, code):
        self.title_calls.append(code)
        return f"Title of {code}" if code in self.catalog else None


def test_registration_and_copy_mode():
    assert scrape.LISTING_SOURCES["law"] is law.rows
    assert "law" in scrape.CACHED_SOURCES
    assert "law" not in scrape.LINK_ONLY_SOURCES


def test_normalize_url_and_term_pages():
    assert (
        law.normalize_url("academics/schedule/2026/winter_jd", law.INDEX)
        == "https://www.law.gmu.edu/academics/schedule/2026/winter_jd"
    )
    assert (
        law.normalize_url("assets/files/academics/schedule/2025/fall/verret_169-s.pdf", f"{law.SITE}/academics/schedule/2025/fall_jd")
        == "https://www.law.gmu.edu/assets/files/academics/schedule/2025/fall/verret_169-s.pdf"
    )

    index_pages = law.term_pages(INDEX_HTML, law.INDEX)
    assert index_pages == [
        (Term("Spring", 2027), "https://www.law.gmu.edu/academics/schedule/2027/spring_jd"),
        (Term("Spring", 2027), "https://www.law.gmu.edu/academics/schedule/2027/winter_jd"),
        (Term("Fall", 2026), "https://www.law.gmu.edu/academics/schedule/2026/fall_jd"),
    ]

    archive_pages = law.term_pages(ARCHIVES_HTML, law.ARCHIVES)
    urls = {url for _, url in archive_pages}
    assert len(archive_pages) == len(urls) == 38
    assert "https://www.law.gmu.edu/academics/schedule/2026/spring_jd" in urls
    assert "https://www.law.gmu.edu/academics/schedule/2026/summer_jd" in urls
    assert "https://www.law.gmu.edu/academics/schedule/2026/winter_jd" in urls
    # Multiple pages in the same Term are all preserved (not collapsed on Term key).
    spring_2026_urls = [url for term, url in archive_pages if term == Term("Spring", 2026)]
    assert len(spring_2026_urls) == 3


def test_parse_fall_2026_fixture():
    rows = law.parse_term_page(FALL2026_HTML, Term("Fall", 2026), f"{law.SITE}/academics/schedule/2026/fall_jd")
    assert len(rows) == 149
    first = rows[0]
    assert first.codes == ["LAW118"]
    assert first.section == "001"
    assert first.title == "Advanced Legal Research"
    assert first.instructors == ["Scherrer"]
    assert first.href == "https://www.law.gmu.edu/assets/files/academics/schedule/2026/fall/scherrer_118-s.pdf"
    assert first.term == Term("Fall", 2026)
    assert first.source == "gmu-law"

    # Superscript ordinal is preserved cleanly without stray space; footnotes stripped.
    speech = next(r for r in rows if r.codes == ["LAW164"])
    assert speech.title == "Freedom of Speech & 1st Amendment Law"

    # Multi-instructor row keeps all instructors.
    adr = next(r for r in rows if r.codes == ["LAW348"])
    assert adr.instructors == ["Hirsch", "Reynolds"]

    # Special-topics course retains its specific offering title.
    ai_writing = next(r for r in rows if r.codes == ["LAW580"])
    assert ai_writing.title == "Legal Writing in the AI Era"

    # Cancelled row in HTML comments (LAW667), rows without syllabi (LAW500), and Canvas-only sections (LAW172 001) are excluded.
    codes = {r.codes[0] for r in rows}
    assert "LAW667" not in codes
    assert "LAW500" not in codes
    assert not any(r.codes == ["LAW172"] and r.section == "001" for r in rows)
    assert any(r.codes == ["LAW172"] and r.section == "R02" for r in rows)


def test_parse_spring_summer_winter_and_stripped_2025_fixtures():
    spring_rows = law.parse_term_page(
        SPRING2026_HTML, Term("Spring", 2026), f"{law.SITE}/academics/schedule/2026/spring_jd"
    )
    assert len(spring_rows) == 153
    # Google Doc links are skipped; First Assignment PDF is skipped while Syllabus PDF is kept.
    assert all(r.href.endswith(".pdf") and "first_assignment" not in r.href.lower() for r in spring_rows)
    leg_fund = next(r for r in spring_rows if r.codes == ["LAW178"] and r.section == "001")
    assert leg_fund.href.endswith("/knapp_178-001-s.pdf")

    # Mixed/special instructor formats in Spring 2026.
    assert any(r.instructors == ["Staff"] for r in spring_rows)
    assert any(r.instructors == ["Fitzpatrick, D"] for r in spring_rows)
    assert any(r.instructors == ["Fitzpatrick, W"] for r in spring_rows)
    assert any(r.instructors == ["Fitzgerald", "Shannon, T", "Knapp"] for r in spring_rows)

    summer_rows = law.parse_term_page(
        SUMMER2026_HTML, Term("Summer", 2026), f"{law.SITE}/academics/schedule/2026/summer_jd"
    )
    assert len(summer_rows) == 14
    evidence = next(r for r in summer_rows if r.codes == ["LAW222"])
    assert evidence.section == "R02"
    assert evidence.title == "Evidence"
    assert evidence.term == Term("Summer", 2026)

    winter_rows = law.parse_term_page(WINTER2026_HTML, url=f"{law.SITE}/academics/schedule/2026/winter_jd")
    assert len(winter_rows) == 4
    assert all(r.term == Term("Spring", 2026) for r in winter_rows)
    assert winter_rows[0].codes == ["LAW881"]
    assert winter_rows[0].section == "R01"
    crane = next(r for r in winter_rows if r.codes == ["LAW880"])
    assert crane.instructors == ["Crane, J"]

    # 2025 Fall has syllabus cells wrapped in HTML comments -> 0 rows.
    assert law.parse_term_page(FALL2025_HTML, Term("Fall", 2025), f"{law.SITE}/academics/schedule/2025/fall_jd") == []


def test_parse_profile_pages():
    assert law.parse_profile_page(PROFILE_SCHERRER, "Scherrer") == "Scherrer, John"
    assert law.parse_profile_page(PROFILE_SOPRANA, "Soprana-Dec") == "Soprana-Dec, Laura"


def test_directory_and_rows_resolve_full_names_and_validate_catalog():
    ft_json = json.dumps({
        "faculty": [
            {"firstName": "Bruce", "lastName": "Kobayashi", "fullName": "Bruce Kobayashi", "link": "profiles/kobayashi_bruce"},
            {"firstName": "Robert", "lastName": "Luther", "fullName": "Robert Luther III", "link": "profiles/luther_robert_iii"},
            {"firstName": "Emily", "lastName": "Barnes", "fullName": "Emily Barnes", "link": "profiles/barnes_emily"},
            {"firstName": "Kathleen", "lastName": "Barnes", "fullName": "Kathleen Barnes", "link": "profiles/barnes_kathleen"},
        ]
    })
    adj_json = json.dumps({
        "faculty": [
            {"firstName": "Brian", "lastName": "Hirsch", "fullName": "Brian Hirsch", "link": "profiles/hirsch_brian"},
            {"firstName": "Renee", "lastName": "Kostick Reynolds", "fullName": "Renee Kostick Reynolds", "link": "profiles/kostick_reynolds_renee"},
            {"firstName": "Dennis", "lastName": "Fitzpatrick", "fullName": "Dennis Fitzpatrick", "link": "profiles/fitzpatrick_dennis"},
            {"firstName": "William", "lastName": "Fitzpatrick", "fullName": "William Fitzpatrick", "link": "profiles/fitzpatrick_william"},
            {"firstName": "Tyler ", "lastName": "Shannon", "fullName": "Tyler Shannon", "link": "profiles/shannon_tyler"},
            {"firstName": "Stephen", "lastName": "Shannon", "fullName": "Stephen Shannon", "link": "profiles/shannon_stephen"},
            {"firstName": "Carmina", "lastName": "D’Aversa", "fullName": "Carmina D’Aversa", "link": "profiles/daversa_carmina"},
            {"firstName": "Justin", "lastName": "Angotti", "fullName": "Justin Angotti", "link": "profiles/angotti_justin"},
        ]
    })
    empty_json = json.dumps({"faculty": []})

    mini_index = """<html><body><main>
      <a href="2026/fall_jd">Fall 2026</a>
      <a href="2026/spring_jd">Spring 2026</a>
      <a href="2025/fall_jd">Fall 2025</a>
    </main></body></html>"""

    fetcher = FakeFetcher({
        law.INDEX: mini_index,
        law.ARCHIVES: "",
        law.DIRECTORY_FEEDS[0]: ft_json,
        law.DIRECTORY_FEEDS[1]: empty_json,
        law.DIRECTORY_FEEDS[2]: empty_json,
        law.DIRECTORY_FEEDS[3]: adj_json,
        f"{law.SITE}/directory/profiles/scherrer_john.php": PROFILE_SCHERRER,
        f"{law.SITE}/directory/profiles/soprana_dec_laura.php": PROFILE_SOPRANA,
        f"{law.SITE}/academics/schedule/2026/fall_jd": FALL2026_HTML,
        f"{law.SITE}/academics/schedule/2026/spring_jd": SPRING2026_HTML,
        f"{law.SITE}/academics/schedule/2025/fall_jd": FALL2025_HTML,
    })

    # Catalog allows these codes and rejects everything else (e.g. LAW237, LAW102, ...).
    catalog = {"LAW118", "LAW348", "LAW201", "LAW178", "LAW097", "LAW098", "LAW106", "LAW159", "LAW226", "LAW419", "LAW604"}
    cache = FakeCache(catalog=catalog)
    items = list(law.rows(fetcher, listings.SINCE, cache=cache, today=date(2026, 12, 5)))

    rows_by_key = {(i.row.codes[0], i.row.term.label, i.row.section): i.row for i in items}
    assert ("LAW237", "Fall 2026", "001") not in rows_by_key  # dropped because not in catalog
    assert rows_by_key[("LAW118", "Fall 2026", "001")].instructors == ["Scherrer, John"]
    assert rows_by_key[("LAW348", "Fall 2026", "001")].instructors == ["Hirsch, Brian", "Kostick Reynolds, Renee"]
    assert rows_by_key[("LAW201", "Fall 2026", "001")].instructors == ["Luther III, Robert"]
    assert rows_by_key[("LAW178", "Fall 2026", "001")].instructors == ["Soprana-Dec, Laura"]

    # Ambiguous unlinked surname ("Barnes") is not guessed, while linked + unlinked mixed resolves what it can.
    assert rows_by_key[("LAW098", "Fall 2026", "007")].instructors == ["Barnes"]
    assert rows_by_key[("LAW159", "Fall 2026", "002")].instructors == ["Angotti, Justin", "Wagstaff"]

    # Spring 2026 unlinked rows: initials disambiguate Fitzpatrick D/W and Shannon T; curly apostrophe normalized.
    spring_rows = [i.row for i in items if i.row.term == Term("Spring", 2026)]
    assert any(r.instructors == ["Fitzpatrick, Dennis"] for r in spring_rows)
    assert any(r.instructors == ["Fitzpatrick, William"] for r in spring_rows)
    assert any("Shannon, Tyler" in r.instructors for r in spring_rows)
    assert any(r.codes == ["LAW106"] and r.instructors == ["Shannon"] for r in spring_rows)
    assert any(r.instructors == ["D'Aversa, Carmina"] for r in spring_rows)

    # Profile pages missing from JSON feeds are fetched once; empty 2025 page is cached.
    assert fetcher.calls.count(f"{law.SITE}/directory/profiles/scherrer_john.php") == 1
    assert f"{law.SITE}/academics/schedule/2025/fall_jd" in cache.pages

    # Second run skips cached empty 2025 page.
    fetcher.calls.clear()
    list(law.rows(fetcher, listings.SINCE, cache=cache, today=date(2026, 12, 5)))
    assert f"{law.SITE}/academics/schedule/2025/fall_jd" not in fetcher.calls
