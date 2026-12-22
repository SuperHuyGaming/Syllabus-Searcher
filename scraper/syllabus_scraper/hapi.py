"""GMU Health Administration, Policy, and Informatics (HAPI) syllabi.

HAPI publishes live syllabi for both graduate (MSHI) and undergraduate (BSHI) programs at:
  - https://hapi.gmu.edu/academics/health-informatics/health-informatics-ms/course-descriptions-and-syllabi
  - https://hapi.gmu.edu/academics/health-informatics/health-informatics-bs/bshi-course-descriptions-syllabi

Term sections are grouped in accordions ("Fall 2026", "Summer 2026", "Spring 2026"), each
linking PDFs and Word (.docx) syllabi on emma-assets.s3.amazonaws.com/t4bgb/... and
webdocs.gmu.edu/wp-content/uploads/.... Older mymasonportal.gmu.edu links redirect to Canvas
login and are ignored.

emma-assets' robots.txt forbids all robots (checked 2026-12-22), so robots.py now skips its files; saved ones
stay. Because emma-assets.s3.amazonaws.com is an external S3 asset host (not on the link-only allow
list) and many files are .docx, rows go through the shared download path (listings.py) as full
saved copies. Parsed pages are cached in MongoDB ("listing_pages") and refreshed weekly.
"""

import logging
import re
from datetime import datetime, timedelta, timezone
from urllib.parse import unquote, urljoin, urlsplit

from bs4 import BeautifulSoup

from . import cos
from .listings import Listed
from .parse import Row, Term, parse_term

log = logging.getLogger("scraper")

PAGES = (
    "https://hapi.gmu.edu/academics/health-informatics/health-informatics-ms/course-descriptions-and-syllabi",
    "https://hapi.gmu.edu/academics/health-informatics/health-informatics-bs/bshi-course-descriptions-syllabi",
)
SOURCE_NAME = "gmu-hapi"
REFRESH_DAYS = 7

COURSE_TEXT = re.compile(
    r"^\s*(?P<dept>[A-Z]{2,5})\s*[-_]?\s*(?P<num>\d{3})"
    r"(?P<extra>(?:\s*[/&,]\s*(?:[A-Z]{2,5}\s*)?\d{3})*)"
    r"(?:\s*[-–—:]\s*|\s+|$)(?P<rest>.*)$"
)
FILE_CODE = re.compile(r"(?<![a-z])(HAP|HI)[-_ ]?(\d{3})(?!\d)", re.I)
TRAIL_SECTION = re.compile(r"\((?P<sec>DL\s*\d*|0?\d{2,3}|[BH]\d{2})\)\s*$", re.I)
FILE_SECTION = re.compile(r"(?<![a-z0-9])(DL[-_ ]?\d{1,2}|DL|[BH]\d{2}|0\d{2})(?![a-z0-9])", re.I)
TERM_TOKEN = re.compile(
    r"(?<![a-z])(?:spring|summer|fall|spr|sum|sp|su|fa)[\s_-]*(?:20\d\d|\d{2})(?!\d)",
    re.I,
)
NOISE_WORDS = {
    "syllabus", "syllabi", "course", "schedule", "online", "final", "ati",
    "updated", "accessible", "session", "draft", "copy", "v1", "v2",
}
ALLOWED_EXTS = (".pdf", ".docx", ".doc", ".html", ".htm")


def clean(text):
    return re.sub(r"\s+", " ", (text or "").replace("\xa0", " ").replace("\u200b", "")).strip()


def is_syllabus_link(href):
    """True for live HAPI syllabus files on emma-assets.s3.amazonaws.com or webdocs.gmu.edu."""
    parts = urlsplit(href)
    host = (parts.hostname or "").lower()
    path = parts.path.lower()
    if parts.scheme not in ("http", "https"):
        return False
    if not path.endswith(ALLOWED_EXTS):
        return False
    if host == "emma-assets.s3.amazonaws.com" and path.startswith("/t4bgb/"):
        return True
    if host == "webdocs.gmu.edu" and path.startswith("/wp-content/uploads/"):
        return True
    return False


def _parse_course_text(text):
    """'HAP 301 – Health Care Delivery in the US (DL1)' -> (['HAP301'], 'DL1', 'Health Care Delivery in the US')."""
    text = clean(text)
    match = COURSE_TEXT.match(text)
    if not match:
        return None
    dept = match.group("dept").upper()
    codes = [f"{dept}{match.group('num')}"]
    for sub_dept, sub_num in re.findall(r"(?:([A-Z]{2,5})\s*)?(\d{3})", match.group("extra") or ""):
        codes.append(f"{(sub_dept or dept).upper()}{sub_num}")
    codes = list(dict.fromkeys(codes))

    title = clean(match.group("rest")).lstrip("-–—: ").strip()
    section = ""
    sec_match = TRAIL_SECTION.search(title)
    if sec_match:
        section = re.sub(r"\s+", "", sec_match.group("sec").upper())
        title = clean(title[:sec_match.start()])
    return codes, section, title


