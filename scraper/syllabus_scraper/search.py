"""Discovers GMU syllabi for courses with zero coverage via web search (Tavily, or Google Custom Search JSON API).

Budget:
- Hard cap of 100 queries/day (default 95) tracked in MongoDB `search_usage`
  ({_id: 'YYYY-MM-DD', queries: int}) so repeated runs share the daily quota.

State:
- Searched courses are recorded in MongoDB `search_state`
  ({_id: 'gmu:CS 310', school: 'gmu', code: 'CS 310', lastSearched: <datetime>})
  and skipped for 90 days.

Host policy:
- *.gmu.edu, d101vc9winf8ln.cloudfront.net -> download, verify, save LINK-ONLY (pool.link).
- web.archive.org -> normalize to raw id_ URL, download, verify, save LINK-ONLY.
- sites.google.com, docs.google.com, drive.google.com, github.com, gmu.box.com, archive.org
  -> download, verify, save COPY (pool.save).
- www.studocu.com, www.coursehero.com -> HINTS ONLY in MongoDB `syllabus_hints`;
  NEVER downloaded, fetched, linked, or stored.
"""

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import hashlib
import io
import logging
import os
import re
import time
from urllib.parse import unquote, urlsplit
import zipfile

import requests

from . import coverage, doc, docx, listings, rules, schedule, sources
from .forms import form_course, is_bare_form, is_full_syllabus, without_form
from .listings import MAX_FILE_BYTES, dept_of
from .names import instructor_in
from .parse import Row, parse_term
from .pool import text_full
from .schools import DEFAULT_SCHOOL
from .text import extract_text

log = logging.getLogger("scraper")

CUSTOM_SEARCH_URL = "https://www.googleapis.com/customsearch/v1"
# Tavily (tavily.com) replaces Google Custom Search, which closed to new projects and ends 2027-01-01.
# Free plan: 1,000 basic searches a month, no card. The run uses Tavily whenever TAVILY_API_KEY is set.
TAVILY_URL = "https://api.tavily.com/search"
TAVILY_DAILY_BUDGET = 30  # about 1,000 a month
TAVILY_MONTHLY_BUDGET = 950  # stays under the free 1,000
# Gemini answering with Google Search ("grounding"). The free plan gives Gemini 2.5 Flash-Lite up to
# 500 grounded requests a day, shared with 2.5 Flash; Gemini 3 models have none on the free plan
# (aistudio.google.com/docs/pricing, checked 2026-12-08). The API's other use (upload checks and
# summaries) shares the key, so search takes a small part.
GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
GEMINI_MODEL = "gemini-2.5-flash-lite"
GEMINI_DAILY_BUDGET = 25
GEMINI_MONTHLY_BUDGET = 700
GEMINI_GAP_SECONDS = 7.0
# Gemini's sources are links through Google's redirect; the run reads where each one points.
GROUNDING_REDIRECT_HOST = "vertexaisearch.cloud.google.com"
# More engines after Tavily, each on its own free plan and counters (checked 2026-12-08; no card on file,
# so a plan that runs out refuses requests instead of billing). "total" caps are for one-time grants.
SERPAPI_URL = "https://serpapi.com/search.json"  # Google results; 250 searches a month
EXA_URL = "https://api.exa.ai/search"  # Exa's own index; monthly free credit
SERPER_URL = "https://google.serper.dev/search"  # Google results; 2,500 searches once
JINA_URL = "https://s.jina.ai/"  # 10M tokens once, about 10,000 tokens a search
KEENABLE_URL = "https://api.keenable.ai/v1/search"  # free 100,000 requests/month
KEENABLE_PUBLIC_URL = "https://api.keenable.ai/v1/search/public"
DEFAULT_DAILY_BUDGET = 95
MAX_DAILY_BUDGET = 100
SEARCH_COOLDOWN_DAYS = 90
SEARCH_LOG_TTL_DAYS = 120
SEARCH_REJECT_TTL_DAYS = 180
MIN_DOWNLOAD_DELAY = 1.0
TEXT_HEAD = 6000  # where a syllabus names its course, section and instructor
DOWNLOAD_DEADLINE = 60  # seconds for one whole file
SOURCE_NAME = "gmu-search"

# Courses that almost never have a public syllabus (skipped in select_targets unless requested).
# Special topics courses are intentionally NOT skipped.
SKIP_TITLE_KEYWORDS = (
    "thesis",
    "dissertation",
    "independent study",
    "directed study",
    "directed reading",
    "individual study",
    "individualized study",
    "individual research",
    "individualized research",
    "mentored research",
    "scholarly project",
    "comprehensive exam",
    "qualifying exam",
    "qualifying research",
    "internship",
    "practicum",
    "externship",
    "field experience",
    "student teaching",
    "co-op",
    "continuous registration",
    "special registration",
    "private instruction",
    "individual instruction",
    "applied music",
)
SKIP_TITLE_RE = re.compile(
    r"\b(?:" + "|".join(re.escape(kw) for kw in SKIP_TITLE_KEYWORDS) + r")s?\b",
    re.I,
)
# "Research" only when the title is mainly research (not "Operations Research" or "Research Methods").
SKIP_RESEARCH_TITLE_RE = re.compile(
    r"^(?:research(?:\s+(?:in|on)\b.*)?|"
    r"(?:doctoral|graduate|undergraduate|directed|independent|individual|supervised|honors|senior|master'?s)\s+research)$",
    re.I,
)
SKIP_GRAD_NUMBER_SUFFIXES = ("796", "798", "799", "898", "899", "998", "999")
SKIP_DEPT_RE = re.compile(r"^\s*ZREG(?:\b|\d)", re.I)

DOCX_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
DOC_CONTENT_TYPE = doc.DOC_CONTENT_TYPE

SYLLABUS_KEYWORDS = (
    "grading",
    "office hours",
    "prerequisite",
    "schedule",
    "textbook",
    "course description",
    "learning outcomes",
    "attendance",
)
MIN_SYLLABUS_KEYWORDS = 2
MAX_FAILURES_IN_A_ROW = 3  # searches that fail one after another stop the run
# A syllabus is about one course (plus a few prerequisites or cross-listings). Catalogs and class
# schedules name hundreds, and match every keyword above, so a document naming more is skipped.
MAX_COURSES_NAMED = 15
COURSE_CODE_RE = re.compile(r"\b([A-Z]{2,4})\s?(\d{3})\b")
# Course lists, never syllabi: the catalog, the registrar's and schools' class schedules.
LISTING_HOSTS = {"catalog.gmu.edu", "registrar.gmu.edu", "schedule.gmu.edu", "patriotweb.gmu.edu"}
LISTING_PATH_RE = re.compile(r"/(schedules?|class-schedule|course-schedule|catalog|catalogarchive|requirements)(/|$)", re.I)

LIST_PAGE_RE = re.compile(r"syllabi(?:/index)?(?:\.html?)?/?$|/portfolio/.*\.html?$", re.I)

LINK_ONLY_HOSTS = {"d101vc9winf8ln.cloudfront.net"}
WAYBACK_HOST = "web.archive.org"
COPY_HOSTS = {
    "sites.google.com",
    "docs.google.com",
    "drive.google.com",
    "github.com",
    "gmu.box.com",
    "archive.org",
}
HINT_DOMAIN_SUFFIXES = ("studocu.com", "coursehero.com")

WAYBACK_RE = re.compile(
    r"^https?://web\.archive\.org/web/(?P<ts>\d{1,14})(?:[a-z]{2}_)?/(?P<orig>.+)$",
    re.I,
)
# Not "Section 504 of the Rehabilitation Act", which most syllabi quote.
SECTION_RE = re.compile(
    r"\b(?:section|sec\.?)\s*[:#-]?\s*(?!50[48]\b)(0?\d{2,3}|DL\d|H\d{2}|[A-Z]\d{2})\b(?!\s+of\b)",
    re.I,
)
CODE_SECTION_RE = re.compile(r"\b[A-Z]{2,4}[ -]?\d{3}\s?[-\u2013]\s?(0\d\d|DL\d|[A-Z]\d{2})\b")  # "NURS 701-001"
HOMEWORK_RE = re.compile(r"\b(?:home ?work|hw|problem set|assignment|quiz|exam|midterm|lab report)\s*#?\s*\d{1,2}\b(?!\s?(?:%|points|pts))"
                         r"|\bstudy guide\b|\bproblem set\b", re.I)


