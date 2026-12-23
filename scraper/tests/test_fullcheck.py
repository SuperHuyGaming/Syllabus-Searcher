import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

import scrape
from syllabus_scraper import coscc, forms, fullcheck, oldsites, unanswered
from syllabus_scraper.fullcheck import RULES, Candidate, fits_title, is_full_syllabus, refusal, verified
from syllabus_scraper.listings import SINCE
from syllabus_scraper.parse import Term, parse_term
from syllabus_scraper.search import UNKNOWN_TERM
from tests.test_wayback import OFFLINE, FakeFetcher

FIXTURES = Path(__file__).parent / "fixtures"

# Cut from real course proposals: the form alone, and the kind of syllabus attached to one.
FORM = """Course Change Request In Workflow 1. BIOL Undergraduate Representative 2. SC Curriculum Committee
Viewing: BIOL 326 : Animal Physiology Last approved: 12/21/18 4:27 am Last edit: 10/05/20 2:48 pm
Subject Code: BIOL - Biology Course Number: 326 Effective Term: Fall 2020 Catalog Title: Animal Physiology
Credits: 3 Schedule Type: Lecture Grade Mode: Undergraduate Regular Prerequisite(s): BIOL 213 with a minimum
grade of C. Learning Outcomes: Attach Syllabus Additional Attachments Instructional Mode: 100% face-to-face
Reviewer Comments: incomplete proposal, missing syllabus, please check that titles match the syllabus"""
SYLLABUS = """Office Hours: Tuesday 2-3 pm. Required Text: Hill, Animal Physiology.
Grading: exams 60%, lab reports 25%, participation 15%. Week 1 Membranes Week 2 Neurons Week 3 Muscle
Students must follow the Honor Code."""


def page(text):
    return f"<html><body>{text}</body></html>"


class FakeCache:
    def __init__(self, titles, pages=None):
        self.titles = titles  # {"BIOL326": "Animal Physiology"}, all of them missing
        self.pages = dict(pages or {})

    def missing_courses(self, school="gmu"):
        return {fullcheck.display(code) for code in self.titles}

    def course_title(self, code):
        return self.titles.get(code)

    def listing_page(self, url):
        return self.pages.get(url)

    def save_listing_page(self, url, doc):
        self.pages[url] = {"_id": url, **doc}


# ---------- the two checks ----------

def test_a_bare_approval_form_is_not_a_full_syllabus():
    assert not is_full_syllabus(FORM)
    assert is_full_syllabus(FORM + SYLLABUS)
    assert not is_full_syllabus("")
    # The form's own dates and percentages are not a class schedule or a grade breakdown.
    log = "Approved 05/28/20 9:01 pm, 08/25/20, 09/16/20, 12/01/20, 12/02/20, 12/14/20, 01/27/21. "
    boxes = "100% face-to-face, 50% electronically delivered, 100% electronically delivered. "
    assert not any(forms.PARTS[part].search(log + boxes) for part in ("schedule", "grading"))
    assert forms.PARTS["schedule"].search("1/24 Intro 1/31 Cells 2/7 Exam 2/14 Genes 2/21 Lab 2/28 Review")


# Cut from a real file: its dates have the month's name, and it gives the share of the grade per exam.
REVOLUTIONS = """GOVT 447 Comparative Revolutions Spring 2005 W 4:30-7:10 p.m. Office Hours: TR 11:45-12:30
Requirements: Two midterm exams (30% of grade each) and one final exam (40% of grade).
Jan. 26 Introduction Feb. 2 Theories, pp. 1-40 Feb. 9 France Feb. 16 Russia, pp. 90-120 Feb. 23 MIDTERM
Apr. 13 ROLE PLAYING GAME Apr. 20 Graduate Student Presentations May 11 FINAL EXAM"""


def test_dates_with_month_names_are_a_schedule_and_a_share_of_the_grade_is_grading():
    assert forms.parts_in(REVOLUTIONS) == ["office hours", "grading", "schedule"]
    log = "Approved May 28, 2020 9:01 pm, Aug 25, 2020, Sep. 16, 2020, Dec 1, 2020, 28 May 2020, 14 Dec 2020, Jan 27, 2021. "
    assert forms.parts_in(log + "In May 2004, June 2005, July 2006, March 2007, April 2008, May 2009.") == []


def test_a_course_with_another_topic_each_term_needs_its_code_and_not_todays_title():
    file = Candidate(code="HIST525", url="u", href="u")
    music = "HIST 525: Popular Music in the Americas Fall 2009. " + SYLLABUS
    assert refusal(file, "Problems in Latin American History", music) == "not about today's course"
    assert refusal(file, "Problems in Latin American History", music, changes_topic=True) == ""
    other = "HIST 615: Popular Music, room 525. " + SYLLABUS
    assert refusal(file, "Problems in Latin American History", other, changes_topic=True)