def _codes_from_filename(href):
    stem = unquote(urlsplit(href).path).rsplit("/", 1)[-1].rsplit(".", 1)[0]
    match = FILE_CODE.search(stem)
    if not match:
        return None
    return [f"{match.group(1).upper()}{match.group(2)}"]


def _sections_from_filename(href):
    stem = unquote(urlsplit(href).path).rsplit("/", 1)[-1].rsplit(".", 1)[0]
    cleaned = FILE_CODE.sub(" ", stem, count=1)
    cleaned = re.sub(r"20\d{2}", " ", cleaned)
    tokens = []
    for m in FILE_SECTION.finditer(cleaned):
        tok = re.sub(r"[\s_-]+", "", m.group(1).upper())
        if tok not in tokens:
            tokens.append(tok)
    return ", ".join(tokens)


def _instructors_from_filename(href):
    """Best-effort instructor name from 'HAP_602_Fall_2026_Ko.docx' or 'HI-670-Syllabi_Spring_2026_Yikuan-Li.pdf'."""
    stem = unquote(urlsplit(href).path).rsplit("/", 1)[-1].rsplit(".", 1)[0]
    cleaned = FILE_CODE.sub(" ", stem, count=1)
    cleaned = TERM_TOKEN.sub(" ", cleaned)
    cleaned = FILE_SECTION.sub(" ", cleaned)
    # Drop date/copy numbers like 8_19_2026 or __1_
    cleaned = re.sub(r"\b\d+\b", " ", cleaned)
    words = [w for w in re.split(r"[\s_-]+", cleaned) if w]
    # Keep trailing alphabetic words that aren't noise (e.g., "Yikuan-Li", "Hua", "Min").
    kept = []
    for word in reversed(words):
        bare = word.strip(",.")
        if not bare or bare.lower() in NOISE_WORDS or not re.fullmatch(r"[A-Za-zÀ-ÿ'’]{2,}", bare):
            if kept:
                break
            continue
        kept.insert(0, bare)
        if len(kept) >= 2:
            break
    if not kept:
        return ["Staff"]
    # Two single words like "Hua Min" or "Sanja Avramovic" -> "Min, Hua" / "Avramovic, Sanja"
    candidate = " ".join(kept)
    parsed = cos.parse_name(candidate)
    return [parsed] if parsed else ["Staff"]


def _short_term(tag):
    text = clean(tag.get_text(" "))
    return parse_term(text) if text and len(text) <= 30 else None


def _surrounding_text(tag, base=""):
    parent = tag.find_parent(["td", "li", "p"])
    if not parent:
        return ""
    if base:
        syllabus_links = sum(
            1
            for a in parent.find_all("a", href=True)
            if is_syllabus_link(urljoin(base, a["href"].strip()).split("#", 1)[0])
        )
        if syllabus_links > 1:
            return ""
    text = clean(parent.get_text(" "))
    return text if len(text) <= 180 else ""


def _subjects(codes):
    return {re.match(r"([A-Z]+)", c).group(1) for c in codes if re.match(r"([A-Z]+)", c)}


def _trailing_surname(href):
    stem = unquote(urlsplit(href).path).rsplit("/", 1)[-1].rsplit(".", 1)[0]
    match = re.search(r"_([A-Za-zÀ-ÿ'’]{2,})$", stem)
    if not match:
        return None
    word = match.group(1)
    if word.lower() in NOISE_WORDS or TERM_TOKEN.fullmatch(word) or FILE_SECTION.fullmatch(word):
        return None
    return word


def _resolve_instructors(rows):
    """Resolves single-word file-name instructors (and Staff with _Surname) against full 'Last, First' names on the page."""
    full_names = []
    for r in rows:
        for name in r.instructors:
            if "," in name and name not in full_names:
                full_names.append(name)

    def match_full(word):
        low = word.lower()
        matches = []
        for full in full_names:
            last, first = [p.strip() for p in full.split(",", 1)]
            first_tok = first.split()[0] if first else ""
            if low in (last.lower(), first.lower(), first_tok.lower()):
                matches.append(full)
        return matches[0] if len(matches) == 1 else word

    for r in rows:
        if r.instructors == ["Staff"]:
            surname = _trailing_surname(r.href)
            if surname:
                r.instructors[:] = [match_full(surname)]
            continue
        r.instructors[:] = [
            match_full(name) if name != "Staff" and "," not in name and len(name.split()) == 1 else name
            for name in r.instructors
        ]