@dataclass(frozen=True)
class UnknownTerm:
    key: str = "0000-0"
    label: str = "Unknown term"


UNKNOWN_TERM = UnknownTerm()


def validate_budget(budget):
    """Refuses budgets outside [0, MAX_DAILY_BUDGET] to protect the 100/day free quota."""
    if isinstance(budget, bool) or not isinstance(budget, int):
        raise ValueError(f"search budget must be an integer (got {budget!r})")
    if budget < 0 or budget > MAX_DAILY_BUDGET:
        raise ValueError(f"search budget must be between 0 and {MAX_DAILY_BUDGET} (got {budget})")
    return budget


def classify_host(url):
    """Returns 'hint', 'wayback', 'link', 'copy', or None for an unsupported host."""
    host = (urlsplit(url).hostname or "").lower().rstrip(".")
    if not host:
        return None
    if any(host == suffix or host.endswith(f".{suffix}") for suffix in HINT_DOMAIN_SUFFIXES):
        return "hint"
    if host == WAYBACK_HOST:
        # Judge an archived copy by the page it archived: Studocu or Course Hero stays a hint,
        # an unsupported site is skipped.
        match = WAYBACK_RE.match((url or "").strip())
        if not match:
            return None
        inner = classify_host(match.group("orig"))
        if inner == "hint":
            return "hint"
        return "wayback" if inner in ("link", "copy") else None
    if host in NO_SYLLABUS_HOSTS:
        return None
    if host == "gmu.edu" or host.endswith(".gmu.edu") or host in LINK_ONLY_HOSTS:
        return "link"
    if host in COPY_HOSTS or host.endswith(".github.io"):
        return "copy"
    return None


def is_listing_page(url):
    """True for the course catalog and class schedule pages, which name many courses."""
    match = WAYBACK_RE.match((url or "").strip())
    if match:
        return is_listing_page(match.group("orig"))
    parts = urlsplit(url)
    host = (parts.hostname or "").lower().rstrip(".").removeprefix("www.")
    path = parts.path or ""
    if host in LISTING_HOSTS or LISTING_PATH_RE.search(path):
        return True
    # A program's own pages, lists of syllabi, and the pages of a student's portfolio, which describe their courses.
    if host == "science.gmu.edu" and path.startswith("/academics/") or LIST_PAGE_RE.search(path):
        return True
    # "economics.gmu.edu/courses/econ306": the catalog's text again. Old course home pages have other addresses.
    if host.endswith(".gmu.edu") and re.search(r"^/courses/[a-z]{2,4}-?\d{3}(?:/course_sections/\d+)?$", path):
        return True
    if host == "cehd.gmu.edu" and re.search(r"^/courses/[A-Za-z]{2,5}-\d{3}(?:/|$)", path, re.I):
        return True
    return False


# Look like course codes but aren't: sections, rooms, labs, standards, HTTP statuses.
NOT_SUBJECTS = {
    "SEC", "CRN", "LAB", "REC", "RM", "ROOM", "BLDG", "HALL", "RFC", "HTTP", "IEEE", "ISO", "USC",
    "CFR", "FIG", "CH", "PP", "VOL", "NO", "ID", "ERR", "PG", "PAGE", "STE", "SUITE", "EXT", "AM", "PM",
}


def courses_named(text):
    """How many different course codes ("CS 310", "LAW011") a text names."""
    return len({f"{subj}{num}" for subj, num in COURSE_CODE_RE.findall(text or "") if subj not in NOT_SUBJECTS})


def names_course(text, compact_code):
    """True when the text names the course itself: "CS 310", "CS-310" or "CS310", any case."""
    match = re.match(r"^([A-Za-z]+)(\d+[A-Za-z]?)$", compact_code or "")
    if not match:
        return False
    subj, num = match.groups()
    pattern = rf"(?<![A-Za-z]){re.escape(subj)}[\s\-]*{re.escape(num)}(?![0-9])"
    return re.search(pattern, text or "", re.I) is not None


def normalize_wayback_url(url):
    """Converts a web.archive.org capture URL to its raw id_ form, or None if not a capture URL."""
    match = WAYBACK_RE.match((url or "").strip())
    if not match:
        return None
    return f"https://web.archive.org/web/{match.group('ts')}id_/{match.group('orig')}"


EXCLUDE_DOMAINS = (
    "studocu.com",
    "coursehero.com",
    "catalog.gmu.edu",
    "registrar.gmu.edu",
    # GMU hosts that came back hundreds of times in search with no syllabus (search_rejects, 2026-12):
    # transfer guides, degree plans, library guides, and Mason Online course lists.
    "advancesuccess.gmu.edu",
    "advising.gmu.edu",
    "infoguides.gmu.edu",
    "masononline.gmu.edu",
    "transferguide.admissions.gmu.edu",
    "listings.jobs.gmu.edu",
    "gmu-preview.courseleaf.com",
)
# Hosts to drop from results and leave out of queries (search engines have no exclude list).
NO_SYLLABUS_HOSTS = frozenset(EXCLUDE_DOMAINS[4:])


def _short_title(title, max_words=5):
    """Drops punctuation and keeps at most the first `max_words` words of a course title."""
    cleaned = re.sub(r"['\u2019]", "", title or "")
    cleaned = re.sub(r"[^\w\s]", " ", cleaned)
    return " ".join(cleaned.split()[:max_words])


def build_queries(code, school=DEFAULT_SCHOOL):
    """Returns (primary_query, fallback_query) for a course code like 'CS 310'."""
    display = coverage.display_code(code)
    compact = re.sub(r"\s+", "", display)
    if (school or DEFAULT_SCHOOL).strip().lower() != DEFAULT_SCHOOL:
        return (f'"{display}" syllabus', f"{compact} syllabus")
    return (
        f'"{display}" syllabus "George Mason"',
        f"{compact} syllabus gmu",
    )


def build_engine_queries(code, *, engine="Google", title="", school=DEFAULT_SCHOOL, requested=False,
                         instructors=()):
    """Builds the ordered query list for `engine` and `code`; later queries run only while the
    earlier ones saved nothing. `instructors` are names from the schedule of classes."""
    school_key = (school or DEFAULT_SCHOOL).strip().lower()
    if school_key != DEFAULT_SCHOOL:
        primary, fallback = build_queries(code, school=school_key)
        return (primary, fallback) if engine in ("Google", "Tavily") and requested else (primary,)

    display = coverage.display_code(code)
    compact = re.sub(r"\s+", "", display)
    short = _short_title(title)
    title_part = f" {short}" if short else ""

    if engine in ("SerpApi", "Serper", "Jina"):
        return (
            f'("{display}" OR {compact}){title_part} syllabus (GMU OR "George Mason") '
            f"-site:studocu.com -site:coursehero.com -site:catalog.gmu.edu -site:advancesuccess.gmu.edu "
            f"-site:advising.gmu.edu",
        )
    if engine == "Tavily":
        primary = f"{display}{title_part} syllabus George Mason University GMU"
        return (primary, f"{compact} syllabus gmu") if requested else (primary,)
    if engine == "Exa":
        return (f"Course syllabus for George Mason University (GMU) {display}{title_part}",)
    if engine == "Keenable":
        # Keenable's free quota is large, so a course also gets a query per recent instructor.
        # (It ignores filetype: and site: below gmu.edu, 2026-12-11.)
        queries = [f'"{display}"{title_part} syllabus site:gmu.edu']
        queries += [f'"{display}" {name.split()[-1]} syllabus "George Mason"' for name in list(instructors)[:2]
                    if name.split()]
        return tuple(queries)

    primary, fallback = build_queries(display, school=school_key)
    return (primary, fallback) if engine == "Google" else (primary,)


OPENING = 1500  # characters
SEARCH_PARTS = 2  # of forms.PARTS; 1 for a file that calls itself a syllabus
CUT_SHORT = re.compile(r"%(?:23|3f)", re.I)


def opens_with(text, compact_code):
    """True when the course's number is near the top: further down it can be a prerequisite."""
    number = re.search(r"\d+", compact_code).group()
    return re.search(rf"(?<!\d){number}(?!\d)", (text or "")[:OPENING]) is not None


