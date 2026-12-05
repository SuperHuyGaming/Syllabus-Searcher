from syllabus_scraper.store import named_instructors

GT = {"source": "gatech-library"}
APPH = ("APPH 1050 Cardio Conditioning Activity Syllabus Spring 2027 Instructor Information "
        "Instructor: Becky James Email: rjames33@gatech.edu General Course Information")


def test_georgia_tech_staff_takes_the_instructor_named_in_the_syllabus():
    assert named_instructors(GT, ["Staff"], APPH) == ["James, Becky"]


def test_keeps_staff_when_the_syllabus_names_no_one():
    assert named_instructors(GT, ["Staff"], "Course syllabus. Grading: exams 50%.") == ["Staff"]


def test_only_far_down_mentions_do_not_count():
    text = "x " * 4000 + "Instructor: Becky James"
    assert named_instructors(GT, ["Staff"], text) == ["Staff"]


def test_other_sources_keep_their_listed_staff():
    assert named_instructors({"source": "gmu-schedule"}, ["Staff"], APPH) == ["Staff"]


def test_short_listed_names_still_get_the_full_name():
    assert named_instructors({"source": "gmu-schedule"}, ["James, B"], APPH) == ["James, Becky"]