def test_fits_title_wants_todays_title_near_the_course_number():
    title = "Social Theory and Policy Analysis"
    assert fits_title("PUBP860", title, "Schar School PUBP 860-001: Social Theory and Public Policy (DRAFT) Fall 2020")
    # The number was used for another course back then.
    assert not fits_title("PUBP860", title, "PUBP 860 Seminar in Telecommunications Networks, Fall 2004")
    assert not fits_title("PUBP860", title, "Social Theory and Policy Analysis, PUBP 861")
    # The words must be near the number, not anywhere in the file.
    assert not fits_title("PUBP860", title, "x" * 500 + " PUBP 860 Networks " + "y" * 600 + " social theory policy")
    # The title alone at the top, the number later.
    assert fits_title("ODKM735", "Organizational Development Practices",
                      "ORGANIZATION DEVELOPMENT PRACTICES " + "z" * 600 + " ODKM 735, Fall 2011")
    # Topics courses have another title every term.
    assert fits_title("PUBP550", "Topics in Public Policy", "PUBP 550: The Economics of Sport")


def test_fits_title_knows_labs_and_syllabi_in_the_language_they_teach():
    assert fits_title("PHYS161", "University Physics I Laboratory", "PHYS 161: Physics I Lab, Fall 2019")
    assert not fits_title("PHYS161", "University Physics I Laboratory", "PHYS 161: Physics I, no other part")
    french = "FREN 309 : Lecture et rédaction avancées. " + "Les étudiants doivent préparer les textes avant chaque cours. " * 9
    assert fits_title("FREN309", "Reading and Writing Skills", french)
    assert not fits_title("FREN329", "Reading and Writing Skills", french)
    english = "FREN 309: French Cinema. " + "The students will prepare the texts before each class of the term. " * 9
    assert not fits_title("FREN309", "Reading and Writing Skills", english)


def test_file_names_of_cross_listed_courses_give_every_course():
    assert set(oldsites.codes_of("GEOL_CHEM_658.pdf")) == {"GEOL658", "CHEM658"}
    assert set(oldsites.codes_of("BIOL_465_565.pdf")) == {"BIOL465", "BIOL565"}
    assert oldsites.codes_of("CS_112_211.pdf") == ["CS112"]  # a section
    assert oldsites.codes_of("PUBP-504-003-Fall-20.pdf") == ["PUBP504"]


def test_fits_title_requires_subject_for_topics_or_empty_word_titles():
    for title in ("Topics in Art", "Special Topics", "Art I", "Advanced Seminar", ""):
        assert not fits_title("ART101", title, "Room 101, grading 101 points")
        assert not fits_title("ART101", title, "AVT 101: Studio Art")
        assert not fits_title("ART101", title, "Part 101: Overview")
        for ok in ("ART 101: Printmaking", "ART-101 Printmaking", "ART101 Printmaking",
                   "ART/AVT 101 Printmaking", "AVT/ART 101 Printmaking", "ART 100/101 Printmaking"):
            assert fits_title("ART101", title, ok), (title, ok)

    # Single-subject folders (oldsites Folder.subject) allow number-only syllabi.
    assert fits_title("CONF300", "Special Topics", "300-002 Peacebuilding", need_subject=False)
    assert not fits_title("CONF300", "Special Topics", "Peacebuilding without number", need_subject=False)
    assert found(oldsites.Folder("icar.gmu.edu/", subject="CONF"), "08FA_300-2")[0].need_subject is False
    assert found(oldsites.Folder("schar.gmu.edu/"), "PUBP503")[0].need_subject is True


@pytest.mark.parametrize("syllabus_term, term", [("Fall 2025", "Fall 2025"), ("Spring/Fall 20XX", "Spring 2025")])
def test_the_term_comes_from_the_attached_syllabus_before_the_form(syllabus_term, term):
    form = f"Course Change Request Viewing: COS 100 : Science Effective Term: Spring 2025 Attach Syllabus a.pdf Comments: COS 101 is planned for Fall 2026. Key: 19207 COS 100 Science {syllabus_term} {SYLLABUS}"
    _, row = fullcheck.check(FakeFetcher({"u": page(form)}), Candidate("COS100", "https://x/u.html", "https://x/u.html"), "Science")
    assert row.term.label == term


