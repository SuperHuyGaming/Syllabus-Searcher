"""Reads files found by name and keeps only full syllabi of today's courses (oldsites.py, coscc.py).

A file called "AVT685.doc" says which course it is about, not what it holds. Two things go wrong:

- Course proposals are an approval form with a syllabus attached, or with nothing attached. The form
  alone says "Attach Syllabus", names the course and lists prerequisites, which is enough for a
  keyword count, so is_full_syllabus (forms.py) asks for the parts only a real syllabus has.
- Old files keep old course numbers, and GMU has reused some, so fits_title compares the text
  around the course number with the course's title in today's catalog.

verified() reads each missing course's files, best first, until one passes. Every verdict is kept in
MongoDB ("listing_pages"), so a file is read once.
"""

import logging
import math
import re
import time
import unicodedata
from dataclasses import dataclass

from . import docx
from .discover import instructor_in_text, section_in_text
from .forms import MIN_PARTS, after_form, form_course, is_full_syllabus, parts_in, without_form
from .listings import Listed
from .parse import Row, Term, parse_term
from .search import UNKNOWN_TERM, _should_skip_course
from .store import detect_content_type
from .text import extract_text
from .wayback import OLDEST

log = logging.getLogger("scraper")

READS_PER_RUN = 400  # under two hours when the archive takes 15 seconds a file
TRIES_PER_COURSE = 4  # files read for one course in one run
DRY_READS = 8  # without a database there are no missing courses to aim at, so only a few are read
FAILURES_IN_A_ROW = 5  # then the site may be down (outage)
OUTAGE_WAITS = (60, 180, 300)  # seconds before asking a site again; after that, the rest waits for the next run
GIVE_UP_AFTER = 3  # runs in which a file didn't answer; then it counts as gone
TEXT_HEAD = 8000
# One more when files refused so far could pass: each is then read once more.
RULES = 3

TITLE_STOP = {"with", "from", "into", "introduction", "intro", "advanced", "topics", "special", "selected",
              "seminar", "course", "university"}
# Language courses can have their whole syllabus, title included, in the language they teach.
LANGUAGES = ("ARAB", "CHIN", "FREN", "GERM", "GREE", "HEBR", "ITAL", "JAPA", "KORE", "LATN", "PERS", "PORT", "RUSS",
             "SPAN", "TURK")
ENGLISH = re.compile(r"\b(?:the|and|of|to|will|you|your|is|are)\b")
# Titles are in English, but some Spanish courses have their syllabus in Spanish. The first letters of the words
# that differ, without accents; most others start the same ("literature", "literatura").
IN_SPANISH = {"analy": "analis", "spani": "espan", "spain": "espan|peninsular", "hispa": "hispan", "early": "barroco|renacimiento",
              "prose": "prosa|narrativa|novela", "drama": "drama|teatro", "medie": "medioev"}
NEAR = 250  # characters around the course number where its title should be
# "Instructor: Adjunct Professor" on a proposal is a job, not a person.
NOT_A_PERSON = re.compile(r"\b(?:professor|adjunct|faculty|instructor|lecturer|varies|various|multiple)\b", re.I)
# Cross-listed syllabus headings: "GEOL/CHEM 658", "CS 465 / ECE 446", "BIOL 465/565".
CROSS_SHARED_NUM = re.compile(
    r"(?<![A-Za-z])([A-Za-z]{2,5}(?:\s*/\s*[A-Za-z]{2,5})+)[\s\-]*(\d{3}(?:\s*/\s*\d{3})*)(?!\d)"
)
CROSS_PAIRED = re.compile(
    r"(?<![A-Za-z])([A-Za-z]{2,5}[\s\-]*\d{3}(?:-[A-Za-z0-9]{1,4})?"
    r"(?:\s*/\s*(?:[A-Za-z]{2,5}[\s\-]*)?\d{3}(?:-[A-Za-z0-9]{1,4})?)+)(?!\d)"
)


@dataclass
class Candidate:
    code: str  # "PUBP860"
    url: str  # the file's own address; its verdict is kept under it
    href: str  # where to download it (the archive's copy for dead sites)
    timestamp: str = None
    term: Term = None  # when the address names it
    rank: tuple = ()  # the highest is read first
    parts: int = MIN_PARTS  # PARTS it must have
    need_subject: bool = True  # False only in single-subject folders (oldsites Folder.subject)


def _names_course(code, text):
    """True when lowercased `text` names `code` with its subject: "ART 101", "ART-101", "ART101",
    "ART/AVT 101", "AVT/ART 101", or "ART 100/101"."""
    match = re.match(r"^([A-Za-z]+)(\d+[A-Za-z]?)$", code)
    if not match:
        return False
    subj, num = match.groups()
    subj = "(?:span|español|espanol)" if subj == "SPAN" else re.escape(subj.lower())
    pattern = (
        rf"(?<![a-z]){subj}"
        rf"(?:\s*/\s*[a-z]{{2,5}})*"
        rf"[\s\-]*"
        rf"(?:\d{{3}}(?:-[a-z0-9]{{1,4}})?\s*/\s*)*"
        rf"{re.escape(num.lower())}(?!\d)"
    )
    return re.search(pattern, text) is not None


