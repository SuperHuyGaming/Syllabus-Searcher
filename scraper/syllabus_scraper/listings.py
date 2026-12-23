"""Shared download path for syllabi listed by department pages and folders (Math first, more later).

A source module yields Listed(row, timestamp): a parse.Row whose href is the exact file URL
from the listing (never a guessed one) and the Internet Archive capture to fall back to when
the live file is gone. Then:

1. choose() drops repeats (the same file, or the same course, term and section listed twice)
   and, outside KEEP_ALL subjects, keeps only the newest term's syllabus per course. The BIGGEST
   courses keep the newest one of up to PROFESSORS_KEPT professors, so students can compare them.
2. save_all() downloads each new file, keeps a copy in the storage pool (syllabus_scraper/pool.py),
   writes its offerings, its searchable text and a rule-based summary (syllabus_scraper/rules.py),
   and stops at the per-run limit or when storage is full. Files saved earlier are skipped, so a
   later run picks up where this one stopped.
"""

import logging
import re
import unicodedata
from dataclasses import dataclass, replace
from urllib.parse import unquote

from . import docx, rules, sources
from .parse import Row, Term
from .text import extract_text
from .topics import (
    extract_raw_text,
    extract_topic_from_listing,
    extract_topic_from_text,
    is_special_topics_course,
)

log = logging.getLogger("scraper")

# Syllabi from this term on (user's choice, 2026-11-08).
SINCE = Term("Spring", 2018)
# Subjects where every syllabus is kept; the rest keep the newest one per course (user's choice, 2026-11-09).
KEEP_ALL = {"MATH", "CS"}
# GMU's 50 courses with the most sections in Fall 2026 (schedule of classes), without special topics and the
# KEEP_ALL subjects (user's choice, 2026-12-23).
BIGGEST = frozenset("""
    ACCT203 ACCT303 AVT110 AVT222 AVT253 BIOL102 BIOL124 BIOL125 BIOL214 BIOL430 BUS100 BUS103
    BUS200 BUS210 BUS303 BUS310 BUS498 CDS101 CDS130 CHEM213 CHEM315 COMM101 ECON103 ECON104 ENGH100
    ENGH101 ENGH302 GCH205 GEOL103 GLOA101 HIST125 HNRS110 HNRS130 IT104 IT209 IT213 IT343 IT492
    MGMT303 MIS303 MKTG303 NUTR295 PHYS160 PHYS260 PSYC300 PSYC301 RELI235 SOCI101 STAT250 UNIV100
""".split())
PROFESSORS_KEPT = 5
PLACEHOLDERS = {"staff", "all", "all instructors", "all professors", "tba"}
FOUND = "gmu-discover"  # files found on the open web (discover.py) instead of in a department's listing
MAX_FILE_BYTES = 4 * 1024 * 1024  # same cap as the API (Lambda response limit)


@dataclass
class Listed:
    row: Row
    timestamp: str = None  # archive capture of the listing, or None for a live listing
    checked: bool = False  # its course was checked by hand, so its page need not name it
    accepts: object = None  # text -> bool, asked before saving: the file may have been judged by older rules


def dept_of(code):
    return re.match(r"(?:[a-z]+:)?[A-Z]+", code).group(0).rsplit(":", 1)[-1]


def dept_key(code):
    """The department a course is filed under, with its school: "CS310" -> "CS", "gatech:CS1301" -> "gatech:CS"."""
    school, _, bare = code.rpartition(":")
    return f"{school}:{dept_of(bare)}" if school else dept_of(bare)


def keeps_all(codes, keep_all=KEEP_ALL, special_topics=None):
    # KEEP_ALL is about GMU's subjects; another school's CS keeps the newest syllabus per course.
    if any(":" not in code and dept_of(code) in keep_all for code in codes):
        return True
    if special_topics is None:
        return False
    if callable(special_topics):
        return any(special_topics(code) for code in codes)
    return any(code in special_topics for code in codes)


def is_special_topics_item(item, special_topics=None):
    row = item.row if hasattr(item, "row") else item
    if is_special_topics_course(getattr(row, "title", "")):
        return True
    if special_topics is None:
        return False
    if callable(special_topics):
        return any(special_topics(code) for code in row.codes)
    return any(code in special_topics for code in row.codes)


def source_url(href):
    """Stored with the file and its offerings; decoded, so the same file listed twice matches."""
    return unquote(href)


def keep_file(store, data, url, content_type, link_only=False):
    """Saves a syllabus file and returns its id, or None when storage is full.
    Link-only sources keep only a link to PDFs and documents, which stay put on file hosts,
    but web pages are copied: faculty and department pages move or vanish after a few years.
    A page is linked after all when storage is full."""
    if link_only and not content_type.startswith("text/html"):
        return store.link_file(url, content_type, len(data))
    file_id = store.save_file(data, url, content_type)
    if file_id or not link_only:
        return file_id
    return store.link_file(url, content_type, len(data))