def test_check_rejects_form_for_another_course_unless_cross_listed():
    # Form for GEOL 458 listing CHEM 458 as equivalent, with a GEOL 458 syllabus only: reject for CHEM 458.
    other_form = (
        "Course Change Request Viewing: GEOL 458 : Geochemistry "
        "Subject Code: GEOL - Geology Course Number: 458 Equivalent Courses: CHEM 458. "
        "Why: GEOL 458 is not taught. Attach Syllabus "
        f"GEOL 458 Geochemistry Fall 2020 {SYLLABUS}"
    )
    fetcher = FakeFetcher({"geol458": page(other_form)})
    answered, row = fullcheck.check(fetcher, Candidate("CHEM458", "https://x/geol458.html", "https://x/geol458.html"), "Geochemistry")
    assert answered and row is None
    answered, row = fullcheck.check(fetcher, Candidate("GEOL458", "https://x/geol458.html", "https://x/geol458.html"), "Geochemistry")
    assert answered and row is not None and row.codes == ["GEOL458"]

    # Mentioning the slash pair only in the form body before Attach Syllabus is not a cross-listed syllabus.
    form_only_slash = (
        "Course Change Request Viewing: GEOL 458 : Geochemistry "
        "Why: formerly GEOL/CHEM 458, now uncrosslisted. Attach Syllabus "
        f"GEOL 458 Geochemistry Fall 2020 {SYLLABUS}"
    )
    answered, row = fullcheck.check(
        FakeFetcher({"u": page(form_only_slash)}), Candidate("CHEM458", "https://x/u.html", "https://x/u.html"), "Geochemistry"
    )
    assert answered and row is None

    # Real cross-listed syllabi attached to one course's form still pass for the partner course.
    cross_same_num = (
        "Course Change Request Viewing: GEOL 658 : Environmental Geochemistry Attach Syllabus "
        f"GEOL/CHEM 658 Environmental Geochemistry Fall 2020 {SYLLABUS}"
    )
    answered, row = fullcheck.check(
        FakeFetcher({"u": page(cross_same_num)}), Candidate("CHEM658", "https://x/u.html", "https://x/u.html"), "Environmental Geochemistry"
    )
    assert answered and row is not None and row.codes == ["CHEM658"]

    cross_diff_num = (
        "Course Change Request Viewing: CS 465 : Computer Architecture Attach Syllabus "
        f"CS 465 / ECE 446 Computer Architecture Fall 2020 {SYLLABUS}"
    )
    answered, row = fullcheck.check(
        FakeFetcher({"u": page(cross_diff_num)}), Candidate("ECE446", "https://x/u.html", "https://x/u.html"), "Computer Architecture"
    )
    assert answered and row is not None and row.codes == ["ECE446"]

    cross_same_subj = (
        "Course Change Request Viewing: BIOL 465 : Marine Ecology Attach Syllabus "
        f"BIOL 465/565 Marine Ecology Fall 2020 {SYLLABUS}"
    )
    answered, row = fullcheck.check(
        FakeFetcher({"u": page(cross_same_subj)}), Candidate("BIOL565", "https://x/u.html", "https://x/u.html"), "Marine Ecology"
    )
    assert answered and row is not None and row.codes == ["BIOL565"]

    # Non-form real cross-listed syllabus passes for both courses, including with a Topics title.
    plain_cross = f"GEOL/CHEM 658 Aqueous Geochemistry Fall 2020 {SYLLABUS}"
    for code in ("GEOL658", "CHEM658"):
        answered, row = fullcheck.check(
            FakeFetcher({"u": page(plain_cross)}), Candidate(code, "https://x/u.html", "https://x/u.html"), "Topics in Geochemistry"
        )
        assert answered and row is not None and row.codes == [code]


# ---------- reading one file per missing course ----------

def test_verified_reads_the_best_file_first_and_keeps_every_verdict():
    cache = FakeCache({"BIOL326": "Animal Physiology"})
    fetcher = FakeFetcher({"form": page(FORM), "good": page(FORM + SYLLABUS), "older": page(FORM + SYLLABUS)})
    files = [Candidate("BIOL326", f"https://x/{n}.html", f"https://x/{n}.html", rank=(rank,))
             for n, rank in (("older", 1), ("form", 3), ("good", 2))]
    items = list(verified(fetcher, "t", files, cache=cache))
    assert [i.row.href for i in items] == ["https://x/good.html"]
    row = items[0].row
    assert row.codes == ["BIOL326"] and row.term == Term("Fall", 2020) and row.source == "gmu-t"
    assert fetcher.calls == ["https://x/form.html", "https://x/good.html"]

    again = FakeFetcher({})
    assert [i.row.href for i in verified(again, "t", files, cache=cache)] == ["https://x/good.html"]
    assert again.calls == [], "read once"


def test_the_log_says_why_a_file_was_not_kept(caplog):
    caplog.set_level("INFO", logger="scraper")
    texts = {"form": FORM, "other": "BIOL 326 Marine Botany " + "z" * 600 + SYLLABUS.replace("Animal Physiology", "Botany"), "scan": "",
             "good": "BIOL 326 Animal Physiology " + SYLLABUS}
    files = [Candidate("BIOL326", f"https://x.gmu.edu/{name}.html", f"https://a.org/{name}.html", rank=(9 - at,))
             for at, name in enumerate(texts)]
    fetcher = FakeFetcher({f"a.org/{name}.html": page(text) for name, text in texts.items()})
    assert len(list(verified(fetcher, "oldsites", files, FakeCache({"BIOL326": "Animal Physiology"})))) == 1
    kept_out = [r.getMessage() for r in caplog.records if r.getMessage().startswith("Not kept")]
    assert kept_out == [
        "Not kept BIOL326 https://x.gmu.edu/form.html: 0 of 3 syllabus parts",
        "Not kept BIOL326 https://x.gmu.edu/other.html: not about today's course",
        "Not kept BIOL326 https://x.gmu.edu/scan.html: no text",
    ]


def test_verified_stops_at_its_budget_and_goes_on_next_run():
    titles = {f"BIOL{n}": "Animal Physiology" for n in range(301, 306)}
    cache = FakeCache(titles)
    files = [Candidate(code, f"https://x/{code}", f"https://x/{code}") for code in titles]
    fetcher = FakeFetcher({code: page(f"{code} Animal Physiology {SYLLABUS}") for code in titles})
    assert len(list(verified(fetcher, "t", files, cache=cache, reads_per_run=2))) == 2
    assert len(list(verified(fetcher, "t", files, cache=cache, reads_per_run=2))) == 4
    assert len(fetcher.calls) == 4


