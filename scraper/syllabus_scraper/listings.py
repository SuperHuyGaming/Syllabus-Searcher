"""Shared download path for syllabi listed by department pages and folders (Math first, more later).

A source module yields Listed(row, timestamp): a parse.Row whose href is the exact file URL
from the listing (never a guessed one) and the Internet Archive capture to fall back to when
the live file is gone. Then:

1. choose() drops repeats (the same file, or the same course, term and section listed twice)
   and, outside KEEP_ALL subjects, keeps only the newest term's syllabus per course.
2. save_all() downloads each new file, keeps a copy in the storage pool (syllabus_scraper/pool.py),
   writes its offerings, its searchable text and a rule-based summary (syllabus_scraper/rules.py),
   and stops at the per-run limit or when storage is full. Files saved earlier are skipped, so a
   later run picks up where this one stopped.
"""

import logging
import re
from dataclasses import dataclass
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
MAX_FILE_BYTES = 4 * 1024 * 1024  # same cap as the API (Lambda response limit)


@dataclass
class Listed:
    row: Row
    timestamp: str = None  # archive capture of the listing, or None for a live listing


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


def dedupe(items):
    """Listed files without repeats, in listing order."""
    by_url, by_section = {}, set()
    for item in items:
        row = item.row
        if not row.term or not row.codes:
            continue
        url = source_url(row.href)
        if url in by_url:
            continue
        # The same section listed twice (e.g. a term page and a folder) under different file names.
        section = (row.codes[0], row.term.key, row.section, tuple(n.lower() for n in row.instructors))
        if row.section != "N/A" and section in by_section:
            continue
        by_section.add(section)
        by_url[url] = item
    return list(by_url.values())


def choose(items, keep_all=KEEP_ALL, special_topics=None):
    """The files worth downloading, in listing order."""
    chosen = dedupe(items)
    newest = {}
    for item in chosen:
        if keeps_all(item.row.codes, keep_all, special_topics) or is_special_topics_item(item, special_topics):
            continue
        code = item.row.codes[0]
        if code not in newest or item.row.term.key > newest[code].row.term.key:
            newest[code] = item
    keep = {id(item) for item in newest.values()}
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


def backups(items, keep_all=KEEP_ALL, special_topics=None):
    """Outside KEEP_ALL and special-topics courses: course code -> its other listed files, newest first,
    to try when the newest one can't be used (a Word file, or a dead link)."""
    by_code = {}
    for item in dedupe(items):
        if not (keeps_all(item.row.codes, keep_all, special_topics) or is_special_topics_item(item, special_topics)):
            by_code.setdefault(item.row.codes[0], []).append(item)
    for listed_items in by_code.values():
        listed_items.sort(key=lambda item: item.row.term.key, reverse=True)
    return by_code


def has_newer(store, code, term):
    """True if the course already has a syllabus this new or newer."""
    return any(o["termKey"] >= term.key for o in store.course_offerings(code))


def remove_older(store, code, term):
    """Removes the course's scraped syllabi older than `term` (student uploads and admin fixes stay)."""
    for offering in store.course_offerings(code):
        if offering["termKey"] >= term.key:
            continue
        if offering.get("source") == "upload" or store.is_curated(offering.get("sourceUrl", "")):
            continue
        store.remove_offering(offering)
        log.info("Replaced %s %s with a newer syllabus", code, offering["termLabel"])


def save_one(store, fetcher, item, keep_all=KEEP_ALL, link_only=False, special_topics=None, fill_only=False):
    """Returns "saved", "exists", "skipped" (a newer one is saved, or any offering exists under
    fill_only), "unusable" (missing or not a PDF or web page) or "full"."""
    row = item.row
    url = source_url(row.href)
    if store.is_curated(url):
        return "exists"
    if store.file_for(url):
        return "exists"
    if special_topics is None:
        special_topics = getattr(store, "is_special_topics", None)
    is_topics = is_special_topics_item(item, special_topics)
    keep_one = not (keeps_all(row.codes, keep_all, special_topics) or is_topics)
    if fill_only:
        if any(store.course_offerings(code) for code in row.codes):
            return "skipped"
    elif keep_one and has_newer(store, row.codes[0], row.term):
        return "skipped"

    data, _ = sources.fetch_file(fetcher, row.href, item.timestamp)
    if docx.is_docx(data):
        # Browsers can't show .docx, so a Word syllabus is kept as a plain web page.
        data = docx.to_html(data, title=f"{', '.join(row.codes)} {row.term.label} syllabus")
    content_type = store.content_type(data, url) if data else None
    if not content_type or len(data) > MAX_FILE_BYTES:
        log.warning("Skipped %s (%s)", url, "not found" if not data else "unsupported type or over 4 MB")
        return "unusable"
    if not mentions_course(data, content_type, row.codes):
        log.warning("Skipped %s (a web page that never mentions %s, likely a redirect)", url, ",".join(row.codes))
        return "unusable"

    file_id = keep_file(store, data, url, content_type, link_only=link_only)
    if not file_id:
        return "full"
    # Only now, so a dead or unusable newer link never costs the course the copy it has.
    if keep_one and not fill_only:
        remove_older(store, row.codes[0], row.term)
    text = extract_text(data, content_type)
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
    for code in row.codes:
        if topic:
            store.save_offering(dept_key(code), code, row, file_id, content_type, url, topic=topic)
        else:
            store.save_offering(dept_key(code), code, row, file_id, content_type, url)

    store.save_text(file_id, text_doc(row, row.codes, text, topic=topic))
    summary = rules.summarize(text)
    if summary:
        store.save_summary(file_id, summary, rules.PROVIDER)
    log.info("Saved %s %s %s (%s)", row.term.label, ",".join(row.codes), row.section,
             "summary from rules" if summary else "no summary")
    return "saved"


ROOM_CHECK_EVERY = 25  # saves between checks of room_left


def save_all(store, fetcher, items, limit=0, keep_all=KEEP_ALL, link_only=False, special_topics=None, room_left=None, fill_only=False):
    """Downloads every chosen file not saved yet. Returns counts by result.

    room_left, when given, is asked every ROOM_CHECK_EVERY saves; False stops the run as if storage
    were full (link-only text goes to the main database, which the pool's caps don't count).
    fill_only skips any course that already has an offering (any source or term) and never
    removes existing offerings."""
    if special_topics is None:
        special_topics = getattr(store, "is_special_topics", None)
    counts = {"saved": 0, "exists": 0, "skipped": 0}
    others = backups(items, keep_all, special_topics=special_topics)
    for item in choose(items, keep_all, special_topics=special_topics):
        result = save_one(store, fetcher, item, keep_all, link_only=link_only, special_topics=special_topics, fill_only=fill_only)
        # Newest per course: when its file can't be used, the next newest one stands in.
        for backup in others.get(item.row.codes[0], []) if result == "unusable" else []:
            if backup is item or backup.row.term.key > item.row.term.key:
                continue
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
            log.warning("The main database is nearly full; stopping here.")
            counts["full"] = True
            break
        if limit and counts["saved"] >= limit:
            log.info("Reached the limit of %d new files for this run; the next run continues", limit)
            break
    return counts