def mentions_course(data, content_type, codes):
    """False for a web page that never names its course number. Dead syllabus links can
    redirect to a generic department page, and the archive saves that page instead.
    PDFs are trusted: scanned ones have no text to check."""
    if not content_type.startswith("text/html"):
        return True
    text = extract_text(data, content_type)
    numbers = [re.sub(r"^(?:[a-z]+:)?[A-Z]+", "", code) for code in codes]
    return any(re.search(rf"(?<!\d){re.escape(number)}(?!\d)", text) for number in numbers)


def dedupe(items, share=False):
    """Listed files without repeats, in listing order. share: a file listed for several courses, each
    checked on its own, is saved for all of them; otherwise only the first counts."""
    by_url, by_section = {}, set()
    for item in items:
        row = item.row
        if not row.term or not row.codes:
            continue
        url = source_url(row.href)
        if url in by_url:
            prev = by_url[url]
            extra = [code for code in row.codes if code not in prev.row.codes]
            if share and extra:
                by_url[url] = replace(prev, row=replace(prev.row, codes=[*prev.row.codes, *extra]))
            continue
        # The same section listed twice (e.g. a term page and a folder) under different file names.
        section = (row.codes[0], row.term.key, row.section, tuple(n.lower() for n in row.instructors))
        if row.section != "N/A" and section in by_section:
            continue
        by_section.add(section)
        by_url[url] = item
    return list(by_url.values())


def people(names):
    """Spelling -> (surname, first name) of the person it stands for, matched as api/src/lib/professors.js does:
    "Zhu, Z" and "Zhu" are "Zhu, Ziwei" when nobody else fits. None for "Staff" and a surname several share."""
    parts = {}
    for name in names:
        plain = unicodedata.normalize("NFD", name).encode("ascii", "ignore").decode().lower().replace(".", " ")
        last, _, first = plain.partition(",")
        parts[name] = (" ".join(last.split()), (first.split() or [""])[0])
    full = {who for who in parts.values() if len(who[1]) > 1}
    found = {}
    for name, (last, first) in parts.items():
        matches = {who for who in full if who[0] == last and who[1].startswith(first)} if len(first) == 1 else set()
        found[name] = matches.pop() if len(matches) == 1 else (last, first)
    for name, (last, first) in parts.items():
        if last in PLACEHOLDERS or not last:
            found[name] = None
        elif not first:
            matches = {who for who in found.values() if who and who[0] == last and who[1]}
            found[name] = (last, "") if not matches else matches.pop() if len(matches) == 1 else None
    return found


def one_per_professor(entries, term_key, instructors):
    """The newest entry, then the newest of each other professor, at most PROFESSORS_KEPT professors. Entries
    before SINCE, or that name no professor, only count when there is nothing newer."""
    first_named = lambda entry: (instructors(entry) or ["Staff"])[0]  # noqa: E731
    who_is = people({first_named(entry) for entry in entries})
    kept, seen = [], set()
    for entry in sorted(entries, key=term_key, reverse=True):
        who = who_is[first_named(entry)]
        if kept and (who is None or who in seen or len(seen) == PROFESSORS_KEPT or term_key(entry) < SINCE.key):
            continue
        if who:
            seen.add(who)
        kept.append(entry)
    return kept


def choose(items, keep_all=KEEP_ALL, special_topics=None, share=False):
    """The files worth downloading, in listing order. share: for sources that only fill empty courses, where
    the BIGGEST courses get their newest file like any other, since the first one saved ends it."""
    chosen = dedupe(items, share)
    newest, by_big = {}, {}
    for item in chosen:
        if keeps_all(item.row.codes, keep_all, special_topics) or is_special_topics_item(item, special_topics):
            continue
        # Every course it is listed for: the newest file of one may be an older one of another.
        for code in item.row.codes:
            if code in BIGGEST and not share:
                by_big.setdefault(code, []).append(item)
            elif code not in newest or item.row.term.key > newest[code].row.term.key:
                newest[code] = item
    keep = {id(item) for item in newest.values()}
    for listed_items in by_big.values():
        keep |= {id(item) for item in one_per_professor(
            listed_items, lambda item: item.row.term.key, lambda item: item.row.instructors)}
    return [
        item for item in chosen
        if keeps_all(item.row.codes, keep_all, special_topics)
        or is_special_topics_item(item, special_topics)
        or id(item) in keep
    ]


def text_doc(row, codes, text, topic=None):
    """The search document for one file (read by api/src/repos/search.js)."""
    doc = {
        "codes": sorted(set(codes)),
        "title": row.title,
        "termKey": row.term.key,
        "termLabel": row.term.label,
        "section": row.section,
        "instructors": row.instructors,
        "source": row.source,
        "text": text,
    }
    if topic:
        doc["topic"] = topic
        if topic.lower() not in (text or "").lower():
            doc["text"] = f"{topic}\n{text}".strip() if text else topic
    return doc


