"""GMU Costello College of Business master syllabi (business.gmu.edu).

Costello College of Business publishes two index pages of official HTML master syllabi
(undergraduate and graduate), with a small number of graduate real-estate PDFs hosted on
mymasonportal.gmu.edu. Master syllabus pages are evergreen and usually carry no term and a
blank instructor placeholder, so each row uses the index page's stated or last-updated term
(falling back to the current term) and ["Staff"] unless the listing names an instructor.

Because GMU pages can disappear or move, rows go through the shared download path
(syllabus_scraper/listings.py) as full saved copies rather than link-only records, and are
validated against the catalog when a store/cache is provided.
"""

from datetime import date, datetime
from email.utils import parsedate_to_datetime
import logging
import re
from urllib.parse import urljoin, urlsplit

from bs4 import BeautifulSoup

from . import cos
from .listings import KEEP_ALL, Listed, dept_of
from .parse import Row, Term, current_term, parse_term

log = logging.getLogger("scraper")

INDEX_URLS = (
    "https://business.gmu.edu/current-students/undergraduate-resources/undergraduate-course-syllabi",
    "https://business.gmu.edu/current-students/graduate/graduate-course-syllabi",
)
ALLOWED_HOSTS = {"business.gmu.edu", "www.business.gmu.edu", "mymasonportal.gmu.edu"}
SKIP_INSTRUCTOR = {"TBA", "TBD", "STAFF", "ONLINE", "HYBRID", "ALL", "FACULTY DIRECTORY", "SYLLABUS", "PDF", "VIEW", "DOWNLOAD"}

CODE_PREFIX = re.compile(
    r"^\s*(?P<dept>[A-Z]{2,5})\s*(?P<num>\d{3})(?P<extra>(?:\s*/\s*(?:[A-Z]{2,5}\s*)?\d{3})*)"
    r"(?:\s*[-–]\s*(?P<sec>DL\d?|H\d{2}|\d{3}))?(?=\s*[:\-–\s]|$)"
)
SYLLABUS_SUFFIX = re.compile(
    r"\s+(?:(?:Master|Representative)\s+)?Syllabus(?:\s*[-–]\s*(?P<mod>Online(?:\s+V\d+)?|Hybrid))?\s*$",
    re.I,
)
UPDATED_RE = re.compile(r"\b(?:last\s+updated|updated|revised|effective)\b\s*:?\s*([^\n|]{3,40})", re.I)
ISO_DATE_RE = re.compile(r"\b(20\d{2})-(\d{1,2})(?:-(\d{1,2}))?\b")
US_DATE_RE = re.compile(r"\b(\d{1,2})/(\d{1,2})/(20\d{2}|\d{2})\b")
MONTH_YEAR_RE = re.compile(
    r"\b(january|february|march|april|may|june|july|august|september|october|november|december|"
    r"jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\.?\s+(?:\d{1,2},?\s+)?(20\d{2})\b",
    re.I,
)
MONTHS = {
    "january": 1, "jan": 1, "february": 2, "feb": 2, "march": 3, "mar": 3,
    "april": 4, "apr": 4, "may": 5, "june": 6, "jun": 6, "july": 7, "jul": 7,
    "august": 8, "aug": 8, "september": 9, "sep": 9, "sept": 9,
    "october": 10, "oct": 10, "november": 11, "nov": 11, "december": 12, "dec": 12,
}
DATE_META_KEYS = {"article:modified_time", "og:updated_time", "dcterms.modified", "last-modified", "revised"}


def clean(text):
    return re.sub(r"\s+", " ", (text or "").replace("\xa0", " ")).strip()


def _date_to_term(year, month):
    if not (2000 <= year <= 2099 and 1 <= month <= 12):
        return None
    return current_term(date(year, month, 1))


def _term_from_date_text(text):
    """Extracts a Term from a stated term or date string ('Fall 2025', '2025-02-28', '2/28/25', 'Oct 15, 2025')."""
    text = clean(text)
    if not text:
        return None
    term = parse_term(text)
    if term:
        return term
    iso = ISO_DATE_RE.search(text)
    if iso:
        return _date_to_term(int(iso.group(1)), int(iso.group(2)))
    us = US_DATE_RE.search(text)
    if us:
        year = int(us.group(3))
        return _date_to_term(year + 2000 if year < 100 else year, int(us.group(1)))
    mon = MONTH_YEAR_RE.search(text)
    if mon:
        return _date_to_term(int(mon.group(2)), MONTHS[mon.group(1).lower()])
    return None


