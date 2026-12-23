"""Course approval forms: search and discover refuse one with nothing attached (forms.py), and
--form-report lists the ones already published, reading only (formreport.py)."""

import pytest

import scrape
from syllabus_scraper import discover, formreport, forms, search
from syllabus_scraper.text import MAX_CHARS
from tests.test_fullcheck import FORM, SYLLABUS

# Cut from real files. The old Graduate Council form, whose text says "syllabus" several times.
COUNCIL = """George Mason University - Graduate Council Graduate Course Approval Form All courses numbered 500 or
above must be submitted to the Graduate Council. For a new course, please attach a copy of the syllabus and catalog
description. Department/Unit: CVPA Course Subject/Number: MUSI 625 Course Title: PMI Brass Effective Term: Fall 2007
Schedule Type Code(s): 1. STU Prerequisite: Audition. Course Description. Provost Office Signature:____ """
# The brief syllabus attached to it: real, though it has only two of the parts a full one has.
BRIEF = """MUSI 625 PMI BRASS Sample Syllabus Office Hours as posted. Course Description Private instruction in brass
performance. Course Outline Lessons will be scheduled each week. Grading The semester grade is a combination of the
weekly lesson grade (60%) and the jury grade (40%)."""
# What a syllabus for a seminar or a reading course adds to the form: only one of those parts.
SEMINAR = """COS 391 Returning Learning Assistant Seminar Spring 2023. Format: asynchronous, no set meeting time.
Written reflections: two are required, due February 3 and April 14. Disability support: contact the Office of
Disability Services."""
# Real course outline without the form around it.
SKETCH = """BIOL 302 Course description: biology of cancer. Prerequisite: BIOL 213. Textbook: Weinberg. Grading: two
exams. The Graduate Council approved this course."""


def html(text):
    return f"<html><body>{text}</body></html>".encode()


# ---------- the check ----------

def test_a_form_with_nothing_attached_is_refused():
    for form in (FORM, COUNCIL):
        assert forms.looks_like_form(form)
        assert forms.is_bare_form(form)
        assert not search.is_syllabus_text(form)
        assert not discover.looks_like_syllabus(form)


def test_a_form_with_a_syllabus_attached_is_kept_even_a_brief_one():
    for text in (FORM + SYLLABUS, COUNCIL + BRIEF, FORM + SEMINAR):
        assert forms.looks_like_form(text)
        assert not forms.is_bare_form(text)
        assert search.is_syllabus_text(text)
        assert discover.looks_like_syllabus(text)


def test_short_real_syllabi_are_not_newly_refused():
    """Without the wording of a form, the number of parts doesn't matter; one phrase is not enough."""
    for text in (SKETCH, "Prerequisite: DANC 150. Attendance is required.",
                 "Grading and attendance. This course was approved by the Curriculum Committee."):
        assert not forms.looks_like_form(text)
        assert search.is_syllabus_text(text)
    assert not forms.is_bare_form("") and not forms.is_bare_form(None)


def test_form_wording_is_found_when_the_pdf_lost_its_ligatures():
    lost = "Course Change Request In Workﬂow 1. BIOL Representative A ach Syllabus Eﬀec ve Term: Fall 2020"
    assert forms.looks_like_form(lost)
    assert forms.looks_like_form("In Work ow 1. BIOL Representative Approval Path")


@pytest.mark.parametrize("extra", [
    "Instructional Mode: 50% synchronous online, 25% asynchronous online, 25% in person. Required textbook: none.",
    "Justification: student attendance is tracked for accreditation. Contact the disability office.",
])
def test_what_the_form_itself_says_is_not_a_syllabus(extra):
    form = f"Course Change Request In Workflow Viewing: CHEM 446 : Chemistry {extra} Attach Syllabus Key: 4821"
    assert forms.is_bare_form(form)
    assert not forms.is_bare_form(form + SYLLABUS)


def test_the_old_council_form_names_its_course():
    assert forms.form_course(COUNCIL) == "MUSI625"
    assert forms.is_full_syllabus(forms.without_form(COUNCIL + BRIEF))


@pytest.mark.parametrize("part, text", [
    ("schedule", "Module 1 Cells Module 2 Tissue Module 3 Organs"),
    ("schedule", "August 26, 2024 Intro. September 2, 2024 Lines. September 9, 2024 Tone. September 16, 2024 Form. "
                 "September 23, 2024 Color. September 30, 2024 Critique"),
    ("schedule", "1/22/2025 Intro 1/29/2025 Torts 2/5/2025 Duty 2/12/2025 Breach 2/19/2025 Harm 2/26/2025 Review"),
    ("grading", "Midterm 40%, Final 60%"),
    ("grading", "80% paper and 20% class participation"),
    ("grading", "Evaluación: participación, tarea, dos exámenes"),
    ("readings", "Casebook: Dukeminier, Property"),
    ("readings", "Materials list: charcoal, newsprint"),
    ("office hours", "Student hours: Mondays at noon"),
])
def test_other_ways_real_syllabi_say_it(part, text):
    assert part in forms.parts_in(text)