def detect_file_type(data, url, header_content_type=None):
    """Detects PDF, DOCX, DOC, or HTML within MAX_FILE_BYTES. Returns content-type string or None."""
    if not data or len(data) > MAX_FILE_BYTES:
        return None
    if data.startswith(b"%PDF-"):
        return "application/pdf"
    if data.startswith(b"PK\x03\x04"):
        try:
            with zipfile.ZipFile(io.BytesIO(data)) as zf:
                if "word/document.xml" in zf.namelist():
                    return DOCX_CONTENT_TYPE
        except zipfile.BadZipFile:
            return None
        return None
    if doc.is_doc(data, url, header_content_type):
        return DOC_CONTENT_TYPE
    head = data[:512].lstrip().lower()
    path = urlsplit(url).path.lower()
    hdr = (header_content_type or "").split(";", 1)[0].strip().lower()
    if head.startswith((b"<!doctype html", b"<html")) or path.endswith((".html", ".htm")) or hdr == "text/html":
        return "text/html; charset=utf-8"
    if hdr == DOC_CONTENT_TYPE and not head.startswith(b"<"):
        return DOC_CONTENT_TYPE
    return None


def extract_docx_text(data):
    page = docx.to_html(data)
    if not page:
        log.warning("Couldn't read DOCX text")
        return ""
    return extract_text(page, "text/html").removeprefix("Syllabus ")  # the page's own title


def extract_document_text(data, content_type):
    if content_type == DOCX_CONTENT_TYPE:
        return extract_docx_text(data)
    return extract_text(data, content_type)


def is_syllabus_text(text):
    """True when extracted text contains at least MIN_SYLLABUS_KEYWORDS syllabus markers and isn't a
    course approval form with no syllabus attached."""
    lower = (text or "").lower()
    if "syllab" not in lower[:1500] and HOMEWORK_RE.search(lower[:200]):
        return False  # one assignment, with its own grading and rules
    matches = sum(1 for kw in SYLLABUS_KEYWORDS if kw in lower)
    return matches >= MIN_SYLLABUS_KEYWORDS and not is_bare_form(text)


def compute_text_hash(text):
    normalized = re.sub(r"\s+", " ", (text or "")).strip().lower()
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest()


def verify_syllabus(data, url, compact_code, header_content_type=None):
    """Validates file type, size, course mention, and syllabus keywords.
    Returns (content_type, text, text_hash) or None."""
    content_type = detect_file_type(data, url, header_content_type=header_content_type)
    if not content_type:
        return None

    text = extract_document_text(data, content_type)
    if not text:
        return None

    # The subject and number together: "IT 310" or "Room 310" is not CS 310.
    if not names_course(text, compact_code):
        return None
    if form_course(text) not in (None, compact_code):
        return None  # an approval form for another course, which only lists this one

    if not is_syllabus_text(text):
        return None

    # A syllabus opens with its course and says how it runs. Committee minutes, program sheets, a CV or the
    # syllabus of a course that needs this one name it further down.
    own = without_form(text)
    if form_course(text) != compact_code and not opens_with(own, compact_code):
        return None
    if not is_full_syllabus(own, 1 if "syllabus" in own[:OPENING].lower() else SEARCH_PARTS):
        return None

    if courses_named(text) > MAX_COURSES_NAMED:
        return None  # a catalog or schedule, not one course's syllabus

    return content_type, text, compute_text_hash(text)


def parse_term_from_result(text, snippet="", title="", url=""):
    """Parses Term from syllabus text, falling back to snippet/title/url, else UNKNOWN_TERM."""
    for candidate in (text, snippet, title, url):
        term = parse_term(candidate or "")
        if term:
            return term
    return UNKNOWN_TERM


def section_in(text):
    """The section the top of a syllabus names ("002"), or None."""
    head = (text or "")[:TEXT_HEAD]
    match = SECTION_RE.search(head) or CODE_SECTION_RE.search(head)
    return match.group(1).upper() if match else None


def _as_utc(dt):
    if isinstance(dt, str):
        dt = datetime.fromisoformat(dt)
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


class BudgetTracker:
    """Tracks daily search API usage in MongoDB `search_usage` ("2026-11-28" for Google,
    "tavily:2026-11-28" for Tavily, which also has a monthly cap kept under "tavily:2026-11")."""

    def __init__(self, db, limit=DEFAULT_DAILY_BUDGET, today=None, prefix="", monthly_limit=None, total_limit=None,
                 max_daily=MAX_DAILY_BUDGET):
        self.db = db
        # max_daily: Google's 100 a day by default; the other engines pass their own daily cap.
        if int(limit) < 0:
            raise ValueError(f"search budget must not be negative (got {limit})")
        self.limit = min(int(limit), max_daily)
        day = today if today is not None else datetime.now(timezone.utc).date()
        self.day_key = prefix + day.strftime("%Y-%m-%d")
        self.month_key = prefix + day.strftime("%Y-%m")
        self.monthly_limit = monthly_limit
        self.total_key = prefix + "total"
        self.total_limit = total_limit
        self.day = day

    def _count(self, key):
        doc = self.db["search_usage"].find_one({"_id": key})
        return int((doc or {}).get("queries", 0))

    def used(self):
        return self._count(self.day_key)

    def remaining(self):
        left = max(0, self.limit - self.used())
        if self.monthly_limit is not None:
            left = min(left, max(0, self.monthly_limit - self._count(self.month_key)))
        if self.total_limit is not None:
            left = min(left, max(0, self.total_limit - self._count(self.total_key)))
        return left

    def can_spend(self):
        return self.remaining() > 0

    def out_until(self):
        """None while queries are left, else when our counters allow more: "until 2027-01-01", or
        "for good (one-time quota)". Days and months are UTC; a provider's own month may start on
        another day."""
        if self.can_spend():
            return None
        if self.total_limit is not None and self._count(self.total_key) >= self.total_limit:
            return "for good (one-time quota)"
        if self.monthly_limit is not None and self._count(self.month_key) >= self.monthly_limit:
            return f"until {(self.day.replace(day=1) + timedelta(days=32)).replace(day=1):%Y-%m-%d}"
        return f"until {self.day + timedelta(days=1):%Y-%m-%d}"

    def spend(self):
        if not self.can_spend():
            return False
        self.db["search_usage"].update_one(
            {"_id": self.day_key},
            {"$inc": {"queries": 1}},
            upsert=True,
        )
        if self.monthly_limit is not None:
            self.db["search_usage"].update_one({"_id": self.month_key}, {"$inc": {"queries": 1}}, upsert=True)
        if self.total_limit is not None:
            self.db["search_usage"].update_one({"_id": self.total_key}, {"$inc": {"queries": 1}}, upsert=True)
        return True


# How far back course page views count as demand (analytics_daily, one document per day).
DEMAND_DAYS = 90