def test_verified_starts_with_the_courses_that_have_the_best_files():
    cache = FakeCache({"BIOL301": "Animal Physiology", "BIOL302": "Animal Physiology"})
    fetcher = FakeFetcher({"BIOL302": page(f"BIOL 302 Animal Physiology {SYLLABUS}")})
    files = [Candidate("BIOL301", "https://x/BIOL301", "https://x/BIOL301", rank=(False,)),
             Candidate("BIOL302", "https://x/BIOL302", "https://x/BIOL302", rank=(True,))]
    assert [i.row.codes for i in verified(fetcher, "t", files, cache=cache, reads_per_run=1)] == [["BIOL302"]]


def test_verified_leaves_a_site_that_is_down_for_the_next_run():
    titles = {f"BIOL{n}": "Animal Physiology" for n in range(301, 321)}
    cache = FakeCache(titles)
    files = [Candidate(code, f"https://x/{code}", f"https://x/{code}") for code in titles]
    down = FakeFetcher({})
    assert list(verified(down, "t", files, cache=cache)) == []
    assert len(down.calls) == fullcheck.FAILURES_IN_A_ROW
    assert not any("syllabus" in doc for doc in cache.pages.values()), "no verdict for a file nobody read"

    # Files that never answer are given up after a few runs, so they can't hold back the rest forever.
    for _ in range(fullcheck.GIVE_UP_AFTER - 1):
        list(verified(FakeFetcher({}), "t", files, cache=cache))
    up = FakeFetcher({code: page(f"{code} Animal Physiology {SYLLABUS}") for code in titles})
    assert len(list(verified(up, "t", files, cache=cache))) == len(titles) - fullcheck.FAILURES_IN_A_ROW


def outage(gone, total=12):
    """Files of `total` courses, read in the order BIOL300, BIOL301, ...; the first answers, those in `gone` don't."""
    codes = [f"BIOL{300 + i}" for i in range(total)]
    files = [Candidate(c, f"https://x/{c}", f"https://x/{c}", rank=(-i,)) for i, c in enumerate(codes)]
    pages = {c: page(f"{c} Animal Physiology {SYLLABUS}") for i, c in enumerate(codes) if i not in gone}
    return FakeCache({c: "Animal Physiology" for c in codes}), files, pages


def counted(cache):
    return [key for key, doc in cache.pages.items() if doc.get("unanswered")]


def test_files_that_are_gone_do_not_stop_a_run_while_the_site_answers(monkeypatch):
    monkeypatch.setattr(unanswered.time, "sleep", lambda seconds: pytest.fail("the site is up"))
    cache, files, pages = outage(gone=range(1, 8))
    assert len(list(verified(FakeFetcher(pages), "t", files, cache=cache))) == 5
    assert len(counted(cache)) == 7


def test_an_outage_is_waited_out_and_never_counts_against_a_file(monkeypatch):
    cache, files, pages = outage(gone=())
    fetcher = FakeFetcher({"BIOL300": pages["BIOL300"]})
    waits = []

    def sleep(seconds):
        waits.append(seconds)
        if len(waits) == 2:
            fetcher.answers.update({code: [text] for code, text in pages.items()})

    monkeypatch.setattr(unanswered.time, "sleep", sleep)
    real = fetcher.get
    monkeypatch.setattr(fetcher, "get", lambda url, **kw: None if "BIOL300" in url and len(waits) < 2 and fetcher.calls else real(url, **kw))
    rows = list(verified(fetcher, "t", files, cache=cache))
    assert len(waits) == 2
    assert len(rows) == 7, "the five that failed wait for the next run"
    assert counted(cache) == []
    assert len(list(verified(FakeFetcher(pages), "t", files, cache=cache))) == 12


def test_a_long_outage_ends_the_run(monkeypatch):
    waits = []
    monkeypatch.setattr(unanswered.time, "sleep", waits.append)
    cache, files, pages = outage(gone=())
    fetcher = FakeFetcher({"BIOL300": pages["BIOL300"]})
    real = fetcher.get
    monkeypatch.setattr(fetcher, "get", lambda url, **kw: None if fetcher.calls else real(url, **kw))
    assert len(list(verified(fetcher, "t", files, cache=cache))) == 1
    assert waits == list(unanswered.OUTAGE_WAITS)
    assert counted(cache) == []


def test_the_catalog_says_which_courses_change_their_topic():
    cache, files, _ = outage(gone=(), total=1)
    pages = {"BIOL300": page("BIOL 300: Frogs. " + SYLLABUS.replace("Animal Physiology", "Frogs"))}
    assert list(verified(FakeFetcher(pages), "t", files, cache=cache)) == []
    cache.pages.clear()
    cache.is_special_topics = lambda code: code == "BIOL300"
    assert len(list(verified(FakeFetcher(pages), "t", files, cache=cache))) == 1