@pytest.mark.parametrize("text", [
    "Approved Feb 7, 2019 by A. Lee, Feb 9, 2019 by B. Kim, Mar 1, 2019 by C. Diaz, Mar 4, 2019 by D. Roy, "
    "Apr 2, 2019 by E. Fox, Apr 9, 2019 by F. Ito",
    "Edited 10/05/2020 2:48 pm, 10/06/2020 1:00 pm, 10/07/2020 9:10 am, 10/08/2020 9:11 am, 10/09/2020 8:00 am, "
    "10/12/2020 at 9:30 am",
    "Delivery: 50% synchronous online, 50% asynchronous online",
])
def test_an_approval_log_is_not_a_schedule_or_a_grade(text):
    assert forms.parts_in(text) == []


def test_search_refuses_a_bare_form_and_keeps_one_with_a_syllabus():
    url = "https://coscc.science.gmu.edu/wp-content/uploads/BIOL326.html"
    assert search.verify_syllabus(html(FORM), url, "BIOL326") is None
    assert search.verify_syllabus(html(FORM + SYLLABUS), url, "BIOL326")


# Real forms: each names its course once and other courses in its lists.
@pytest.mark.parametrize("own, other, form", [
    ("CHEM446", "CHEM331", "Course Change Request Viewing: CHEM 446 : Bioinorganic Chemistry Corequisite: CHEM 331 and CHEM 336. "),
    ("GEOL458", "CHEM458", "Subject Code: GEOL - Geology Course Number: 458 Equivalent Courses: CHEM 458. Why: GEOL 458 is not taught. "),
    ("EVPP684", "EVPP682", "Course Deactivation Proposal Viewing: EVPP 684 : Capstone Recommended Prerequisite(s): EVPP 682 or CONF 682. "),
])
def test_search_takes_a_form_only_for_the_course_it_is_about(own, other, form):
    url = "https://coscc.science.gmu.edu/files/form.pdf"
    data = html(form + SYLLABUS)
    assert search.verify_syllabus(data, url, own)
    assert search.verify_syllabus(data, url, other) is None


def test_search_still_takes_a_cross_listed_syllabus_for_both_courses():
    data = html("CS 465 / ECE 446 Computer Architecture. Prerequisite: CS 367. " + SYLLABUS)
    for code in ("CS465", "ECE446"):
        assert search.verify_syllabus(data, "https://cs.gmu.edu/a.html", code), code


def test_discover_refuses_a_bare_form_and_keeps_one_with_a_syllabus():
    url = "https://provost.gmu.edu/council/courses/MUSI625.html"

    class Fetcher:
        def __init__(self, text):
            self.text = text

        def get(self, href, retries=1):
            return type("Res", (), {"content": html(self.text), "headers": {"Content-Type": "text/html"}})()

    assert discover.classify(Fetcher(COUNCIL), url, None, lambda code: True)[1] is None
    assert discover.classify(Fetcher(COUNCIL + BRIEF), url, None, lambda code: True)[1].codes == ["MUSI625"]


# ---------- the report ----------

class ReadOnly:
    """Any call other than the reads its subclass has fails the test."""

    def __getattr__(self, name):
        raise AssertionError(f"the report called {type(self).__name__}.{name}")


class Texts(ReadOnly):
    def __init__(self, docs):
        self.docs = docs

    def find(self, query, projection):
        assert query == {}
        return iter([{"_id": key, "codes": codes, "text": text} for key, (codes, text) in self.docs.items()])


class Table(ReadOnly):
    def __init__(self, offerings):
        self.offerings = offerings
        self.queried = []

    def query(self, *, KeyConditionExpression, ReturnConsumedCapacity, ExclusiveStartKey=None):
        pk = KeyConditionExpression.get_expression()["values"][0].get_expression()["values"][1]
        assert ReturnConsumedCapacity == "TOTAL"
        self.queried.append(pk)
        items = [o for o in self.offerings if o["PK"] == pk]
        start = 0 if ExclusiveStartKey is None else ExclusiveStartKey["at"]
        page = {"Items": items[start:start + 1], "ConsumedCapacity": {"CapacityUnits": 1.5}}
        if start + 1 < len(items):
            page["LastEvaluatedKey"] = {"at": start + 1}
        return page


def offering(code, file_id, term="Fall 2020", section="001"):
    return {"PK": f"COURSE#{code}", "SK": f"TERM#x#SEC#{section}#{file_id}", "code": code, "termLabel": term,
            "section": section, "fileId": file_id, "sourceUrl": f"https://x.gmu.edu/{file_id}.pdf"}