def _cross_listed(text, a, b):
    """True when `text` pairs `a` and `b` in a cross-listed heading ("GEOL/CHEM 658", "CS 465 / ECE 446")."""
    pair = {a.upper(), b.upper()}
    for subjects, numbers in CROSS_SHARED_NUM.findall(text):
        subjs = [s.strip().upper() for s in subjects.split("/")]
        nums = [n.strip() for n in numbers.split("/")]
        if pair <= {f"{s}{n}" for s in subjs for n in nums}:
            return True
    for group in CROSS_PAIRED.findall(text):
        codes, last_subj = set(), ""
        for part in group.split("/"):
            m = re.match(r"\s*([A-Za-z]{2,5})?[\s\-]*(\d{3})", part)
            if not m:
                continue
            last_subj = (m.group(1) or last_subj).upper()
            if last_subj:
                codes.add(f"{last_subj}{m.group(2)}")
        if pair <= codes:
            return True
    return False


def fits_form(code, text):
    """True unless `text` is an approval form for a different course and the attached syllabus
    isn't headed as cross-listed with `code`."""
    owner = form_course(text)
    if owner in (None, code):
        return True
    # The form itself also lists prerequisites, corequisites and equivalent courses.
    return _cross_listed(after_form(text)[:TEXT_HEAD], owner, code)


def fits_title(code, title, text, need_subject=True, changes_topic=False):
    """True when the text names the course's number with most of the words of its current title nearby.
    When the course has another topic each term or its title has no usable words, the subject must appear with the number
    (except in single-subject folders like oldsites Folder.subject, where the number is enough)."""
    text = (text or "")[:TEXT_HEAD].lower()
    number = re.search(r"\d+", code).group()
    spots = [m.start() for m in re.finditer(rf"(?<!\d){number}(?!\d)", text)]
    if not spots:
        return False
    spanish = code.startswith("SPAN")
    words = {w[:5] for w in re.findall(r"[a-z]{4,}", (title or "").lower()) if w not in TITLE_STOP}
    if changes_topic or not words or re.search(r"\btopics\b", title or "", re.I):
        return True if not need_subject else _names_course(code, text)
    if code.startswith(LANGUAGES) and _names_course(code, text[:400]) and not in_english(text):
        return True
    need = math.ceil(len(words) * 0.6)
    # The title often stands alone at the top, with the number further down.
    if spanish:
        words = {f"{w}|{IN_SPANISH[w]}" if w in IN_SPANISH else w for w in words}
    words = {r"lab(?:s|ora|\b)" if w == "labor" else w for w in words}
    for near in [text[:400], *(text[max(0, at - NEAR): at + NEAR] for at in spots)]:
        if spanish:
            near += " " + without_accents(near)
        if sum(1 for w in words if re.search(rf"\b(?:{w})", near)) >= need:
            return True
    return False


def in_english(text):
    """False for a text in another language: about a quarter of the words of an English one are this short list."""
    words = len(re.findall(r"\w+", text))
    return words < 60 or len(ENGLISH.findall(text)) / words > 0.05


def without_accents(text):
    return "".join(ch for ch in unicodedata.normalize("NFD", text) if not unicodedata.combining(ch))


def display(code):
    return re.sub(r"^([A-Z]+)", r"\1 ", code)


def wanted_codes(cache):
    """Codes ("ME151") of the missing courses that could have a syllabus (no theses, internships, ...).
    None without a database: any course will do then."""
    if cache is None or not hasattr(cache, "missing_courses"):
        return None
    return {code.replace(" ", "") for code in cache.missing_courses()
            if not _should_skip_course(code, cache.course_title(code.replace(" ", "")) or "")}


def instructors_in(text):
    names = [name for name in instructor_in_text(text) if not NOT_A_PERSON.search(name)]
    return names or ["Staff"]


def refusal(candidate, title, text, changes_topic=False):
    """Why `text` is not the full syllabus of the candidate's course, in a few words; "" when it is."""
    if not text.strip():
        return "no text"
    outside = without_form(text)
    if not is_full_syllabus(outside, candidate.parts):
        found = parts_in(outside)
        return f"{len(found)} of {candidate.parts} syllabus parts" + (f" ({', '.join(found)})" if found else "")
    if not fits_form(candidate.code, text):
        return f"a form for {form_course(text)}"
    if not fits_title(candidate.code, title, text, need_subject=candidate.need_subject, changes_topic=changes_topic):
        return "not about today's course"
    return ""