def test_a_file_refused_by_older_rules_is_read_once_more():
    cache, files, pages = outage(gone=(), total=1)
    key = f"t:file:{files[0].url}#BIOL300"
    cache.save_listing_page(key, {"syllabus": False})
    assert len(list(verified(FakeFetcher(pages), "t", files, cache=cache))) == 1

    cache.save_listing_page(key, {"syllabus": False})
    refused = {"BIOL300": page("nothing here")}
    fetcher = FakeFetcher(refused)
    assert list(verified(fetcher, "t", files, cache=cache)) == []
    assert cache.listing_page(key)["rules"] == RULES
    calls = len(fetcher.calls)
    assert list(verified(fetcher, "t", files, cache=cache)) == []
    assert len(fetcher.calls) == calls


def test_a_dead_file_that_once_answered_does_not_stop_every_run(monkeypatch):
    monkeypatch.setattr(unanswered.time, "sleep", lambda seconds: None)
    cache, files, pages = outage(gone=range(0, 6))
    cache.save_listing_page(f"t:file:{files[0].url}#BIOL300", {"syllabus": False, "rules": RULES})
    saved = [len(list(verified(FakeFetcher(pages), "t", files, cache=cache))) for _ in range(4)]
    assert saved[-1] == 6


def test_one_run_waits_only_once_for_a_site_that_comes_and_goes(monkeypatch):
    waits = []
    monkeypatch.setattr(unanswered.time, "sleep", waits.append)
    cache, files, pages = outage(gone=(), total=60)
    fetcher = FakeFetcher({"BIOL300": pages["BIOL300"]})
    real = fetcher.get

    def get(url, **kw):
        asked_again = "#again" in url and fetcher.calls[-1] == url
        return real(url, **kw) if not fetcher.calls or asked_again else fetcher.calls.append(url)

    monkeypatch.setattr(fetcher, "get", get)
    list(verified(fetcher, "t", files, cache=cache))
    assert sum(waits) <= sum(unanswered.OUTAGE_WAITS)


def test_the_last_files_are_given_up_too_when_they_never_answer():
    cache, files, pages = outage(gone=range(1, 5), total=5)
    list(verified(FakeFetcher(pages), "t", files, cache=cache))
    assert len(counted(cache)) == 4


def test_a_faculty_page_wins_over_a_proposal():
    [proposal] = oldsites.candidates_in(oldsites.Folder("x/", proposals=True), [("20060101000000", "http://x/ECON306_new.pdf")])
    [faculty] = oldsites.candidates_in(oldsites.Folder("y/", personal=True), [("20080101000000", "http://y/ECON306_Fall_2007.html")])
    [department] = oldsites.candidates_in(oldsites.Folder("z/"), [("20030101000000", "http://z/ECON306.html")])
    assert proposal.rank < faculty.rank < department.rank


def test_a_job_title_is_not_an_instructor():
    cache = FakeCache({"FRSC620": "Face and Biometric Pattern Analysis"})
    fetcher = FakeFetcher({"FRSC620": page(
        f"FRSC 620 Face and Biometric Pattern Analysis Instructor: Adjunct Professor Office: TBD {SYLLABUS}")})
    items = list(verified(fetcher, "t", [Candidate("FRSC620", "https://x/FRSC620", "https://x/FRSC620")], cache=cache))
    assert items[0].row.instructors == ["Staff"]


def test_a_department_folder_may_hold_a_short_syllabus():
    # Cut from a real one page syllabus; there is no approval form in these folders to mistake for one.
    short = page("DANC 251-001 Dance Composition I. Grading: class work 50%, studies 30%, journal 20%. Attendance is required.")
    cache = FakeCache({"DANC251": "Dance Composition I"})
    needs = {}
    for parts in (2, 3):
        file = Candidate("DANC251", f"https://x/{parts}", f"https://x/{parts}", parts=parts)
        needs[parts] = len(list(verified(FakeFetcher({"https://x/": short}), "t", [file], cache=cache)))
    assert needs == {2: 1, 3: 0}
    assert found(oldsites.Folder("dance.gmu.edu/"), "DANC251")[0].parts == 2
    assert found(oldsites.Folder("provost.gmu.edu/council/courses/", proposals=True), "AVT685")[0].parts == 3


def test_personal_pages_need_as_many_syllabus_parts_as_a_proposal():
    # They also hold lecture notes, essays and student portfolios named after the course.
    parts = {}
    for folder in oldsites.FOLDERS:
        if folder.prefix.startswith(("classweb.", "mason.", "osf1.")):
            [file] = oldsites.candidates_in(folder, [("20070102030405", f"http://{folder.prefix}a/NURS-305-F06.pdf")])
            parts[folder.prefix] = file.parts
    assert parts == {"classweb.gmu.edu/cnhs/": 2, "classweb.gmu.edu/": 3, "mason.gmu.edu/": 3, "osf1.gmu.edu/": 3}
    assert all(folder.personal for folder in oldsites.FOLDERS if "~" in folder.prefix)


def test_no_folder_is_listed_twice():
    prefixes = [folder.prefix for folder in oldsites.FOLDERS]
    assert len(set(prefixes)) == len(prefixes)


