"""Tells a course approval form from a syllabus.

New and changed courses go through the College of Science's Curriculum Committee and the Graduate
Council on a form, and some of those files are public. Many have the course's syllabus attached; the
rest are only the form, which says "Attach Syllabus", "Prerequisite" and "Schedule Type", enough for
a keyword count to take it for a syllabus.
"""

import re

# Parts of a syllabus that an approval form doesn't have. The form has its own percentages ("100% face-to-face")
# and dates ("12/21/18 4:27 am"), which don't count.
PARTS = {
    "office hours": r"office hours?",
    "grading": r"grading (?:scale|policy|criteria|system|breakdown)|grade distribution|final grades?\b"
               r"|(?:\d{1,3}\s?%(?!\s*(?:electronic|face)).{0,200}?){3}|(?:\d{1,3}\s?(?:points|pts)\b.{0,200}?){3}",
    "readings": r"required (?:text|reading|book|material)|text ?books?\b|\breadings?\s*:|\bisbn",
    "schedule": r"course outline|(?:class|course|weekly|tentative) (?:schedule|calendar)\b|(?:\bweek\s*(?:\d+|one|two|three)\b.{0,1500}?){3}"
                r"|(?:\b(?:class|session|lecture)\s*#?\d+\b.{0,1500}?){4}|(?:(?<![/\d])\d{1,2}/\d{1,2}(?![/\d]).{0,300}?){6}",
    "policies": r"honor (?:code|system)|academic integrity|plagiari|disabilit|attendance"
                r"|late (?:work|assignment|paper|submission)",
}
PARTS = {name: re.compile(pattern, re.I | re.S) for name, pattern in PARTS.items()}
MIN_PARTS = 3

# Wording of the forms themselves. PDFs from the course system lose their ligatures: "In Work ow", "A ach Syllabus".
FORM_WORDS = [re.compile(pattern, re.I) for pattern in (
    r"courseleaf/approve",
    r"course change request",
    r"new course proposal|course proposal form",
    r"\bin work(?:fl|\ufb02|\s)?\s?ow\b",
    r"approval path",
    r"approval history",
    r"course approval\s*(?:/\s*inventory\s*)?form",
    r"course coordination form",
    r"for approval of new courses",
    r"(?:create new|(?:inactivate|delete|modify) existing) course",
    r"(?:graduate|undergraduate) council",
    r"curriculum committee",
    r"\ba(?:tt|\s)?\s?ach (?:a (?:copy of the )?)?syllabus",
)]
MIN_FORM_WORDS = 2  # a syllabus may mention one: "approved by the Graduate Council"
# Of the PARTS, in the files looked at, a form alone had 0 and a form with a brief syllabus attached 2.
MIN_FORM_PARTS = 2


def is_full_syllabus(text, parts=MIN_PARTS):
    return sum(1 for pattern in PARTS.values() if pattern.search(text or "")) >= parts


def looks_like_form(text):
    return sum(1 for pattern in FORM_WORDS if pattern.search(text or "")) >= MIN_FORM_WORDS


def is_bare_form(text):
    """True for an approval form with no syllabus attached. Text without a form's wording never is,
    so a short syllabus isn't refused for being short."""
    return looks_like_form(text) and not is_full_syllabus(text, MIN_FORM_PARTS)