def check(fetcher, candidate, title, changes_topic=False):
    """(answered, Row or None) for one file. The download is kept in fetcher.memo for saving it."""
    res = fetcher.get(candidate.href, retries=2)
    if res is None or not res.content:
        return False, None
    data = docx.to_html(res.content) if docx.is_docx(res.content) else res.content
    header = (getattr(res, "headers", None) or {}).get("Content-Type")
    content_type = detect_content_type(data, candidate.url, header_content_type=header)
    text = extract_text(data, content_type) if content_type else ""
    why_not = refusal(candidate, title, text, changes_topic)
    if why_not:
        log.info("Not kept %s %s: %s", candidate.code, candidate.url, why_not)
        return True, None
    if hasattr(fetcher, "remember"):
        fetcher.remember(candidate.href, res)
    # A form names the term the course starts, which isn't always the one its syllabus is for.
    spanish = candidate.code.startswith("SPAN")
    term = (candidate.term or parse_term(after_form(text)[:TEXT_HEAD], spanish) or parse_term(text[:TEXT_HEAD], spanish)
            or UNKNOWN_TERM)
    return True, Row(codes=[candidate.code], section=section_in_text(text), title="",
                     instructors=instructors_in(text), href=candidate.href, term=term)


def _to_doc(row):
    if row is None:
        return {"syllabus": False, "rules": RULES}
    known = row.term is not UNKNOWN_TERM
    return {"syllabus": True, "codes": row.codes, "section": row.section, "instructors": row.instructors,
            "href": row.href, "season": row.term.season if known else None, "year": row.term.year if known else None}


def _from_doc(doc):
    if not doc.get("syllabus"):
        return None
    term = Term(doc["season"], doc["year"]) if doc.get("season") else UNKNOWN_TERM
    return Row(codes=doc["codes"], section=doc["section"], title="", instructors=doc["instructors"],
               href=doc["href"], term=term)


def outage(fetcher, href, waits):
    """Asks for a file that was read before: "" when it answers, "over" when it does after a wait, "on" when it
    never does. Uses up `waits`, so all the waiting in one run has an end."""
    # The fragment isn't sent, but keeps the request from being answered by, or using up, the copy in fetcher.memo.
    again = f"{href}#again"
    if fetcher.get(again, retries=1) is not None:
        return ""
    while waits:
        time.sleep(waits.pop(0))
        if fetcher.get(again, retries=1) is not None:
            return "over"
    return "on"


def verified(fetcher, name, candidates, cache=None, reads_per_run=READS_PER_RUN):
    """Listed rows, at most one per course: the best-ranked file of each that passes both checks.
    Courses with the best files come first, so a run's budget goes to real syllabi before proposals."""
    by_course = {}
    for candidate in candidates:
        by_course.setdefault(candidate.code, []).append(candidate)
    budget = reads_per_run if cache is not None else min(reads_per_run, DRY_READS)
    read = found = 0
    waiting = set()
    # Files that didn't answer since one last did. They count as "unanswered" only once the site is known to be
    # up, so an outage never counts against them.
    failed, works, down, waits = {}, None, False, list(OUTAGE_WAITS)

    def count_failed():
        for key, times in failed.items():
            if cache is not None:
                cache.save_listing_page(key, {"unanswered": times})
        failed.clear()

    for code, files in sorted(by_course.items(), key=lambda kv: max(c.rank for c in kv[1]), reverse=True):
        title = cache.course_title(code) if cache is not None and hasattr(cache, "course_title") else ""
        changes_topic = bool(cache is not None and hasattr(cache, "is_special_topics") and cache.is_special_topics(code))
        tries = 0
        for candidate in sorted(files, key=lambda c: c.rank, reverse=True):
            key = f"{name}:file:{candidate.url}#{code}"
            doc = cache.listing_page(key) if cache is not None else None
            if doc is not None and doc.get("syllabus") is False and doc.get("rules", 1) < RULES:
                doc = None
            unanswered = (doc or {}).get("unanswered", 0)
            if doc is None or 0 < unanswered < GIVE_UP_AFTER:
                if read >= budget or tries >= TRIES_PER_COURSE or down:
                    waiting.add(code)
                    break
                read += 1
                tries += 1
                answered, row = check(fetcher, candidate, title, changes_topic)
                if not answered:
                    failed[key] = unanswered + 1
                    if len(failed) >= FAILURES_IN_A_ROW:
                        # Without a file that ever answered there is nothing to ask for. Then they do count, or
                        # the same five would stop every run.
                        trouble = outage(fetcher, works, waits) if works else "on"
                        down = trouble == "on"
                        if trouble and works:
                            failed.clear()
                        else:
                            count_failed()
                    continue
                works = candidate.href
                count_failed()
                if cache is not None:
                    cache.save_listing_page(key, _to_doc(row))
            else:
                row = _from_doc(doc)
            if row is None or (row.term is not UNKNOWN_TERM and row.term.key < OLDEST.key):
                continue
            row.source = f"gmu-{name}"
            found += 1
            yield Listed(row, candidate.timestamp)
            break
    if failed and not down and (not works or not outage(fetcher, works, [])):
        count_failed()
    if down:
        log.warning("%s: %d files in a row didn't answer; the rest waits for the next run", name, FAILURES_IN_A_ROW)
    log.info("%s: %d courses have files, %d files read this run, %d full syllabi, %d courses wait for the next run",
             name, len(by_course), read, found, len(waiting))