def parse_page(html, base):
    """Returns [Row] for every HAPI syllabus link on one course-descriptions-and-syllabi page."""
    soup = BeautifulSoup(html, "html.parser")
    main = soup.find("main") or soup
    rows = []
    heading_term = None
    active_accordion = None

    for tag in main.find_all(["section", "h2", "h3", "h4", "strong", "b", "a"]):
        if active_accordion is not None and tag is not active_accordion and active_accordion not in tag.parents:
            heading_term = None
            active_accordion = None
        if tag.name == "section":
            if "accordion" in (tag.get("class") or []):
                label = tag.select_one("header.accordion__label")
                heading_term = _short_term(label) if label else None
                active_accordion = tag
            continue
        if tag.name != "a":
            if tag.find_parent("section", class_="accordion") is None:
                found = _short_term(tag)
                if found:
                    heading_term = found
            continue

        raw_href = (tag.get("href") or "").strip()
        if not raw_href or raw_href.startswith("#"):
            continue
        href = urljoin(base, raw_href).split("#", 1)[0]
        if not is_syllabus_link(href):
            continue

        link_text = clean(tag.get_text(" "))
        parent_text = _surrounding_text(tag, base)
        link_parsed = _parse_course_text(link_text)
        file_codes = _codes_from_filename(href)
        if link_parsed:
            codes, section, title = link_parsed
            if file_codes and _subjects(codes) != _subjects(file_codes):
                codes = file_codes
        elif file_codes:
            codes = file_codes
            section, title = "", ""
            parent_parsed = _parse_course_text(parent_text)
            if parent_parsed and parent_parsed[0] == file_codes:
                section, title = parent_parsed[1], parent_parsed[2]
        else:
            parent_parsed = _parse_course_text(parent_text)
            if not parent_parsed:
                continue
            codes, section, title = parent_parsed

        if not section:
            section = _sections_from_filename(href) or "N/A"
        term = cos.url_term(href) or parse_term(link_text) or parse_term(parent_text) or heading_term
        if not term:
            continue

        rows.append(
            Row(
                codes=codes,
                section=section,
                title=title,
                instructors=_instructors_from_filename(href),
                href=href,
                term=term,
                source=SOURCE_NAME,
            )
        )
    _resolve_instructors(rows)
    return rows


def _to_doc(page_rows, now):
    return {
        "fetchedAt": now,
        "rows": [
            {
                "codes": r.codes,
                "section": r.section,
                "title": r.title,
                "instructors": r.instructors,
                "href": r.href,
                "season": r.term.season,
                "year": r.term.year,
            }
            for r in page_rows
        ],
    }


def _from_doc(doc):
    return [
        Row(
            codes=r["codes"],
            section=r["section"],
            title=r["title"],
            instructors=r["instructors"],
            href=r["href"],
            term=Term(r["season"], r["year"]),
            source=SOURCE_NAME,
        )
        for r in doc.get("rows", [])
    ]


def _fetch_page_rows(fetcher, url, cache=None, now=None):
    now = now or datetime.now(timezone.utc)
    doc = cache.listing_page(url) if cache is not None else None
    fetched = doc.get("fetchedAt") if doc else None
    if fetched is not None and fetched.tzinfo is None:
        fetched = fetched.replace(tzinfo=timezone.utc)
    if doc and fetched and now - fetched < timedelta(days=REFRESH_DAYS):
        return _from_doc(doc), True

    res = fetcher.get(url)
    if res is not None:
        html = res.content.decode("utf-8", errors="replace")
        page_rows = parse_page(html, url)
        if page_rows:
            if cache is not None:
                cache.save_listing_page(url, _to_doc(page_rows, now))
            return page_rows, False
        if doc:
            log.warning("HAPI: parsed 0 rows from %s; using cached rows from %s", url, fetched)
            return _from_doc(doc), True
        return [], False

    if doc:
        log.warning("HAPI: couldn't read %s; using cached rows from %s", url, fetched)
        return _from_doc(doc), True
    log.info("HAPI: couldn't read %s", url)
    return [], False


def rows(fetcher, since, cache=None, now=None):
    """Every syllabus listed on HAPI's MSHI and BSHI pages; listings.choose keeps the newest per course."""
    found, fetched, cached = 0, 0, 0
    for url in PAGES:
        page_rows, from_cache = _fetch_page_rows(fetcher, url, cache=cache, now=now)
        cached += int(from_cache)
        fetched += int(not from_cache)
        for row in page_rows:
            if row.term.key >= since.key:
                found += 1
                yield Listed(row, None)
    log.info("HAPI: %d syllabi (%d pages fetched, %d from cache)", found, fetched, cached)