def test_parts_of_a_course_site_and_student_work_are_not_read():
    skipped = ["~prof/CHEM211_midterm.html", "~prof/CHEM211%20final%20exam.pdf", "~prof/NURS305_notes.html",
               "~mfrances/SPAN486Spring2001des_policies.html", "~mfrances/SPAN329bdes_textbooks.html",
               "~bcarissi/CSI709/CSI709_2001_PROBLEM_SET_1.doc", "~bbishop1/CHEM%20891%20Lec-1.pdf",
               "~rcozzens/Chem332-PChem-slide%20set%205-spring07.pdf", "~tstorey/ECE516/Chap1hw_ECE516.htm",
               "~massaf/portfolio/PDFfiles/EDUC%20994%20Internship%20Reflection%20Paper.pdf",
               "cwright5/401/Study%20Guide%20exam%201%20COMM%20401.doc"]
    read = ["~mfrances/SPAN486.html", "~pmasters/Fall_2004/Soci_302/Soci_302.htm", "cnhs/nurs468/NURS-468-S08.pdf",
            "~hwang/ECON306.html", "~prof/ECON306_Hwang_Fall08.pdf", "~prof/CONF300_Conflict_Resolution.pdf",
            "~prof/BIOL308%20Lecture%20Syllabus_Summer2014.doc", "~prof/CHEM211_Lab_2009.pdf", "~prof/policy/PUAD502.pdf",
            "~prof/SOCI301_Social_Problems.html", "~prof/AVT340_Papermaking.pdf", "~prof/GEOL309_Landslides.pdf",
            "~dhackler/Hackler-GOVT-491-F07-Final.doc", "~psmith5/CULT%20320.html", "~rlecount/BIOL345_syllabus.html"]
    folder = oldsites.Folder("mason.gmu.edu/", personal=True)
    urls = [("20100102030405", f"http://mason.gmu.edu/{path}") for path in skipped + read]
    assert [c.url.removeprefix("https://mason.gmu.edu/") for c in oldsites.candidates_in(folder, urls)] == [
        path.replace("%20", " ") for path in read]


# Cut from a real one: some Spanish courses have their syllabus in Spanish.
SPANISH = (
    "ESPAÑOL 483: PANORAMA DE LA LITERATURA ESPAÑOLA DEL MEDIOEVO AL BARROCO Otoño 2007 Oficina: 215E Thompson Hall "
    "Lunes: 14:00-15:00 ó por cita previa. Libro de texto: Antología de autores españoles I. La asistencia a clase es "
    "obligatoria. NOTA FINAL 30%: Tareas 15%: Pruebas 20%: Análisis. HORARIO DE CLASES Primera semana: Las jarchas.")


def test_a_syllabus_in_spanish_is_one_too():
    title = "Medieval and Early Modern Literature of Spain"
    cache = FakeCache({"SPAN483": title})
    file = Candidate("SPAN483", "https://x/span483.htm", "https://x/span483.htm")
    [item] = verified(FakeFetcher({"span483": page(SPANISH)}), "t", [file], cache=cache)
    assert item.row.term == Term("Fall", 2007)
    assert not fits_title("SPAN483", "Spanish Phonetics and Phonology", SPANISH)
    assert not fits_title("HIST483", title, SPANISH), "a Spanish number is a Spanish course"
    assert not fits_title("SPAN483", title, "ESPAÑOL 483: LITERATURA CONTEMPORÁNEA. La novela por medio de artículos.")
    assert fits_title("SPAN480", "Special Topics in Spanish", "ESPAÑOL 480: TEMAS ESPECIALES")
    # In English these are a painting and a program.
    assert parse_term("Botticelli, Primavera 1482") is None and parse_term("Software: Primavera 2010") is None
    analysis = "ESPAÑOL 390: INTRODUCCIÓN AL ANÁLISIS DEL TEXTO LITERARIO"
    assert fits_title("SPAN390", "Introduction to Literary and Cultural Analysis", analysis)


def test_a_file_in_two_folders_is_read_once(monkeypatch):
    monkeypatch.setattr(oldsites, "listed_urls", lambda fetcher, harvest, cache=None: [
        ("20070102030405", "http://classweb.gmu.edu/cnhs/nurs305/NURS-305-F06.pdf")])
    fetcher = FakeFetcher({})
    folders = [f for f in oldsites.FOLDERS if f.prefix.startswith("classweb.")]
    assert len(folders) == 2
    assert list(oldsites.rows(fetcher, SINCE, cache=FakeCache({"NURS305": "Nursing Techniques"}), folders=folders)) == []
    assert len(fetcher.calls) == 1


def test_a_file_without_a_term_sorts_before_any_dated_one():
    cache = FakeCache({"AVT363": "Sculpture II"})
    fetcher = FakeFetcher({"AVT363": page(f"AVT 363 Sculpture II {SYLLABUS}")})
    files = [Candidate("AVT363", "https://x/AVT363", "https://x/AVT363")]
    assert list(verified(fetcher, "t", files, cache=cache))[0].row.term is UNKNOWN_TERM
    assert list(verified(fetcher, "t", files, cache=cache))[0].row.term is UNKNOWN_TERM  # from the kept verdict