def backups(items, keep_all=KEEP_ALL, special_topics=None, share=False):
    """Outside KEEP_ALL and special-topics courses: course code -> its other listed files, newest first,
    to try when the newest one can't be used (a Word file, or a dead link)."""
    by_code = {}
    for item in dedupe(items, share):
        if not (keeps_all(item.row.codes, keep_all, special_topics) or is_special_topics_item(item, special_topics)):
            by_code.setdefault(item.row.codes[0], []).append(item)
    for listed_items in by_code.values():
        listed_items.sort(key=lambda item: item.row.term.key, reverse=True)
    return by_code


def stand_ins(others, item, fill_only=False):
    """The files to try when `item` can't be used, newest first. In the BIGGEST courses each professor's own
    file was chosen, so only the same professor's older ones."""
    code = item.row.codes[0]
    listed_items = [other for other in others.get(code, []) if other is not item and other.row.term.key <= item.row.term.key]
    if code not in BIGGEST or fill_only:
        return listed_items
    first_named = lambda one: (one.row.instructors or ["Staff"])[0]  # noqa: E731
    who_is = people({first_named(one) for one in others.get(code, [])} | {first_named(item)})
    who = who_is[first_named(item)]
    return [other for other in listed_items if who is None or who_is[first_named(other)] == who]


def has_newer(store, code, term):
    """True if the course already has a syllabus this new or newer."""
    return any(o["termKey"] >= term.key for o in store.course_offerings(code))


def is_wanted(store, code, row):
    """True if this course still needs the file: nothing this new yet or, for the BIGGEST courses, one of the
    newest professors' newest."""
    if code not in BIGGEST:
        return not has_newer(store, code, row.term)
    new = {"termKey": row.term.key, "instructors": row.instructors}
    # First among equals is the one already saved.
    kept = one_per_professor([*store.course_offerings(code), new], lambda o: o["termKey"], lambda o: o.get("instructors"))
    return any(o is new for o in kept)


def remove_older(store, code, term, source=""):
    """Removes the course's scraped syllabi older than `term` (student uploads and admin fixes stay).
    The BIGGEST courses only lose those that one_per_professor leaves out."""
    offerings = store.course_offerings(code)
    kept = one_per_professor(offerings, lambda o: o["termKey"], lambda o: o.get("instructors")) if code in BIGGEST else []
    for offering in offerings:
        if offering["termKey"] >= term.key or any(o is offering for o in kept):
            continue
        if source == FOUND and offering.get("source") != FOUND:
            continue  # its course and term are only a good guess, so the department's own copy stays beside it
        if offering.get("source") == "upload" or store.is_curated(offering.get("sourceUrl", "")):
            continue
        store.remove_offering(offering)
        log.info("Replaced %s %s with a newer syllabus", code, offering["termLabel"])