def _term_from_headers(headers):
    if not headers:
        return None
    raw = headers.get("Last-Modified") or headers.get("last-modified")
    if not raw:
        return None
    try:
        dt = parsedate_to_datetime(raw)
    except (TypeError, ValueError):
        return None
    return current_term(dt.date())


def page_term(html, headers=None, today=None):
    """Term for an index page: stated term, else last-updated date/header, else current term."""
    soup = BeautifulSoup(html, "html.parser")
    # Inspect metadata before pruning head/nav tags.
    for meta in soup.find_all("meta"):
        key = (meta.get("property") or meta.get("name") or "").strip().lower()
        if key in DATE_META_KEYS:
            term = _term_from_date_text(meta.get("content", ""))
            if term:
                return term

    root = BeautifulSoup(str(soup.select_one("article") or soup.select_one("main") or soup), "html.parser")
    for tag in root(["nav", "header", "footer", "script", "style"]):
        tag.decompose()

    title = soup.find("title")
    if title:
        term = parse_term(clean(title.get_text(" ")))
        if term:
            return term

    for tag in root.find_all(["h1", "h2", "h3", "p", "div", "span"]):
        if tag.find_parent(["ul", "ol", "table"]):
            continue
        text = clean(tag.get_text(" "))
        if not text or len(text) > 250:
            continue
        term = parse_term(text)
        if term:
            return term

    for time_tag in root.find_all("time"):
        term = _term_from_date_text(time_tag.get("datetime") or time_tag.get_text(" "))
        if term:
            return term

    for tag in root.find_all(["p", "div", "span", "em", "small"]):
        if tag.find_parent(["ul", "ol"]):
            continue
        text = clean(tag.get_text(" "))
        match = UPDATED_RE.search(text)
        if match:
            term = _term_from_date_text(match.group(1))
            if term:
                return term

    return _term_from_headers(headers) or current_term(today or date.today())


def parse_instructors(text):
    """Normalizes instructor names to ['Last, First', ...] or ['Staff']."""
    raw = clean(text).strip("()")
    if not raw or raw.upper() in SKIP_INSTRUCTOR:
        return ["Staff"]

    names = []
    for part in re.split(r"\s*(?:/|&|;|\band\b)\s*", raw):
        part = clean(part)
        if not part or part.upper() in SKIP_INSTRUCTOR:
            continue
        last_first = re.fullmatch(r"([A-Za-zÀ-ÿ'’\- ]+),\s*([A-Za-zÀ-ÿ.'’\- ]+)", part)
        if last_first:
            last, first = clean(last_first.group(1)), clean(last_first.group(2))
            if last.upper() not in SKIP_INSTRUCTOR and first.upper() not in SKIP_INSTRUCTOR:
                names.append(f"{last}, {first}")
            continue
        # Multiple comma-separated "First Last" names, e.g. "Jane Doe, John Smith".
        subparts = [clean(p) for p in part.split(",") if clean(p)] if "," in part else [part]
        for sub in subparts:
            if sub.upper() in SKIP_INSTRUCTOR:
                continue
            parsed = cos.parse_name(sub)
            if parsed and parsed.upper() not in SKIP_INSTRUCTOR:
                names.append(parsed)
    return list(dict.fromkeys(names)) or ["Staff"]


def _parse_codes(match):
    dept = match.group("dept").upper()
    codes = [f"{dept}{match.group('num')}"]
    extra = match.group("extra") or ""
    for part in re.findall(r"(?:([A-Z]{2,5})\s*)?(\d{3})", extra):
        sub_dept = part[0].upper() if part[0] else dept
        codes.append(f"{sub_dept}{part[1]}")
    return list(dict.fromkeys(codes))


def parse_entry(text):
    """Parses 'ACCT 361-DL: Accounting Analytics Master Syllabus' -> (codes, section, title, instructors)."""
    text = clean(text)
    match = CODE_PREFIX.match(text)
    if not match:
        return None
    codes = _parse_codes(match)
    section = (match.group("sec") or "").upper()
    rest = clean(text[match.end():]).lstrip(":-– ").strip()

    instructors = ["Staff"]
    paren = re.search(r"\(([^()]*)\)\s*$", rest)
    if paren:
        names = parse_instructors(paren.group(1))
        if names != ["Staff"]:
            instructors = names
            rest = clean(rest[:paren.start()])

    suffix = SYLLABUS_SUFFIX.search(rest)
    if suffix:
        if suffix.group("mod") and not section:
            section = clean(suffix.group("mod"))
        rest = clean(rest[:suffix.start()])

    return codes, section or "All", rest, instructors