def test_wanted_codes_leaves_out_courses_that_have_no_syllabus():
    cache = FakeCache({"BIOL326": "Animal Physiology", "BIOL999": "Doctoral Dissertation"})
    assert fullcheck.wanted_codes(cache) == {"BIOL326"}
    assert fullcheck.wanted_codes(None) is None


# ---------- old department sites ----------

def cdx_urls():
    return [tuple(row) for row in json.loads((FIXTURES / "oldsites_cdx.json").read_text(encoding="utf-8"))[1:]]


def found(folder, part):
    return [c for c in oldsites.candidates_in(folder, cdx_urls()) if part in c.url]


@pytest.mark.parametrize("part, codes, term", [
    ("2007_3/files/PUBP503", ["PUBP503"], Term("Fall", 2007)),
    ("Zhang-PUBP-504-003-Fall-20", ["PUBP504"], Term("Fall", 2020)),
    ("BIOD_725_PUAD_738", ["BIOD725", "PUAD738"], None),
    ("CONF300SP07", ["CONF300"], Term("Spring", 2007)),
    ("Sylabbi/AVT363", ["AVT363"], None),
    ("DANC251_001", ["DANC251"], None),
    ("NURS-330-F04", ["NURS330"], Term("Fall", 2004)),
    ("puad505_sp05", ["PUAD505"], Term("Spring", 2005)),
    ("THR329sp10", ["THR329"], Term("Spring", 2010)),
])
def test_codes_and_terms_from_real_addresses(part, codes, term):
    hits = found(oldsites.Folder("x/"), part)
    assert [c.code for c in hits] == codes
    assert all(c.term == term for c in hits)


@pytest.mark.parametrize("timestamp, term", [
    ("20030722040311", None),  # the real one: a Fall 2002 syllabus, archived long before 2021
    ("20201215000000", Term("Fall", 2021)),
    ("20220101000000", Term("Fall", 2021)),
])
def test_a_term_after_the_archive_copy_is_a_misread_name(timestamp, term):
    folder = oldsites.Folder("icar.gmu.edu/", subject="CONF")
    urls = [(timestamp, "https://icar.gmu.edu/CONF801FA21.pdf")]
    assert [c.term for c in oldsites.candidates_in(folder, urls)] == [term]


def test_business_files_name_the_year_first():
    assert oldsites.term_of("/syllabifiles/TECM_620_2010_Spring_001.pdf") == Term("Spring", 2010)
    assert oldsites.term_of("/syllabifiles/notes.pdf") is None


def test_carter_school_files_named_by_number_only():
    folder = oldsites.Folder("icar.gmu.edu/", subject="CONF")
    hit = found(folder, "08FA_300-2")[0]
    assert hit.code == "CONF300" and hit.term == Term("Fall", 2008)
    assert hit.href == "https://web.archive.org/web/20100605223720id_/https://icar.gmu.edu/docs/syllabi/08fall/08FA_300-2.pdf"
    assert not found(folder, "AVT363")


def test_proposals_skip_deletions_and_rank_new_courses_first():
    folder = oldsites.Folder("provost.gmu.edu/council/courses/", proposals=True)
    assert not found(folder, "CSI605_del")
    assert [c.code for c in found(folder, "CSI676_STAT656_new")] == ["CSI676", "STAT656"]
    new, plain = found(folder, "NURS883_new")[0], found(folder, "AVT685")[0]
    real = found(oldsites.Folder("x/"), "AVT363")[0]
    assert real.rank > new.rank > plain.rank


def test_oldsites_rows_reads_only_missing_courses():
    folder = oldsites.Folder("schar.gmu.edu/")
    cache = FakeCache({"PUBP860": "Social Theory and Policy Analysis"})
    fetcher = FakeFetcher({
        "cdx/search": json.dumps([["timestamp", "original"], *map(list, cdx_urls())]),
        "Goldstone": page(f"PUBP 860-001: Social Theory and Public Policy {SYLLABUS}"),
    })
    items = list(oldsites.rows(fetcher, SINCE, cache=cache, folders=[folder]))
    assert [(i.row.codes, i.row.term.label, i.row.source) for i in items] == [(["PUBP860"], "Fall 2020", "gmu-oldsites")]
    assert len(fetcher.calls) == 2, "one list, then one file: the newest of the course's two"


def test_oldsites_rows_gives_up_when_the_archive_is_offline(monkeypatch):
    monkeypatch.setattr("syllabus_scraper.wayback.OFFLINE_PAUSE", 0)
    fetcher = FakeFetcher({"cdx/search": OFFLINE})
    assert list(oldsites.rows(fetcher, SINCE, cache=FakeCache({"AVT363": "Sculpture II"}))) == []
    assert len(fetcher.calls) == 8, "two folders with four tries each, not all of them"


# ---------- College of Science curriculum committee ----------

def archive_page():
    return (FIXTURES / "coscc_archive.html").read_text(encoding="utf-8")