def save_one(store, fetcher, item, keep_all=KEEP_ALL, link_only=False, special_topics=None, fill_only=False):
    """Returns "saved", "exists", "skipped" (each of its courses has a newer one, or any at all
    under fill_only), "unusable" (missing or not a PDF or web page) or "full"."""
    row = item.row
    url = source_url(row.href)
    if store.is_curated(url):
        return "exists"
    existing = store.file_for(url)
    if existing and store.drop_if_unlisted(existing[0]):
        existing = None
    if existing:
        if not fill_only:
            return "exists"
        # Reuse the saved file for cross-listed courses that still have no syllabus, without touching others.
        missing = [code for code in row.codes if not store.course_offerings(code)]
        if not missing:
            return "exists"
        file_id, content_type = existing
        if special_topics is None:
            special_topics = getattr(store, "is_special_topics", None)
        is_topics = is_special_topics_item(item, special_topics)
        for code in missing:
            catalog_title = store.course_title(code)
            title = row.title or catalog_title or re.sub(r"^(?:[a-z]+:)?([A-Z]+)", r"\1 ", code)
            offering_row = row if row.title else replace(row, title=title)
            topic = (extract_topic_from_listing(row.title, catalog_title=catalog_title or "", codes=[code])
                     if is_topics and row.title else "")
            if topic:
                store.save_offering(dept_key(code), code, offering_row, file_id, content_type, url, topic=topic)
            else:
                store.save_offering(dept_key(code), code, offering_row, file_id, content_type, url)
        store.add_text_codes(file_id, missing)
        log.info("Linked %s %s %s to existing file %s", row.term.label, ",".join(missing), row.section, file_id)
        return "saved"
    if special_topics is None:
        special_topics = getattr(store, "is_special_topics", None)
    is_topics = is_special_topics_item(item, special_topics)
    keep_one = not (keeps_all(row.codes, keep_all, special_topics) or is_topics)
    # The courses this file is for: under fill_only those without a syllabus, else those without a newer one.
    codes = row.codes
    if fill_only:
        codes = [code for code in codes if not store.course_offerings(code)]
    elif keep_one:
        codes = [code for code in codes if is_wanted(store, code, row)]
    if not codes:
        return "skipped"

    data, _ = sources.fetch_file(fetcher, row.href, item.timestamp)
    if docx.is_docx(data):
        # Browsers can't show .docx, so a Word syllabus is kept as a plain web page.
        data = docx.to_html(data, title=f"{', '.join(row.codes)} {row.term.label} syllabus")
    content_type = store.content_type(data, url) if data else None
    if not content_type or len(data) > MAX_FILE_BYTES:
        log.warning("Skipped %s (%s)", url, "not found" if not data else "unsupported type or over 4 MB")
        return "unusable"
    if not item.checked and not mentions_course(data, content_type, row.codes):
        log.warning("Skipped %s (a web page that never mentions %s, likely a redirect)", url, ",".join(row.codes))
        return "unusable"

    text = extract_text(data, content_type)
    if item.accepts and not item.accepts(text):
        log.warning("Skipped %s (not a syllabus of %s by today's rules)", url, ",".join(row.codes))
        return "unusable"

    file_id = keep_file(store, data, url, content_type, link_only=link_only)
    if not file_id:
        return "full"
    catalog_title = store.course_title(row.codes[0])
    listing_title = row.title
    if not row.title:
        row.title = catalog_title or re.sub(r"^(?:[a-z]+:)?([A-Z]+)", r"\1 ", row.codes[0])
    topic = ""
    if is_topics:
        topic = extract_topic_from_listing(listing_title, catalog_title=catalog_title or "", codes=row.codes)
        if not topic:
            raw_text = extract_raw_text(data, content_type) or text
            topic = extract_topic_from_text(raw_text, codes=row.codes, catalog_title=catalog_title or "")
    for code in codes:
        offering_row = row if listing_title or code == row.codes[0] else replace(
            row, title=store.course_title(code) or re.sub(r"^(?:[a-z]+:)?([A-Z]+)", r"\1 ", code)
        )
        if topic:
            store.save_offering(dept_key(code), code, offering_row, file_id, content_type, url, topic=topic)
        else:
            store.save_offering(dept_key(code), code, offering_row, file_id, content_type, url)

    store.save_text(file_id, text_doc(row, codes, text, topic=topic))
    # Only now: neither a dead newer link nor a run that stops halfway costs a course the copy it has.
    if keep_one and not fill_only:
        for code in codes:
            remove_older(store, code, row.term, row.source)
    summary = rules.summarize(text)
    if summary:
        store.save_summary(file_id, summary, rules.PROVIDER)
    log.info("Saved %s %s %s (%s)", row.term.label, ",".join(codes), row.section,
             "summary from rules" if summary else "no summary")
    return "saved"


ROOM_CHECK_EVERY = 25  # saves between checks of room_left


def save_all(store, fetcher, items, limit=0, keep_all=KEEP_ALL, link_only=False, special_topics=None, room_left=None, fill_only=False):
    """Downloads every chosen file not saved yet. Returns counts by result.

    room_left, when given, is asked every ROOM_CHECK_EVERY saves; False stops the run as if storage
    were full (search text goes to MongoDB, which the pool's caps don't count). It logs why.
    fill_only skips any course that already has an offering (any source or term) and never
    removes existing offerings."""
    if special_topics is None:
        special_topics = getattr(store, "is_special_topics", None)
    counts = {"saved": 0, "exists": 0, "skipped": 0}
    others = backups(items, keep_all, special_topics=special_topics, share=fill_only)
    for item in choose(items, keep_all, special_topics=special_topics, share=fill_only):
        result = save_one(store, fetcher, item, keep_all, link_only=link_only, special_topics=special_topics, fill_only=fill_only)
        # Newest per course: when its file can't be used, the next newest one stands in.
        for backup in stand_ins(others, item, fill_only) if result == "unusable" else []:
            result = save_one(store, fetcher, backup, keep_all, link_only=link_only, special_topics=special_topics, fill_only=fill_only)
            if result != "unusable":
                break
        if result == "unusable":
            result = "skipped"
        if result == "full":
            log.warning("Storage is full; add a cluster (MONGODB_URI_2, ...) to keep more files. Stopping here.")
            counts["full"] = True
            break
        counts[result] += 1
        if room_left and result == "saved" and counts["saved"] % ROOM_CHECK_EVERY == 0 and not room_left():
            counts["full"] = True
            break
        if limit and counts["saved"] >= limit:
            log.info("Reached the limit of %d new files for this run; the next run continues", limit)
            break
    return counts