DOCS = {
    "form1": (["BIOL326"], FORM),  # its course's only syllabus
    "form2": (["CHEM332", "PHYS332"], COUNCIL),  # CHEM332 has a real one too; PHYS332's other file is a scan
    "gone": (["MATH100"], FORM),  # saved text whose listing was removed
    "brief": (["MUSI625"], COUNCIL + SEMINAR),
    "real": (["CHEM332"], SYLLABUS),
    "scan": (["PHYS332"], ""),
    "long": (["BIOL999"], (FORM + " x" * MAX_CHARS)[:MAX_CHARS]),
}
OFFERINGS = [
    offering("BIOL326", "form1"),
    offering("CHEM332", "form2", section="N/A"), offering("CHEM332", "real"),
    offering("PHYS332", "form2"), offering("PHYS332", "scan"),
    offering("MUSI625", "brief"), offering("BIOL999", "long", term="Spring\n::warning::2021"),
]


def test_report_lists_published_forms_and_only_reads():
    table, waits = Table(OFFERINGS), []
    lines = formreport.report(Texts(DOCS), table, sleep=waits.append)
    listed = [line for line in lines if "https://" in line]
    assert [line.split(" | ")[0] for line in listed] == ["BIOL 326", "BIOL 999", "CHEM 332", "PHYS 332"]
    assert listed[0].split(" | ")[1:5] == ["Fall 2020", "001", "https://x.gmu.edu/form1.pdf", "only syllabus: yes"]
    assert "text cut short" in listed[1] and "text cut short" not in listed[0]
    assert "only syllabus: no" in listed[2] and "can't be read" not in listed[2]
    assert "only syllabus: no, but the others can't be read" in listed[3]
    text = "\n".join(lines)
    assert "7 saved texts" in text and "1 of them empty" in text and "1 cut at 60,000 characters" in text
    assert "5 look like an approval form" in text and "4 with no syllabus found" in text
    assert "1 with a syllabus attached (1 of them with only one part of a syllabus: not listed" in text
    assert "4 listings of 4 courses" in text and "only thing listed for 2 courses" in text
    assert "1 no longer listed" in text
    # Only the flagged courses are read, slowly: the table gives 10 reads a second to the whole site.
    assert set(table.queried) == {"COURSE#BIOL326", "COURSE#BIOL999", "COURSE#CHEM332", "COURSE#PHYS332",
                                  "COURSE#MATH100"}
    assert len(waits) == len(table.queried) and min(waits) >= 1.5 / formreport.READS_PER_SECOND


def test_report_says_how_it_can_be_wrong_before_the_list():
    lines = formreport.report(Texts(DOCS), Table(OFFERINGS), sleep=lambda s: None)
    before = "\n".join(lines[:next(i for i, line in enumerate(lines) if "https://" in line)])
    for warning in ("Open each file before removing it", "60,000", "scan", "brief syllabus", "--remove-url"):
        assert warning in before


def test_report_never_prints_syllabus_text_and_keeps_each_entry_on_one_line():
    """GitHub runs a log line that starts with "::" as a command."""
    lines = formreport.report(Texts(DOCS), Table(OFFERINGS), sleep=lambda s: None)
    assert all("\n" not in line and not line.startswith("::") for line in lines)
    assert not any("Animal Physiology" in line or "PMI" in line for line in lines)


def test_report_with_nothing_to_list_reads_no_course():
    table = Table(OFFERINGS)
    lines = formreport.report(Texts({"real": DOCS["real"]}), table, sleep=lambda s: None)
    assert table.queried == [] and not any("https://" in line for line in lines)


@pytest.fixture
def no_store(monkeypatch):
    def fail(*args, **kwargs):
        raise AssertionError("the report must not open the writable store or download anything")

    monkeypatch.setattr(scrape, "load_dotenv", lambda: None)
    monkeypatch.setattr(scrape, "Store", fail)
    monkeypatch.setattr(scrape.sources, "Fetcher", fail)


def test_form_report_option_prints_and_stops(monkeypatch, capsys, no_store):
    class Db(ReadOnly):
        def __getitem__(self, name):
            assert name == "syllabus_text"
            return Texts(DOCS)

    monkeypatch.setattr(scrape, "cluster_db", lambda cluster: Db())
    monkeypatch.setattr(scrape, "catalog_table", lambda: Table(OFFERINGS))
    monkeypatch.setattr(formreport.time, "sleep", lambda s: None)
    assert scrape.main(["--form-report"]) == 0
    assert "https://x.gmu.edu/form1.pdf" in capsys.readouterr().out


def test_form_report_errors_never_show_the_server(monkeypatch, caplog, capsys, no_store):
    def broken(cluster):
        raise RuntimeError("mongodb+srv://user:secret@cluster0.example.net")

    monkeypatch.setattr(scrape, "cluster_db", broken)
    assert scrape.main(["--form-report"]) == 1
    printed = caplog.text + "".join(capsys.readouterr())
    assert "RuntimeError" in printed and "example.net" not in printed and "secret" not in printed
