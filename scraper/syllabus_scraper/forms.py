"""Tells a course approval form from a syllabus.

New and changed courses go through the College of Science's Curriculum Committee and the Graduate
Council on a form, and some of those files are public. Many have the course's syllabus attached; the
rest are only the form, which says "Attach Syllabus", "Prerequisite" and "Schedule Type", enough for
a keyword count to take it for a syllabus.
"""

import re

MONTH = "jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec"
# Parts of a syllabus that an approval form doesn't have. The form has its own percentages ("100% face-to-face")
# and dates ("12/21/18 4:27 am"), which don't count.
# Some Spanish courses have their syllabus in Spanish.
# "Midterm 40%", "40% midterm".
ASSESSED = (r"(?:mid-?term|final|exam|quiz|paper|essay|project|presentation|participation|homework|assignment|jury"
            r"|performance|portfolio|lab|lesson|grade|discussion|attendance)")
WEIGHT = rf"(?:\b{ASSESSED}\w*[^%.]{{0,40}}?\b\d{{1,3}}\s?%|\b\d{{1,3}}\s?%\W{{0,3}}(?:of |for |the |your |class ){{0,3}}{ASSESSED})"
FULL_DATE = rf"\b(?:{MONTH})[a-z]*\.? \d{{1,2}},? \d{{4}}\b|(?<![/\d])\d{{1,2}}/\d{{1,2}}/20\d\d\b"
PARTS = {
    "office hours": r"\b(?:office|student|consultation|drop-?in) hours?\b|horas? de (?:oficina|consulta)|\bcita previa",
    "grading": r"grading (?:scale|policy|criteria|system|breakdown)|grade distribution|final grades?\b|\bnota final|\bevaluaci[oó]n\b"
               r"|\d\s?% of (?:the |your )?(?:final |total |course |overall )?grade|requirements (?:and|&) grading"
               r"|(?:\d{1,3}\s?%(?!\s*(?:electronic|face)).{0,200}?){3}|(?:\d{1,3}\s?(?:points|pts)\b.{0,200}?){3}"
               rf"|(?:{WEIGHT}.{{0,200}}?){{2}}",
    "readings": r"required (?:text|reading|book|material)|text ?books?\b|\breadings?\s*:|\bisbn|\blibros? de texto"
                r"|\bcase ?book|\bcourse ?pack|\blab(?:oratory)? manual|\bmaterials list|\breading list",
    "schedule": r"course outline|(?:class|course|weekly|tentative) (?:schedule|calendar)\b|(?:horario|calendario|programa|plan) (?:de clases?|del curso)\b|(?:\bweek\s*(?:\d+|one|two|three)\b.{0,1500}?){3}"
                r"|(?:\b(?:module|unit|lab|semana)\s*#?\d+\b.{0,1500}?){3}"
                r"|(?:\b(?:class|session|lecture)\s*#?\d+\b.{0,1500}?){4}"
                rf"|(?:\b(?:{MONTH})[a-z]*\.? \d{{1,2}}\b(?!,? \d{{4}}).{{0,600}}?){{6}}"
                r"|(?:(?<![/\d])\d{1,2}/\d{1,2}(?![/\d]).{0,300}?){6}"
                rf"|(?:(?:{FULL_DATE})(?!,?\s*(?:at\s*)?\d{{1,2}}:\d\d|,? by\b).{{0,300}}?){{6}}",
    "policies": r"honor (?:code|system)|academic integrity|plagiari|disabilit|attendance"
                r"|late (?:work|assignment|paper|submission)|\basistencia|c[oó]digo de honor",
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


# Where a form names the course it is for. Other codes on it are prerequisites and equivalent courses.
FORM_COURSE = re.compile(
    r"\bViewing:\s*(?P<a>[A-Z]{2,5})\s*(?P<b>\d{3})\b"
    r"|\bSubject Code:\s*(?P<c>[A-Z]{2,5})\b.{0,80}?\bCourse Number:\s*(?P<d>\d{3})\b"
    r"|\bCourse Subject/Number:\s*(?P<e>[A-Z]{2,5})\s*(?P<f>\d{3})\b",
    re.S,
)
ATTACH_SYLLABUS = re.compile(r"\ba(?:tt|\s)?\s?ach (?:a (?:copy of the )?)?syllabus", re.I)
FORM_KEY = re.compile(r"\bKey:\s*\d{2,6}\b")  # the last line of the course system's forms


def form_course(text):
    """The course an approval form says it is for ("CHEM446"), or None when the text has no such line."""
    match = FORM_COURSE.search(text or "")
    return "".join(part for part in match.groups() if part) if match else None


def after_form(text):
    """The text past an approval form's own fields, where its attached syllabus is; all of it without a form."""
    if not form_course(text):
        return text or ""
    return text[max(m.end() for pattern in (FORM_COURSE, ATTACH_SYLLABUS, FORM_KEY) for m in pattern.finditer(text)):]


def without_form(text):
    """The text around an approval form's own fields, which have percentages, a textbook and policies of their own."""
    form = FORM_COURSE.search(text or "")
    return f"{text[:form.start()]} {after_form(text)}" if form else text or ""


def parts_in(text):
    return [name for name, pattern in PARTS.items() if pattern.search(text or "")]


def is_full_syllabus(text, parts=MIN_PARTS):
    return len(parts_in(text)) >= parts


def looks_like_form(text):
    return sum(1 for pattern in FORM_WORDS if pattern.search(text or "")) >= MIN_FORM_WORDS


def is_bare_form(text):
    """True for an approval form with no syllabus attached: none of the PARTS at all, because the brief
    syllabus of a seminar or a reading course may have only one. Text without a form's wording never is,
    so a short syllabus isn't refused for being short."""
    return looks_like_form(text) and not is_full_syllabus(without_form(text), parts=1)