def test_coscc_page_links_and_page_count():
    links, last = coscc.parse_page(archive_page())
    assert last == 18
    assert ("GGS 434: Three-Dimensional GIS*",
            "https://coscc.science.gmu.edu/wp-content/uploads/2026/08/GGS-434_Three-Dimensional-GIS.pdf") in links
    codes = [c.code for c in coscc.candidates_in(links)]
    assert codes == ["GGS434", "DT501", "MATH560", "NEUR560", "BIOL407"], "no bylaws, no deleted course"


def test_coscc_waits_ten_seconds_between_requests_and_keeps_the_links():
    cache = FakeCache({"BIOL407": "Microbial Diversity"})
    fetcher = FakeFetcher({"BIOL-407": page(f"BIOL 407 Microbial Diversity Fall 2026 {SYLLABUS}"),
                           "meeting-archives": archive_page().replace("/page/18/", "/page/3/")})
    fetcher.delay = 1.0
    waits = []
    items = list(coscc.rows(fetcher, SINCE, cache=cache, sleep=waits.append))
    assert [i.row.codes for i in items] == [["BIOL407"]] and items[0].row.source == "gmu-coscc"
    assert len(fetcher.calls) == 4, "three archive pages and one file"
    assert waits == [9.0] * 4

    fetcher.calls.clear()
    assert len(list(coscc.rows(fetcher, SINCE, cache=cache, sleep=waits.append))) == 1
    assert fetcher.calls == []


def test_coscc_keeps_the_old_list_when_a_page_does_not_answer():
    now = datetime(2026, 12, 22, tzinfo=timezone.utc)
    old = [["BIOL 407: Microbial Diversity", "https://coscc.science.gmu.edu/wp-content/uploads/a/BIOL407.pdf"]]
    cache = FakeCache({}, {coscc.CACHE_ID: {"fetchedAt": now - timedelta(days=60), "links": old}})
    links = coscc.read_links(FakeFetcher({}), cache=cache, now=now)
    assert links == [tuple(old[0])]
    assert cache.pages[coscc.CACHE_ID]["fetchedAt"] == now - timedelta(days=60), "tried again next run"


# ---------- registration ----------

def test_new_sources_only_fill_gaps_and_are_not_scheduled():
    root = Path(__file__).parents[2]
    for name in ("oldsites", "coscc"):
        assert name in scrape.LISTING_SOURCES and name in scrape.CACHED_SOURCES and name in scrape.FILL_ONLY_SOURCES
        assert name not in (root / "proxy/src/scheduler.js").read_text(encoding="utf-8")
        runs = [line for line in (root / ".github/workflows/scrape.yml").read_text(encoding="utf-8").splitlines()
                if "scrape.py" in line]
        assert runs and not any(name in line for line in runs)


def test_cross_listed_verified_rows_are_saved_together_and_on_later_runs(monkeypatch):
    from syllabus_scraper import listings
    from tests.test_listings import FakeStore

    shared_html = page(f"CSI 676 / STAT 656 Data Science Fall 2020 {SYLLABUS}")
    url = "https://web.archive.org/web/20100613023400id_/https://provost.gmu.edu/council/courses/apr09/CSI676_STAT656_new.html"
    files = [
        Candidate("CSI676", url, url, timestamp="20100613023400"),
        Candidate("STAT656", url, url, timestamp="20100613023400"),
    ]
    cache = FakeCache({"CSI676": "Data Science", "STAT656": "Data Science"})
    fetcher = FakeFetcher({url: shared_html})
    monkeypatch.setattr(listings.sources, "fetch_file", lambda f, href, ts=None: (shared_html.encode(), href))

    # Same run: verified() emits one row per course, and save_all saves both together on one file.
    items = list(verified(fetcher, "oldsites", files, cache=cache))
    assert [i.row.codes for i in items] == [["CSI676"], ["STAT656"]]
    store = FakeStore()
    counts = listings.save_all(store, fetcher, items, fill_only=True)
    assert counts == {"saved": 1, "exists": 0, "skipped": 0}
    assert sorted(code for _, code, *_ in store.saved) == ["CSI676", "STAT656"]
    assert store.saved[0][3] == store.saved[1][3]
    assert store.texts[store.saved[0][3]]["codes"] == ["CSI676", "STAT656"]

    # Later run: only CSI676 was saved first; STAT656 later links to the same file without downloading.
    store2 = FakeStore()
    assert listings.save_all(store2, fetcher, [items[0]], fill_only=True) == {"saved": 1, "exists": 0, "skipped": 0}
    file_id = store2.saved[0][3]
    store2.offerings["CSI676"] = [{"PK": "COURSE#CSI676", "SK": f"TERM#2020-3#SEC#N/A#{file_id}",
                                   "termKey": "2020-3", "code": "CSI676", "fileId": file_id}]
    monkeypatch.setattr(listings.sources, "fetch_file", lambda *a, **k: pytest.fail("must not re-download"))
    assert listings.save_all(store2, fetcher, [items[1]], fill_only=True) == {"saved": 1, "exists": 0, "skipped": 0}
    assert sorted(code for _, code, *_ in store2.saved) == ["CSI676", "STAT656"]
    assert store2.saved[1][3] == file_id
    assert store2.texts[file_id]["codes"] == ["CSI676", "STAT656"]