def _allowed_links(tag, base):
    """Syllabus URLs in `tag`, preferring business.gmu.edu over mymasonportal.gmu.edu."""
    base_no_frag = base.split("#", 1)[0]
    urls = []
    for a in tag.find_all("a", href=True):
        raw = a["href"].strip()
        if not raw or raw.startswith("#"):
            continue
        href = urljoin(base, raw).split("#", 1)[0]
        parts = urlsplit(href)
        host = (parts.hostname or "").lower()
        if parts.scheme in ("http", "https") and host in ALLOWED_HOSTS and href != base_no_frag:
            urls.append(href)
    urls.sort(key=lambda u: 0 if "business.gmu.edu" in (urlsplit(u).hostname or "") else 1)
    return list(dict.fromkeys(urls))


def _row_from_tr(tr, base, term):
    cells = tr.find_all(["td", "th"])
    if len(cells) < 2:
        return None
    texts = [clean(c.get_text(" ")) for c in cells]
    first = next((i for i, t in enumerate(texts) if CODE_PREFIX.match(t)), None)
    if first is None:
        return None
    parsed = parse_entry(texts[first])
    if not parsed:
        return None
    codes, section, title, instructors = parsed
    urls = _allowed_links(tr, base)
    if not urls:
        return None
    rest = [clean(c.get_text(" ")) for c in cells[first + 1:] if clean(c.get_text(" ")) and not (c.find("a", href=True) and clean(c.get_text(" ")) == clean(c.find("a", href=True).get_text(" ")))]
    if rest and section == "All" and re.fullmatch(r"(?:0?\d{2,3}|DL\d?|H\d{2}|All)", rest[0], re.I):
        section = rest.pop(0).upper()
    if not title and rest:
        title = rest.pop(0)
        suffix = SYLLABUS_SUFFIX.search(title)
        if suffix:
            if suffix.group("mod") and section == "All":
                section = clean(suffix.group("mod"))
            title = clean(title[:suffix.start()])
    if rest and instructors == ["Staff"]:
        instructors = parse_instructors(rest[-1])
    return Row(
        codes=codes,
        section=section,
        title=title,
        instructors=instructors,
        href=urls[0],
        term=term,
        source="gmu-business",
    )


def parse_page(html, base, headers=None, today=None):
    """Returns [Row] for every linked syllabus entry on a Costello College of Business index page."""
    term = page_term(html, headers=headers, today=today)
    soup = BeautifulSoup(html, "html.parser")
    root = soup.select_one("article") or soup.select_one("main") or soup
    for tag in root(["nav", "header", "footer", "script", "style"]):
        tag.decompose()

    rows = []
    for li in root.find_all("li"):
        urls = _allowed_links(li, base)
        if not urls:
            continue
        parsed = parse_entry(li.get_text(" "))
        if not parsed:
            continue
        codes, section, title, instructors = parsed
        rows.append(
            Row(
                codes=codes,
                section=section,
                title=title,
                instructors=instructors,
                href=urls[0],
                term=term,
                source="gmu-business",
            )
        )

    for tr in root.find_all("tr"):
        row = _row_from_tr(tr, base, term)
        if row:
            rows.append(row)

    return rows


def _decode(res):
    if hasattr(res, "content") and res.content is not None:
        return res.content.decode("utf-8", errors="replace")
    return res.text


def rows(fetcher, since, cache=None, today=None):
    """Every master syllabus linked from the Costello College of Business index pages."""
    known = {}

    def in_catalog(code):
        if cache is None or not hasattr(cache, "course_title"):
            return True
        if code not in known:
            known[code] = bool(cache.course_title(code))
        return known[code]

    found = 0
    for url in INDEX_URLS:
        res = fetcher.get(url)
        if res is None:
            log.warning("Business syllabus index did not answer: %s", url)
            continue
        for row in parse_page(_decode(res), url, headers=getattr(res, "headers", None), today=today):
            codes = [c for c in row.codes if in_catalog(c)]
            if not codes:
                continue
            row.codes = codes
            if row.term.key < since.key and dept_of(row.codes[0]) in KEEP_ALL:
                continue
            found += 1
            yield Listed(row)
    log.info("Business: %d syllabi across %d index pages", found, len(INDEX_URLS))
