import pytest

from syllabus_scraper.names import full_name, instructor_in, last_first, needs_full_name


def test_fills_in_a_first_name_from_an_initial():
    text = "CS 584 Data Mining Instructor: Ziwei Zhu Email: zzhu20@gmu.edu"
    assert full_name("Zhu, Z", text) == "Zhu, Ziwei"


def test_bare_surname_picks_up_a_second_surname_glued_to_the_email():
    text = ("Instructors: Instructor Name Email Office Prof. David I. Gonzalez Samudiodgonza10@gmu.eduBuchanan Hall "
            "D215F Dr. Brian Hrolenok hrolenok@gmu.edu")
    assert full_name("Gonzalez", text) == "Gonzalez Samudio, David"
    assert full_name("Hrolenok", text) == "Hrolenok, Brian"


def test_initial_must_match():
    assert full_name("Chen, S", "Professor Jim Chen teaches this") is None
    assert full_name("Chen, J", "Professor Jim Chen teaches this") == "Chen, Jim"


def test_ignores_words_that_are_not_names():
    assert full_name("Plaku, E", "Erion Plaku Contents 1 Overview") == "Plaku, Erion"
    assert full_name("Kamranfar", "Office Hours Kamranfar Dates TBD. Instructor: Parastoo Kamranfar") == "Kamranfar, Parastoo"


def test_returns_none_when_the_name_is_not_spelled_out():
    assert full_name("Yin", "Lectures are on Tuesdays") is None
    assert full_name("Yin", "Office: ENGR 4300 Yin") is None


def test_which_names_need_a_first_name():
    assert needs_full_name("Zhu, Z")
    assert needs_full_name("Gonzalez")
    assert not needs_full_name("Zhu, Ziwei")
    assert not needs_full_name("All Instructors")


def test_listing_without_accents_matches_accented_name():
    text = "Sections: DL1, DL2 Instructor: Ana Loreto González Hernández Email: loreto@gmu.edu"
    assert full_name("Gonzalez", text) == "González Hernández, Ana"
    assert full_name("González, A", text) == "González, Ana"


def test_words_after_a_bare_surname_are_not_a_second_surname():
    # Real production names that came out wrong: the word after the surname isn't a surname.
    assert full_name("Lukyanenko", "Instructor: Anton Lukyanenko Thursdays 2-3pm, Exploratory Hall") == "Lukyanenko, Anton"
    assert full_name("Sauer", "Professor Karen Sauer Planetary Lab, room 3301") == "Sauer, Karen"
    assert full_name("Wood", "Instructor: Thomas Wood Backup instructor: Jane Roe") == "Wood, Thomas"
    assert full_name("Summers", "Instructor: Michael Summers Tentative schedule below") == "Summers, Michael"
    assert full_name("Plavchan", "Dr. Peter Plavchan Cell: 703-555-0100") == "Plavchan, Peter"


def test_a_double_surname_still_counts_when_it_repeats():
    text = "Instructor: Maria Garcia Lopez teaches section 001. Questions go to Maria Garcia Lopez by appointment."
    assert full_name("Garcia", text) == "Garcia Lopez, Maria"


@pytest.mark.parametrize("text, name", [
    ("Instructor: Dr. Maria de la Cruz Office Hours: Tue", "de la Cruz, Maria"),
    ("Instructor: Mary Del Popolo Office: 210", "Del Popolo, Mary"),
    ("Professor: Jan van der Berg", "van der Berg, Jan"),
    ("Instructor: Dr. Elena García", "García, Elena"),
    ("Instructor: Dr. J. R. Smith Email", "Smith, J. R."),
    ("Instructor: Professor Jane Smith", "Smith, Jane"),
    ("Instructor: Karl K. Zhang", "Zhang, Karl K."),
    ("Instructor: Linh Le Office", "Le, Linh"),
    ("Instructor: Mary Lou Smith Office", "Smith, Mary Lou"),
    ("Instructor: Mary Lou (Tuesdays)", "Lou, Mary"),
    ("Instructor: Office Hours: Tue 2-4", None),
    ("Instructor: Associate Prof", None),
    ("no names here", None),
    # Blank templates and stand-ins.
    ("Instructor: Preferred Pronouns: He, Him, His Email:", None),
    ("Instructor: Teaching Students, M.A. You may refer to me as Prof. Students.", None),
    ("Instructor: Counseling Professional Pronouns: she/hers", None),
])
def test_the_name_after_instructor(text, name):
    assert instructor_in(text) == name


@pytest.mark.parametrize("name, listed", [
    ("Jan van der Berg", "van der Berg, Jan"), ("Robert Smith Jr.", "Smith, Robert"), ("Ann B. Lee", "Lee, Ann B."),
    ("Perry", "Perry"), ("Van Tran", "Tran, Van"),
])
def test_last_first(name, listed):
    assert last_first(name) == listed


@pytest.mark.parametrize("listed, text, full", [
    ("van der Berg, J", "Prof. Jan van der Berg", "van der Berg, Jan"),
    ("Berg, J", "Prof. Jan van der Berg", "van der Berg, Jan"),
    ("Smith, J", "Prof. J. Robert Smith", "Smith, J. Robert"),
    ("Smith, D", "Dr. D'Angelo Smith", "Smith, D'Angelo"),
    ("Smith, M", "Prof. McKenzie Smith", "Smith, McKenzie"),
    ("Chen, G", "Prof. George Chen", "Chen, George"),
    ("Smith, G", "George Mason University Smith Hall", None),
])
def test_less_common_first_names_and_surnames(listed, text, full):
    assert full_name(listed, text) == full