def _course_level(display):
    """100 for 'CS 110', 300 for 'CS 310', 600 for 'CS 695'. Numbers under 100 (non-credit, like
    'AE 010') and codes without a number sort last."""
    match = re.search(r"\d+", display or "")
    number = int(match.group()) if match else 0
    return min(number // 100, 9) * 100 if number >= 100 else 999


def _demand(db, school, now):
    """Student demand for courses: {display code: (requests, page views)}.

    Requests come from the "Request this syllabus" button (syllabus_requests), views from the
    site's per-course counters over the last DEMAND_DAYS days (analytics_daily). Counts only."""
    demand = {}

    def add(code, requests=0, views=0):
        if not coverage._code_belongs_to_school(code, school):
            return
        display = coverage.display_code(code)
        old = demand.get(display, (0, 0))
        demand[display] = (old[0] + requests, old[1] + views)

    for doc in db["syllabus_requests"].find({}, {"count": 1}):
        add(str(doc.get("_id", "")), requests=int(doc.get("count") or 0))
    since = (now - timedelta(days=DEMAND_DAYS)).strftime("%Y-%m-%d")
    for doc in db["analytics_daily"].find({"_id": {"$gte": since}}, {"courses": 1}):
        for key, n in (doc.get("courses") or {}).items():
            # Keys are stored escaped (see the API's encodeKey): "." -> %2E, "%" -> %25.
            code = key.replace("%24", "$").replace("%2E", ".").replace("%25", "%")
            add(code, views=int(n or 0))
    return demand


def _ensure_ttl_index(db, collection_name, field, days):
    """Creates a TTL index on `collection_name`.`field` once per db instance, guarded."""
    # Keyed by the db object itself (not id(), which Python reuses after garbage collection).
    key = (collection_name, field)
    done = getattr(db, "_ttl_indexes_ensured", None)
    if done is None:
        done = set()
        try:
            setattr(db, "_ttl_indexes_ensured", done)
        except (AttributeError, TypeError):
            pass
    if key in done:
        return
    col = db[collection_name]
    if hasattr(col, "create_index"):
        try:
            col.create_index(field, expireAfterSeconds=days * 86400)
        except Exception as err:  # noqa: BLE001
            log.warning("Could not create TTL index on %s.%s: %s", collection_name, field, err)
    done.add(key)


def _should_skip_course(display, title=""):
    """True for courses that almost never have a public syllabus (by catalog title, ZREG, or number)."""
    if SKIP_DEPT_RE.match(display or ""):
        return True
    title = (title or "").strip()
    if title and (SKIP_TITLE_RE.search(title) or SKIP_RESEARCH_TITLE_RE.match(title)):
        return True
    match = re.search(r"\d+", display or "")
    if match:
        num_str = match.group()
        num = int(num_str)
        if num < 100:
            return True
        if num >= 500 and num_str.endswith(SKIP_GRAD_NUMBER_SUFFIXES):
            return True
    return False


def _course_titles(db, school):
    """Returns {canonical_code: title} from the `courses` collection."""
    titles = {}
    for doc in db["courses"].find({}, {"_id": 1, "title": 1}):
        cid = doc.get("_id")
        if cid and doc.get("title"):
            titles[coverage.canonical_code(cid, school=school)] = doc["title"]
    return titles


def _course_dept(course):
    m = re.match(r"^\s*(?:[a-z]+:)?([A-Za-z]+)", str(course or ""))
    return m.group(1).upper() if m else ""


def dry_departments(db, now=None, days=14, min_queries=12):
    """Returns {dept: queries} for departments with >= min_queries and 0 saved in the last `days` days."""
    now = now if now is not None else datetime.now(timezone.utc)
    since = now - timedelta(days=days)
    queries = {}
    saved = {}
    for doc in db["search_log"].find({"at": {"$gte": since}}):
        dept = _course_dept(doc.get("course"))
        if not dept:
            continue
        queries[dept] = queries.get(dept, 0) + 1
        saved[dept] = saved.get(dept, 0) + int(doc.get("saved") or 0)
    return {
        dept: q
        for dept, q in sorted(queries.items())
        if q >= min_queries and saved.get(dept, 0) == 0
    }


def select_targets(db, school=DEFAULT_SCHOOL, now=None, cooldown_days=SEARCH_COOLDOWN_DAYS, text_db=None):
    """Returns uncovered course display codes in the order worth searching, skipping courses
    searched within `cooldown_days` and low-yield courses (thesis/internship/etc., unless requested).
    The daily search budget is small (about 30 queries), so:

    1. courses students asked for (most requests first),
    2. then courses students opened (most page views first),
    3. then the rest with departments taking turns (each department's first missing course, then
       each one's second, ...), so every department gets syllabi; within a turn, departments with
       the smallest share of courses covered go first (0% departments like ME before 80% ones),
       and each department offers its lowest-numbered (intro) course first.
    """
    return _plan_targets(db, school=school, now=now, cooldown_days=cooldown_days, text_db=text_db)[0]


def _plan_targets(db, school=DEFAULT_SCHOOL, now=None, cooldown_days=SEARCH_COOLDOWN_DAYS, text_db=None):
    """select_targets' list, plus when each eligible course on cooldown was last searched."""
    school = (school or DEFAULT_SCHOOL).strip().lower()
    now = now if now is not None else datetime.now(timezone.utc)
    cutoff = now - timedelta(days=cooldown_days)

    cov = coverage.get_or_compute_coverage(db, school=school, now=now, text_db=text_db)
    demand = _demand(db, school, now)
    dry = dry_departments(db, now=now)

    titles = _course_titles(db, school)

    candidates = []
    skipped_low_yield = 0
    dry_depts_moved = set()
    # Read at once: one lookup per missing course took minutes against Atlas.
    states = {doc["_id"]: doc for doc in db["search_state"].find({})}
    waiting = {}
    for dept in cov.get("departments") or []:
        size = dept.get("courses", 0)
        covered_share = (dept.get("withSyllabi", 0) / size) if size else 1.0
        turn = 0  # how many of this department's courses came before
        for code in sorted(dept.get("missingCourses") or [], key=coverage.natural_sort_key):
            display = coverage.display_code(code)
            requests_, views = demand.get(display, (0, 0))
            title = titles.get(coverage.canonical_code(display, school=school), "")
            low_yield = requests_ == 0 and _should_skip_course(display, title)
            state = states.get(f"{school}:{display}")
            # Only searches the API answered count; rows without "ok" (from runs whose
            # API calls all failed) must not hide the course for the cooldown period.
            if state and state.get("ok") and state.get("lastSearched") is not None:
                if _as_utc(state["lastSearched"]) > cutoff:
                    if not low_yield:
                        waiting[display] = _as_utc(state["lastSearched"])
                    continue
            if low_yield:
                skipped_low_yield += 1
                continue
            turn += 1
            dept_code = _course_dept(display)
            is_dry = 1 if dept_code in dry else 0
            if is_dry:
                dry_depts_moved.add(dept_code)
            candidates.append(
                (-requests_, -views, is_dry, turn, round(covered_share, 3), -size, coverage.natural_sort_key(display), display)
            )
    if skipped_low_yield:
        log.info("search: skipped %d low-yield courses (thesis/internship/research/etc.)", skipped_low_yield)
    if dry_depts_moved:
        log.info("search: moved %d dry department(s) back (%s)", len(dry_depts_moved), ", ".join(sorted(dry_depts_moved)))
    candidates.sort()
    seen, targets = set(), []
    for *_, display in candidates:
        if display not in seen:
            seen.add(display)
            targets.append(display)
    return targets, waiting


def _no_targets_note(waiting):
    """Why there is nothing to search, for the log and the report."""
    if not waiting:
        return "no course to search: no eligible course is missing a syllabus"
    due = min(waiting.values()) + timedelta(days=SEARCH_COOLDOWN_DAYS)
    return (f"no course to search: all {len(waiting)} eligible courses without a syllabus were searched in the "
            f"last {SEARCH_COOLDOWN_DAYS} days; the first is due again on {due:%Y-%m-%d}")


def mark_searched(db, school, code, now=None):
    display = coverage.display_code(code)
    now = now if now is not None else datetime.now(timezone.utc)
    doc = {
        "_id": f"{school}:{display}",
        "school": school,
        "code": display,
        "lastSearched": now,
        "ok": True,
    }
    db["search_state"].replace_one({"_id": doc["_id"]}, doc, upsert=True)


def save_hint(db, school, code, url, title, snippet, host, now=None):
    """Records a hint-only result (e.g. Studocu / CourseHero) without fetching its file."""
    display = coverage.display_code(code)
    now = now if now is not None else datetime.now(timezone.utc)
    doc = {
        "code": display,
        "school": school,
        "url": url,
        "title": title or "",
        "snippet": snippet or "",
        "host": host,
        "foundAt": now,
    }
    db["syllabus_hints"].update_one({"code": display, "url": url}, {"$set": doc}, upsert=True)


class SearchError(Exception):
    """A Custom Search API call that did not return results.

    `fatal` is True when every later query would fail the same way (bad key or engine id,
    API not enabled, quota used up), so the run stops instead of spending its budget."""

    FATAL_STATUSES = (400, 401, 402, 403, 429, 432, 433)  # 432/433: Tavily plan or spending limit reached

    def __init__(self, status, message=""):
        self.status = status
        self.message = message
        self.fatal = status in self.FATAL_STATUSES
        super().__init__(f"{status}: {message}" if message else str(status))


def _api_error_message(res):
    """Google's reason from a failed API response, e.g. 'API key not valid. Please pass a valid API key. (badRequest)'."""
    try:
        err = (res.json() or {}).get("error") or {}
    except (ValueError, AttributeError, TypeError):
        return ""
    if not isinstance(err, dict):
        return str(err)[:300]
    message = str(err.get("message") or "")
    reasons = [d.get("reason") for d in err.get("errors") or [] if isinstance(d, dict) and d.get("reason")]
    if reasons:
        message = f"{message} ({', '.join(reasons)})" if message else ", ".join(reasons)
    return message[:300]


def google_search(session, query, api_key, cx, num=10):
    """Executes one Google Custom Search JSON API query and returns its `items` list.

    Raises SearchError when the API does not answer with results."""
    try:
        res = session.get(
            CUSTOM_SEARCH_URL,
            params={"key": api_key, "cx": cx, "q": query, "num": num},
            timeout=30,
        )
    except requests.RequestException as err:
        raise SearchError("no response", err.__class__.__name__) from None
    if res is None:
        raise SearchError("no response")
    if res.status_code != 200:
        raise SearchError(res.status_code, _api_error_message(res))
    try:
        payload = res.json()
    except ValueError:
        raise SearchError("invalid JSON") from None
    return (payload or {}).get("items") or []


def tavily_search(session, query, api_key, num=10, exclude_domains=None):
    """One Tavily basic search (1 credit). Returns its results shaped like Google's items
    (link, title, snippet), so the rest of the run treats both the same.

    Raises SearchError when the API does not answer with results."""
    body = {"query": query, "max_results": num, "search_depth": "basic"}
    if exclude_domains:
        body["exclude_domains"] = list(exclude_domains)
    try:
        res = session.post(
            TAVILY_URL,
            json=body,
            headers={"Authorization": f"Bearer {api_key}"},
            timeout=30,
        )
    except requests.RequestException as err:
        raise SearchError("no response", err.__class__.__name__) from None
    if res is None:
        raise SearchError("no response")
    if res.status_code != 200:
        try:
            detail = str(((res.json() or {}).get("detail") or {}).get("error") or "")[:300]
        except (ValueError, AttributeError, TypeError):
            detail = ""
        raise SearchError(res.status_code, detail)
    try:
        payload = res.json()
    except ValueError:
        raise SearchError("invalid JSON") from None
    return [
        {"link": r.get("url") or "", "title": r.get("title") or "", "snippet": r.get("content") or ""}
        for r in (payload or {}).get("results") or []
        if isinstance(r, dict)
    ]


def _items(rows, link="link", title="title", snippet="snippet"):
    """Results of any engine as Google-style items (link, title, snippet)."""
    return [
        {"link": str(r.get(link) or ""), "title": str(r.get(title) or ""), "snippet": str(r.get(snippet) or "")}
        for r in rows or []
        if isinstance(r, dict) and r.get(link)
    ]


def _call(send, parse):
    """Runs one engine request: SearchError when it can't be sent or doesn't answer 200 with JSON."""
    try:
        res = send()
    except requests.RequestException as err:
        raise SearchError("no response", err.__class__.__name__) from None
    if res is None:
        raise SearchError("no response")
    if res.status_code != 200:
        try:
            body = res.json() or {}
            detail = body.get("error") or body.get("message") or body.get("detail") or ""
            if isinstance(detail, dict):
                detail = detail.get("message") or detail.get("error") or ""
        except (ValueError, AttributeError, TypeError):
            detail = ""
        raise SearchError(res.status_code, str(detail)[:300])
    try:
        payload = res.json() or {}
    except ValueError:
        raise SearchError("invalid JSON") from None
    return parse(payload)


def serpapi_search(session, query, api_key, num=10):
    """One SerpApi Google search (1 of the plan's searches)."""
    return _call(
        lambda: session.get(
            SERPAPI_URL,
            params={"engine": "google", "q": query, "num": num, "gl": "us", "hl": "en", "api_key": api_key},
            timeout=30,
        ),
        lambda p: _items(p.get("organic_results"))[:num],
    )


def exa_search(session, query, api_key, num=10, exclude_domains=None):
    """One Exa search, links and titles only (the cheapest kind)."""
    body = {"query": query, "numResults": num}
    if exclude_domains:
        body["excludeDomains"] = list(exclude_domains)
    return _call(
        lambda: session.post(EXA_URL, json=body, headers={"x-api-key": api_key}, timeout=30),
        lambda p: _items(p.get("results"), link="url", snippet="text")[:num],
    )


def serper_search(session, query, api_key, num=10):
    """One Serper Google search."""
    return _call(
        lambda: session.post(
            SERPER_URL,
            json={"q": query, "num": num, "gl": "us", "hl": "en"},
            headers={"X-API-KEY": api_key},
            timeout=30,
        ),
        lambda p: _items(p.get("organic"))[:num],
    )


def jina_search(session, query, api_key, num=10):
    """One Jina search, without page contents (fewer tokens)."""
    return _call(
        lambda: session.get(
            JINA_URL,
            params={"q": query, "num": num},
            headers={"Authorization": f"Bearer {api_key}", "Accept": "application/json", "X-Respond-With": "no-content"},
            timeout=60,
        ),
        lambda p: _items(p.get("data"), link="url", snippet="description")[:num],
    )


def keenable_search(session, query, api_key=None, num=20, exclude_domains=None):
    """One Keenable search without fetching page contents (uses /public when api_key is empty)."""
    body = {"query": query, "max_results": num}
    if exclude_domains:
        body["exclude_domains"] = list(exclude_domains)
    url = KEENABLE_URL if api_key else KEENABLE_PUBLIC_URL
    headers = {"X-API-Key": api_key} if api_key else {"X-Keenable-Title": "Syllabus Searcher"}
    return _call(
        lambda: session.post(url, json=body, headers=headers, timeout=30),
        lambda p: _items(p.get("results"), link="url")[:num],
    )


# Engines after Tavily, in order: (name, env var, function, daily cap, monthly cap, lifetime cap).
MORE_ENGINES = (
    ("SerpApi", "SERPAPI_API_KEY", serpapi_search, 10, 240, None),
    ("Exa", "EXA_API_KEY", exa_search, 60, 1500, None),
    # One-time grants: the daily cap only sets how fast they are used (coverage push, 2026-12-08).
    ("Serper", "SERPER_API_KEY", serper_search, 300, None, 2400),
    ("Jina", "JINA_API_KEY", jina_search, 150, None, 900),
    # free 100,000 requests/month; the daily cap is set by run time, not quota.
    # Up to three queries a course; 1,500 a day stays well under the free 100,000 a month.
    ("Keenable", "KEENABLE_API_KEY", keenable_search, 1500, 95000, None),
)


GEMINI_PROMPT = (
    "Use Google Search to find the course syllabus for this George Mason University course: {query}. "
    "Look for the syllabus file or page itself (PDF, Word or web page), for example on gmu.edu or an "
    "instructor's site. Reply with one line per syllabus you found."
)


def _resolve_grounding_link(session, uri):
    """The page a Gemini source link redirects to, without opening it ('' when it can't be read)."""
    if urlsplit(uri).hostname != GROUNDING_REDIRECT_HOST:
        return uri
    try:
        res = session.get(uri, allow_redirects=False, timeout=15)
    except requests.RequestException:
        return ""
    headers = getattr(res, "headers", None) or {}
    target = headers.get("Location") or headers.get("location") or ""
    return target if target.startswith(("http://", "https://")) else ""


def gemini_search(session, query, api_key, model=GEMINI_MODEL, num=10):
    """One Gemini request with Google Search turned on. Returns the web sources it used, shaped like
    Google's items (link, title, snippet). Only those sources are kept, never links written in the
    answer text, so every link is a page Google really returned.

    Raises SearchError when the API does not answer with results."""
    try:
        res = session.post(
            GEMINI_URL.format(model=model),
            json={"contents": [{"parts": [{"text": GEMINI_PROMPT.format(query=query)}]}],
                  "tools": [{"google_search": {}}]},
            headers={"x-goog-api-key": api_key},
            timeout=60,
        )
    except requests.RequestException as err:
        raise SearchError("no response", err.__class__.__name__) from None
    if res is None:
        raise SearchError("no response")
    if res.status_code != 200:
        raise SearchError(res.status_code, _api_error_message(res))
    try:
        payload = res.json() or {}
    except ValueError:
        raise SearchError("invalid JSON") from None
    items, seen = [], set()
    for candidate in payload.get("candidates") or []:
        chunks = ((candidate or {}).get("groundingMetadata") or {}).get("groundingChunks") or []
        for chunk in chunks:
            web = (chunk or {}).get("web") or {}
            uri = str(web.get("uri") or "")
            if not uri or uri in seen:
                continue
            seen.add(uri)
            link = _resolve_grounding_link(session, uri)
            if link:
                items.append({"link": link, "title": str(web.get("title") or ""), "snippet": ""})
            if len(items) >= num:
                return items
    return items


def _download(session, url, delay, sleep, robots=None):
    """Politely downloads a single candidate URL. Returns (bytes, content_type_header, status); no bytes when it
    failed, with status 0 when there was no complete answer."""
    sleep(max(MIN_DOWNLOAD_DELAY, delay))
    if robots:
        robots.wait(url)
    try:
        res = session.get(url, timeout=30, stream=True)
        final = getattr(res, "url", None) or url
        if res.status_code == 200 and final != url and (
                classify_host(final) in (None, "hint") or (robots and not robots.allowed(final))):
            res.close()
            return None, None, 404  # moved to a page we don't read
        if res.status_code != 200:
            res.close()
            return None, None, res.status_code
        sources.read_within(res, DOWNLOAD_DEADLINE, max_bytes=MAX_FILE_BYTES)
        return res.content, (res.headers or {}).get("Content-Type"), 200
    except sources.TooBig:
        return None, None, 413
    except requests.RequestException:
        return None, None, 0


def _reject_id(url, course):
    return f"{course}|{url}"


def _is_rejected(db, url, course):
    return db["search_rejects"].find_one({"_id": _reject_id(url, course)}) is not None


def _record_reject(db, url, course, now):
    _ensure_ttl_index(db, "search_rejects", "at", SEARCH_REJECT_TTL_DAYS)
    rid = _reject_id(url, course)
    db["search_rejects"].replace_one(
        {"_id": rid},
        {"_id": rid, "url": url, "course": course, "at": now},
        upsert=True,
    )


def _log_search_query(db, *, engine, school, course, query, results, saved, hints, at, saved_urls=None,
                      skipped=None):
    _ensure_ttl_index(db, "search_log", "at", SEARCH_LOG_TTL_DAYS)
    db["search_log"].insert_one({
        "engine": engine,
        "school": school,
        "course": course,
        "query": query,
        "results": results,
        "saved": saved,
        "hints": hints,
        "saved_urls": list(saved_urls or []),
        "skipped": dict(skipped or {}),
        "at": at,
    })


def hit_rates(db, days=7, now=None):
    """Returns per-engine {queries, saved, rate} from `search_log` over the last `days` days."""
    now = now if now is not None else datetime.now(timezone.utc)
    since = now - timedelta(days=days)
    stats = {}
    for doc in db["search_log"].find({"at": {"$gte": since}}):
        eng = doc.get("engine") or "unknown"
        entry = stats.setdefault(eng, {"queries": 0, "saved": 0, "rate": 0.0})
        entry["queries"] += 1
        entry["saved"] += int(doc.get("saved") or 0)
    for entry in stats.values():
        q = entry["queries"]
        entry["rate"] = entry["saved"] / q if q else 0.0
    return stats


ENGINE_MIN_QUERIES_FOR_RANK = 20


def _order_engines(engines, rates, name_fn=lambda e: e["name"]):
    """Orders non-fallback engines: <20 queries first (original order), >=20 sorted by 7d hit rate desc."""
    indexed = list(enumerate(engines))
    indexed.sort(
        key=lambda pair: (
            (1, -rates[name_fn(pair[1])]["rate"], pair[0])
            if (rates.get(name_fn(pair[1])) or {}).get("queries", 0) >= ENGINE_MIN_QUERIES_FOR_RANK
            else (0, pair[0])
        )
    )
    return [eng for _, eng in indexed]


def _quota_specs():
    specs = [
        ("Tavily", "tavily:", TAVILY_DAILY_BUDGET, TAVILY_MONTHLY_BUDGET, None, False),
    ]
    for name, _env, _fn, daily, monthly, total in MORE_ENGINES:
        specs.append((name, name.lower() + ":", daily, monthly, total, False))
    specs.append(("Gemini", "gemini:", GEMINI_DAILY_BUDGET, GEMINI_MONTHLY_BUDGET, None, True))
    specs.append(("Google", "", DEFAULT_DAILY_BUDGET, None, None, True))
    return specs


def search_report(db, *, run_started, now=None, days=7, note=""):
    """Builds a compact markdown search report from `search_log` and `search_usage`.
    `note` says why the run stopped searching, if it ran out of courses."""
    now = now if now is not None else datetime.now(timezone.utc)
    since = now - timedelta(days=days)
    today = now.date()

    run_stats = {}
    for doc in db["search_log"].find({"at": {"$gte": run_started}}):
        eng = doc.get("engine") or "unknown"
        entry = run_stats.setdefault(eng, {"queries": 0, "results": 0, "saved": 0, "hints": 0})
        entry["queries"] += 1
        entry["results"] += int(doc.get("results") or 0)
        entry["saved"] += int(doc.get("saved") or 0)
        entry["hints"] += int(doc.get("hints") or 0)

    run_skips = {}
    for doc in db["search_log"].find({"at": {"$gte": run_started}}):
        for why, n in (doc.get("skipped") or {}).items():
            run_skips[why] = run_skips.get(why, 0) + int(n or 0)

    lines = ["## This run"]
    if run_stats:
        for eng, s in sorted(run_stats.items()):
            rate = s["saved"] / s["queries"] if s["queries"] else 0.0
            lines.append(
                f"- {eng}: {s['queries']} queries, {s['results']} results, "
                f"{s['saved']} saved, {s['hints']} hints ({rate:.1%})"
            )
    else:
        lines.append("- (none)")
    if note:
        lines.append(f"- {note[0].upper()}{note[1:]}")

    if run_skips:
        lines.append("- Skipped results: " + ", ".join(
            f"{why} {n}" for why, n in sorted(run_skips.items(), key=lambda x: (-x[1], x[0]))))

    rates = hit_rates(db, days=days, now=now)
    lines.append(f"\n## Last {days} days")
    if rates:
        for eng, info in sorted(rates.items()):
            lines.append(f"- {eng}: {info['saved']}/{info['queries']} ({info['rate']:.1%})")
    else:
        lines.append("- (none)")

    lines.append("\n## Quota used (our counts, used/cap)")
    usage_col = db["search_usage"]
    for name, prefix, daily_cap, monthly_limit, total_limit, only_if_used in _quota_specs():
        tracker = BudgetTracker(
            db, limit=daily_cap, today=today, prefix=prefix,
            monthly_limit=monthly_limit, total_limit=total_limit, max_daily=daily_cap,
        )
        if only_if_used:
            has_counter = usage_col.find_one({"_id": tracker.day_key}) is not None
            if monthly_limit is not None and not has_counter:
                has_counter = usage_col.find_one({"_id": tracker.month_key}) is not None
            if not has_counter:
                continue
        daily_used = tracker.used()
        parts = [f"today {daily_used}/{tracker.limit}"]
        is_low = False
        if monthly_limit is not None:
            m_used = tracker._count(tracker.month_key)
            parts.append(f"month {m_used}/{monthly_limit}")
            is_low = is_low or m_used >= 0.85 * monthly_limit
        if total_limit is not None:
            t_used = tracker._count(tracker.total_key)
            parts.append(f"total {t_used}/{total_limit}")
            is_low = is_low or t_used >= 0.85 * total_limit
        out = tracker.out_until()
        flag = f" OUT {out}" if out else (" LOW" if is_low else "")
        lines.append(f"- {name}: {', '.join(parts)}{flag}")

    dept_saves = {}
    dept_queries = {}
    host_counts = {}
    for doc in db["search_log"].find({"at": {"$gte": since}}):
        dept = _course_dept(doc.get("course"))
        if dept:
            dept_queries[dept] = dept_queries.get(dept, 0) + 1
            dept_saves[dept] = dept_saves.get(dept, 0) + int(doc.get("saved") or 0)
        for url in doc.get("saved_urls") or []:
            host = (urlsplit(url).hostname or "").lower()
            if host:
                host_counts[host] = host_counts.get(host, 0) + 1

    dry = dry_departments(db, now=now)
    lines.append("\n## Departments")
    top_depts = sorted(
        ((d, dept_saves[d], dept_queries[d]) for d in dept_saves if dept_saves[d] > 0),
        key=lambda x: (-x[1], -x[2], x[0]),
    )[:10]
    if top_depts:
        lines.append("- Top saves: " + ", ".join(f"{d} ({s}/{q})" for d, s, q in top_depts))
    else:
        lines.append("- Top saves: (none)")
    if dry:
        lines.append("- Dry: " + ", ".join(f"{d} ({q}q)" for d, q in sorted(dry.items())))
    else:
        lines.append("- Dry: (none)")

    lines.append("\n## Hosts that gave syllabi")
    top_hosts = sorted(host_counts.items(), key=lambda x: (-x[1], x[0]))[:15]
    if top_hosts:
        for host, count in top_hosts:
            lines.append(f"- {host}: {count}")
    else:
        lines.append("- (none)")

    all_engine_names = ["Tavily", *(n for n, *_ in MORE_ENGINES), "Gemini"]
    next_order = _order_engines(all_engine_names, rates, name_fn=lambda n: n)
    lines.append("\n## Tuning for next run")
    lines.append(f"- Engine order: {', '.join(next_order)}")
    lines.append(f"- Dry departments: {', '.join(sorted(dry)) if dry else '(none)'}")

    return "\n".join(lines)


def _has_text_hash(db, text_hash):
    return db["syllabus_text"].find_one({"textHash": text_hash}, {"_id": 1}) is not None


def _skip(reasons, why):
    """Counts why a result was skipped (for the search report) and returns 'skipped'."""
    if reasons is not None:
        reasons[why] = reasons.get(why, 0) + 1
    return "skipped"


LEADS_TTL_DAYS = 180


def _save_lead(db, url, display_code, data, header_content_type, now):
    """Keeps a gmu.edu web page that links to syllabi (a course or teaching page) for discover to follow."""
    host = (urlsplit(url).hostname or "").lower()
    if not (host == "gmu.edu" or host.endswith(".gmu.edu")) or data[:5] == b"%PDF-":
        return
    if "html" not in (header_content_type or "text/html").lower():
        return
    if not re.search(rb"<a [^>]*href=[^>]*>[^<]*syllab", data[:500_000], re.I):
        return
    _ensure_ttl_index(db, "search_leads", "at", LEADS_TTL_DAYS)
    db["search_leads"].replace_one({"_id": url}, {"_id": url, "course": display_code, "at": now}, upsert=True)


def _process_result(
    store,
    session,
    item,
    *,
    school,
    display_code,
    compact_code,
    delay,
    sleep,
    now,
    seen_urls,
    seen_hashes,
    reasons=None,
    robots=None,
):
    """Handles one search result item (Google's shape; Tavily's are mapped to it).
    Returns one of: 'linked', 'copied', 'hint', 'skipped', 'full'."""
    raw_url = (item.get("link") or "").strip()
    if not raw_url:
        return _skip(reasons, "no link")

    kind = classify_host(raw_url)
    if kind is None:
        return _skip(reasons, "blocked host")

    title = item.get("title") or ""
    snippet = item.get("snippet") or ""
    host = (urlsplit(raw_url).hostname or "").lower()

    if kind == "hint":
        save_hint(store.db, school, display_code, raw_url, title, snippet, host, now=now)
        return "hint"

    target_url = normalize_wayback_url(raw_url) if kind == "wayback" else raw_url
    if not target_url:
        return _skip(reasons, "bad archive link")
    # The site only sends visitors to https addresses, and the saved address is unquoted: an escaped
    # "#" or "?" would cut it short. Those files are copied.
    link_only = kind in ("wayback", "link") and target_url.startswith("https://") and not CUT_SHORT.search(target_url)

    if is_listing_page(target_url):
        return _skip(reasons, "listing page")

    canonical_url = unquote(target_url)
    if _is_rejected(store.db, canonical_url, display_code):
        return _skip(reasons, "rejected before")

    if canonical_url in seen_urls:
        return _skip(reasons, "duplicate URL")
    seen_urls.add(canonical_url)

    if store.is_curated(canonical_url) or store.file_for(canonical_url):
        return _skip(reasons, "already saved")

    if robots and not robots.allowed(target_url):
        return _skip(reasons, "robots.txt")

    data, hdr_ct, status = _download(session, target_url, delay=delay, sleep=sleep, robots=robots)
    if not data:
        if status in (200, 404, 410, 413):  # it isn't there, or never will be a file we keep; anything else can pass
            _record_reject(store.db, canonical_url, display_code, now)
        return _skip(reasons, "download failed")

    verified = verify_syllabus(data, target_url, compact_code, header_content_type=hdr_ct)
    if not verified:
        _record_reject(store.db, canonical_url, display_code, now)
        _save_lead(store.db, target_url, display_code, data, hdr_ct, now)
        return _skip(reasons, "not a syllabus")

    content_type, text, text_hash = verified
    text_db = getattr(store, "text_db", None)
    text_db = store.db if text_db is None else text_db
    if text_hash in seen_hashes or _has_text_hash(text_db, text_hash):
        return _skip(reasons, "same text saved")
    seen_hashes.add(text_hash)

    file_id = listings.keep_file(store, data, canonical_url, content_type, link_only=link_only)
    if not file_id:
        return "full"
    link_only = link_only and not content_type.startswith("text/html")

    term = parse_term_from_result(text, snippet=snippet, title=title, url=canonical_url)
    section = section_in(text) or "N/A"
    instructors = [instructor_in(text[:TEXT_HEAD]) or "Staff"]
    course_title = store.course_title(compact_code) or display_code

    row = Row(
        codes=[compact_code],
        section=section,
        title=course_title,
        instructors=instructors,
        href=canonical_url,
        term=term,
        source=SOURCE_NAME,
    )
    store.save_offering(dept_of(compact_code), compact_code, row, file_id, content_type, canonical_url)
    text_doc = {**listings.text_doc(row, [compact_code], text), "textHash": text_hash}
    store.save_text(file_id, text_doc)
    summary = rules.summarize(text)
    if summary:
        store.save_summary(file_id, summary, rules.PROVIDER)

    log.info("Discovered %s %s (%s, %s)", term.label, display_code, "link" if link_only else "copy", host)
    return "linked" if link_only else "copied"


def run_search(
    store,
    *,
    school=DEFAULT_SCHOOL,
    budget=DEFAULT_DAILY_BUDGET,
    limit=0,
    delay=MIN_DOWNLOAD_DELAY,
    dry_run=False,
    api_key=None,
    cx=None,
    tavily_key=None,
    gemini_key=None,
    gemini_model=None,
    engine_keys=None,
    session=None,
    sleep=time.sleep,
    now=None,
    robots=None,
):
    """Searches the web for syllabi of uncovered GMU courses: with Tavily when TAVILY_API_KEY is set
    (or tavily_key is given), then with Gemini's Google Search when GEMINI_API_KEY is set (or
    gemini_key is given); with Google Custom Search only when neither is set."""
    budget = validate_budget(budget)
    school = (school or DEFAULT_SCHOOL).strip().lower()
    now = now if now is not None else datetime.now(timezone.utc)
    run_started = now

    counts = {
        "searched": 0,
        "queries": 0,
        "saved": 0,
        "linked": 0,
        "copied": 0,
        "hints": 0,
        "skipped": 0,
        "full": False,
        "errors": 0,
    }

    if school != DEFAULT_SCHOOL:
        log.warning("Search discovery currently supports GMU only (got %r); skipping", school)
        return counts

    if dry_run:
        if store is None:
            log.info("search (dry-run): would run up to %d web searches for GMU", budget)
            return counts
        targets = select_targets(store.db, school=school, now=now, text_db=getattr(store, "text_db", None))
        tracker = BudgetTracker(store.db, limit=budget, today=now.date())
        remaining = tracker.remaining()
        planned = targets[:remaining]
        log.info(
            "search (dry-run): %d uncovered target courses, %d queries remaining today (budget %d)",
            len(targets),
            remaining,
            budget,
        )
        for code in planned:
            primary_q, _ = build_queries(code)
            log.info("  would search %-10s -> %s", code, primary_q)
        return counts

    if api_key is None:
        if tavily_key is None:
            tavily_key = os.environ.get("TAVILY_API_KEY", "").strip()
        if gemini_key is None:
            gemini_key = os.environ.get("GEMINI_API_KEY", "").strip()
        if engine_keys is None:
            engine_keys = {name: os.environ.get(env, "").strip() for name, env, *_ in MORE_ENGINES}
    engine_keys = engine_keys or {}
    if session is None:
        session = requests.Session()
    if hasattr(session, "headers"):
        session.headers["User-Agent"] = sources.USER_AGENT

    # Each engine has its own counters, and takes the next courses in line: courses one engine
    # searched are on cooldown when the next one picks its targets.
    exclude = list(EXCLUDE_DOMAINS) if school == DEFAULT_SCHOOL else None
    engines = []
    if tavily_key:
        engines.append({
            "name": "Tavily", "secret": "TAVILY_API_KEY", "fallback": False,
            "budget": min(budget, TAVILY_DAILY_BUDGET),
            "tracker": {"prefix": "tavily:", "monthly_limit": TAVILY_MONTHLY_BUDGET},
            "search": lambda q: tavily_search(session, q, api_key=tavily_key, num=10, exclude_domains=exclude),
        })
    for name, env, fn, daily, monthly, total in MORE_ENGINES:
        key = engine_keys.get(name)
        if key:
            if name in ("Exa", "Keenable"):
                search_fn = (lambda f, k, ex: lambda q: f(session, q, api_key=k, num=10, exclude_domains=ex))(fn, key, exclude)
            else:
                search_fn = (lambda f, k: lambda q: f(session, q, api_key=k, num=10))(fn, key)
            engines.append({
                "name": name, "secret": env, "fallback": False,
                # --search-budget (when set below the default) still limits a test run.
                "budget": daily if budget == DEFAULT_DAILY_BUDGET else min(budget, daily),
                "tracker": {"prefix": name.lower() + ":", "monthly_limit": monthly, "total_limit": total,
                            "max_daily": daily},
                "search": search_fn,
            })
    if gemini_key:
        model = gemini_model or os.environ.get("GEMINI_SEARCH_MODEL", "").strip() or GEMINI_MODEL
        paced = {"calls": 0}

        def ask_gemini(query):
            if paced["calls"]:
                sleep(GEMINI_GAP_SECONDS)  # free plan: a few requests a minute
            paced["calls"] += 1
            return gemini_search(session, query, api_key=gemini_key, model=model)

        engines.append({
            "name": "Gemini", "secret": "GEMINI_API_KEY", "fallback": False,
            "budget": min(budget, GEMINI_DAILY_BUDGET),
            "tracker": {"prefix": "gemini:", "monthly_limit": GEMINI_MONTHLY_BUDGET},
            "search": ask_gemini,
        })
    if not engines:
        api_key = api_key if api_key is not None else os.environ.get("GOOGLE_SEARCH_API_KEY", "").strip()
        cx = cx if cx is not None else os.environ.get("GOOGLE_SEARCH_CX", "").strip()
        if not api_key or not cx:
            log.warning("Set TAVILY_API_KEY or GEMINI_API_KEY (or GOOGLE_SEARCH_API_KEY and GOOGLE_SEARCH_CX) "
                        "to run search discovery")
            return counts
        engines.append({
            "name": "Google", "secret": "GOOGLE_SEARCH_API_KEY / GOOGLE_SEARCH_CX", "fallback": True,
            "budget": budget, "tracker": {},
            "search": lambda q: google_search(session, q, api_key=api_key, cx=cx, num=10),
        })

    pre_rates = hit_rates(store.db, now=now)
    non_fallback = [e for e in engines if not e.get("fallback")]
    fallback_engines = [e for e in engines if e.get("fallback")]
    if non_fallback:
        non_fallback = _order_engines(non_fallback, pre_rates)
        engines = non_fallback + fallback_engines
        log.info("search: engine order by 7d hit rate: %s", ", ".join(e["name"] for e in non_fallback))

    seen_urls = set()
    seen_hashes = set()
    note = text_full(store)
    if note:
        counts["full"] = True
        log.warning("search: stopped, %s", note)
    for engine in engines:
        if counts["full"] or (limit and counts["saved"] >= limit):
            break
        note = _search_courses(store, session, engine, counts, school=school, limit=limit, delay=delay,
                               sleep=sleep, now=now, seen_urls=seen_urls, seen_hashes=seen_hashes, robots=robots)
        if note:
            # No course left (every engine picks from the same ones), or no room for more text.
            log.info("search: %s", note)
            break
    rates = hit_rates(store.db, now=now)
    if rates:
        summary = ", ".join(
            f"{eng}: {info['saved']}/{info['queries']} ({info['rate']:.1%})"
            for eng, info in sorted(rates.items())
        )
        log.info("search: 7d hit rates: %s", summary)
    try:
        report = search_report(store.db, run_started=run_started, now=now, note=note)
        for line in report.splitlines():
            log.info("search report: %s", line)
        summary_path = os.environ.get("GITHUB_STEP_SUMMARY", "").strip()
        if summary_path:
            with open(summary_path, "a", encoding="utf-8") as fh:
                fh.write(report)
                if not report.endswith("\n"):
                    fh.write("\n")
    except Exception as err:
        log.warning("search: failed to build/write search report: %s", err)
    return counts


def _search_courses(store, session, engine, counts, *, school, limit, delay, sleep, now, seen_urls, seen_hashes, robots=None):
    """Searches the courses next in line with one engine until its budget, the limit or storage runs out.
    Returns the reason when no course was left to search or the search-text database is full, else ""."""
    provider = engine["name"]
    tracker = BudgetTracker(store.db, limit=engine["budget"], today=now.date(), **engine["tracker"])
    out = tracker.out_until()
    if out:
        log.info("search: %s quota used up %s", provider, out)
        return ""

    targets, waiting = _plan_targets(store.db, school=school, now=now, text_db=getattr(store, "text_db", None))
    if not targets:
        return _no_targets_note(waiting)
    demand = _demand(store.db, school, now)
    titles = _course_titles(store.db, school)
    failures_in_a_row = 0
    before = counts["saved"]
    text_note = ""

    for code in targets:
        if limit and counts["saved"] >= limit:
            break
        if not tracker.can_spend():
            log.info("search: %s daily budget (%d) used up; stopping cleanly", provider, tracker.limit)
            break

        display = coverage.display_code(code)
        compact = re.sub(r"\s+", "", display)
        title = (store.course_title(compact) if hasattr(store, "course_title") else "") or titles.get(compact, "")
        requested = demand.get(display, (0, 0))[0] > 0
        queries = build_engine_queries(display, engine=provider, title=title, school=school, requested=requested,
                                       instructors=[n for n, _ in schedule.instructors(store, display)])

        saved_for_course = 0
        answered = 0
        stop = False
        for query_idx, query in enumerate(queries):
            if query_idx >= 1 and saved_for_course > 0:
                break
            if not tracker.spend():
                break
            counts["queries"] += 1
            try:
                items = engine["search"](query)
            except SearchError as err:
                counts["errors"] += 1
                failures_in_a_row += 1
                log.warning("%s search returned %s for %r", provider, err, query)
                _log_search_query(
                    store.db, engine=provider, school=school, course=display,
                    query=query, results=0, saved=0, hints=0, at=now, saved_urls=[],
                )
                if err.fatal or failures_in_a_row >= MAX_FAILURES_IN_A_ROW:
                    stop = True
                    break
                continue
            failures_in_a_row = 0
            answered += 1
            query_saved = 0
            query_hints = 0
            query_saved_urls = []
            query_skips = {}
            for item in items:
                if limit and counts["saved"] >= limit:
                    break
                outcome = _process_result(
                    store,
                    session,
                    item,
                    school=school,
                    display_code=display,
                    compact_code=compact,
                    delay=delay,
                    sleep=sleep,
                    now=now,
                    seen_urls=seen_urls,
                    seen_hashes=seen_hashes,
                    reasons=query_skips,
                    robots=robots,
                )
                if outcome == "full":
                    counts["full"] = True
                    log.warning("search: storage is full; stopping cleanly")
                    break
                if outcome in ("linked", "copied"):
                    counts[outcome] += 1
                    counts["saved"] += 1
                    saved_for_course += 1
                    query_saved += 1
                    url = (item.get("link") or "").strip()
                    if url:
                        query_saved_urls.append(url)
                    if counts["saved"] % listings.ROOM_CHECK_EVERY == 0:
                        text_note = text_full(store)
                        if text_note:
                            counts["full"] = True
                            break
                elif outcome == "hint":
                    counts["hints"] += 1
                    query_hints += 1
                else:
                    counts["skipped"] += 1
            _log_search_query(
                store.db, engine=provider, school=school, course=display,
                query=query, results=len(items), saved=query_saved, hints=query_hints, at=now,
                saved_urls=query_saved_urls, skipped=query_skips,
            )
            if counts["full"] or (limit and counts["saved"] >= limit):
                break

        if answered:
            mark_searched(store.db, school, display, now=now)
            counts["searched"] += 1

        if stop:
            log.warning("search: stopping %s; it refused the request. Check the %s secret(s), and the plan's quota",
                        provider, engine["secret"])
            break
        if counts["full"]:
            break

    log.info("search: %s saved %d syllabi", provider, counts["saved"] - before)
    return text_note
