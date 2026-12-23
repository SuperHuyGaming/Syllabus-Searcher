"""Antonin Scalia Law School (law.gmu.edu) syllabi.

Scalia Law publishes HTML schedule tables by term at:
  https://www.law.gmu.edu/academics/schedule/
  https://www.law.gmu.edu/academics/schedule/archives

Once an academic term ends, the main schedule index comments out older terms while
the archives page keeps linking them (with syllabus PDFs still live for the current
academic year before they are stripped). Each table row gives course title, LAW
number, section, instructor surname(s) — many linking to profile pages under
/directory/profiles/ — and a syllabus PDF under /assets/files/academics/schedule/.

Full instructor names ("Last, First") come from the Law School's public directory
JSON feeds (/directory/*_faculty.json) and, for any profile link absent from those
feeds, the linked profile page itself. Winter term runs in conjunction with Spring
semester (shared credits/registration) and is mapped to Spring so it fits Term and
the API. Rows go to the shared download path (listings.py), storing copies because
Scalia Law removes syllabus links after the academic year ends.
"""

import logging
import re
from datetime import date
from urllib.parse import urljoin, urlsplit, urlunsplit

from bs4 import BeautifulSoup

from . import cos
from .listings import Listed
from .parse import Row, Term

log = logging.getLogger("scraper")

SITE = "https://www.law.gmu.edu"
INDEX = f"{SITE}/academics/schedule/"
ARCHIVES = f"{SITE}/academics/schedule/archives"
DIRECTORY_FEEDS = [
    f"{SITE}/directory/{name}.json"
    for name in (
        "full_time_faculty",
        "emeritus_faculty",
        "distinguished_adjunct_faculty",
        "adjunct_faculty",
    )
]

# Scalia Law's Winter term runs in conjunction with Spring semester ("Credits earned over
# Winter Term are considered part of the Spring semester") and Term/API support Spring, Summer, Fall.
SEASONS = {"spring": "Spring", "summer": "Summer", "fall": "Fall", "winter": "Spring"}
TERM_LINK = re.compile(r"/academics/schedule/(?P<year>20\d{2})/(?P<slug>[a-z0-9_]+)$", re.I)
TERM_WORDS = re.compile(
    r"\b(?:(?P<year1>20\d{2})\s+(?P<season1>spring|summer|fall|winter)|"
    r"(?P<season2>spring|summer|fall|winter)\s+(?P<year2>20\d{2}))\b",
    re.I,
)
COURSE_SEC = re.compile(r"\bLaw\s*(?P<num>\d{3,4}[A-Z]?)\s*(?:\((?P<sec>[^)]+)\))?", re.I)
SUFFIXES = {"jr.", "jr", "sr.", "sr", "ii", "iii", "iv", "v"}
SKIP_INSTRUCTOR = {"TBA", "TBD", "STAFF", "VARIOUS", "FACULTY"}
LAW_HOSTS = {"www.law.gmu.edu", "law.gmu.edu"}


def clean(text):
    return re.sub(r"\s+", " ", (text or "").replace("\xa0", " ")).strip()


def normalize_apostrophes(text):
    return (text or "").replace("\u2019", "'").replace("\u2018", "'")


def normalize_url(href, base=INDEX):
    """Resolves a schedule or file link on law.gmu.edu, fixing Cascade CMS relative-path quirks."""
    raw = (href or "").strip()
    if not raw or raw.startswith("#"):
        return ""
    if raw.startswith(("academics/schedule/", "assets/files/")):
        raw = "/" + raw
    resolved = urljoin(base, raw)
    parts = urlsplit(resolved)
    host = (parts.hostname or "").lower()
    if host in LAW_HOSTS:
        scheme = "https"
        netloc = "www.law.gmu.edu"
        path = re.sub(r"/academics/schedule/(?:academics/schedule/)+", "/academics/schedule/", parts.path)
        return urlunsplit((scheme, netloc, path, parts.query, ""))
    return urlunsplit((parts.scheme, parts.netloc, parts.path, parts.query, ""))


def term_from_url(url):
    """Extracts Term from a schedule page URL like '.../2026/fall_jd' or '.../2026/winter_jd'."""
    match = TERM_LINK.search(urlsplit(url).path.rstrip("/"))
    if not match:
        return None
    year = int(match.group("year"))
    slug = match.group("slug").lower()
    for word, season in SEASONS.items():
        if word in slug:
            return Term(season, year)
    return None


def term_from_text_or_url(text, url):
    match = TERM_WORDS.search(text or "")
    if match:
        year = int(match.group("year1") or match.group("year2"))
        season = (match.group("season1") or match.group("season2")).lower()
        return Term(SEASONS[season], year)
    return term_from_url(url)


def term_pages(html, base=INDEX):
    """[(Term, url)] for every term schedule page linked from `html`, deduped by URL."""
    soup = BeautifulSoup(html, "html.parser")
    root = soup.find("main") or soup
    seen = set()
    pages = []
    for link in root.find_all("a", href=True):
        url = normalize_url(link["href"], base)
        if not url:
            continue
        parts = urlsplit(url)
        if (parts.hostname or "").lower() not in LAW_HOSTS:
            continue
        if parts.path.lower().endswith(".pdf"):
            continue
        term = term_from_url(url)
        if not term or url in seen:
            continue
        seen.add(url)
        pages.append((term, url))
    return pages


def clean_title(cell):
    """Extracts a clean course title, stripping schedule footnote tags like (N.14), (E), (W), and credits."""
    text = clean(cell.get_text(" "))
    text = re.sub(r"(\d)\s+(st|nd|rd|th)\b", r"\1\2", text, flags=re.I)
    text = re.sub(r"\(\s*\+[^)]*\)", "", text)
    text = re.sub(
        r"\(\s*(?:N\.\d+|DE|HY|E|W|\d+(?:\.\d+)?(?:\s*-\s*\d+(?:\.\d+)?)?\s*cr\.?)\s*\)",
        "",
        text,
        flags=re.I,
    )
    text = re.sub(r"\s*\+\s*Late summer:.*$", "", text, flags=re.I)
    text = re.sub(r"(?<!\S)(?://|\+)(?!\S)", "", text)
    return clean(text)


def _format_directory_name(first, last, full=""):
    """Formats directory JSON fields into 'Last, First' (preserving suffixes like Jr. / III)."""
    first = clean(normalize_apostrophes(first))
    last = clean(normalize_apostrophes(last))
    full = clean(normalize_apostrophes(full))
    if not last:
        return ""
    if full and last.split()[-1].lower() not in SUFFIXES:
        words = full.split()
        if len(words) >= 3 and words[-1].lower() in SUFFIXES:
            last = f"{last} {words[-1]}"
    return f"{last}, {first}" if first else last


def parse_profile_page(html, link_text=""):
    """Extracts 'Last, First' from a law.gmu.edu/directory/profiles/*.php page."""
    soup = BeautifulSoup(html, "html.parser")
    title_tag = soup.find("title")
    title_text = clean(normalize_apostrophes(title_tag.get_text(" "))) if title_tag else ""
    head = title_text.split("|", 1)[0].strip()
    if "," in head:
        return head
    h1 = soup.find("h1")
    h1_text = clean(normalize_apostrophes(h1.get_text(" "))) if h1 else ""
    full = h1_text or head
    if not full:
        return clean(normalize_apostrophes(link_text)) or None
    hint = clean(normalize_apostrophes(link_text))
    if hint and full.lower().endswith(hint.lower()) and len(full) > len(hint):
        first = full[: len(full) - len(hint)].strip(" ,")
        last = full[len(full) - len(hint) :].strip()
        if first:
            return f"{last}, {first}"
    return cos.parse_name(full) or full


def _html(res):
    return res.content.decode("utf-8", errors="replace") if hasattr(res, "content") else res.text


def _split_initial(text):
    """Returns (last, initial) for 'Fitzpatrick, W.' or 'Shannon T.', else None."""
    comma_init = re.fullmatch(r"([A-Za-zÀ-ÿ'’\- ]+),\s*([A-Z])\.?", text)
    if comma_init:
        return clean(comma_init.group(1)), comma_init.group(2)
    space_init = re.fullmatch(r"([A-Za-zÀ-ÿ'’\-]+)\s+([A-Z])\.?", text)
    if space_init:
        return clean(space_init.group(1)), space_init.group(2)
    return None


def _profile_slug(url):
    path = urlsplit(url).path.rstrip("/")
    name = path.rsplit("/", 1)[-1]
    return name[:-4] if name.lower().endswith(".php") else name


class Directory:
    """Resolves Scalia Law profile links and unambiguous surnames to 'Last, First'."""

    def __init__(self):
        self.by_slug = {}
        self.by_last = {}
        self.profile_cache = {}
        self._loaded = False

    def load_feeds(self, fetcher):
        if self._loaded or fetcher is None:
            return
        self._loaded = True
        for feed_url in DIRECTORY_FEEDS:
            res = fetcher.get(feed_url)
            if res is None:
                continue
            try:
                payload = res.json()
            except ValueError:
                continue
            for entry in (payload or {}).get("faculty") or []:
                if not isinstance(entry, dict):
                    continue
                formatted = _format_directory_name(
                    entry.get("firstName", ""),
                    entry.get("lastName", ""),
                    entry.get("fullName", ""),
                )
                last = clean(normalize_apostrophes(entry.get("lastName", "")))
                first = clean(normalize_apostrophes(entry.get("firstName", "")))
                if not formatted or not last:
                    continue
                slug = _profile_slug(entry.get("link") or "")
                if slug:
                    self.by_slug.setdefault(slug, formatted)
                self.by_last.setdefault(last.lower(), [])
                if (formatted, first) not in self.by_last[last.lower()]:
                    self.by_last[last.lower()].append((formatted, first))

    def _match_by_last(self, last, initial=""):
        candidates = self.by_last.get(last.lower(), [])
        if initial:
            init = initial.rstrip(".").lower()
            candidates = [pair for pair in candidates if pair[1].lower().startswith(init)]
        if len(candidates) == 1:
            return candidates[0][0]
        return None

    def resolve(self, name_text, profile_href=None, fetcher=None):
        text = clean(normalize_apostrophes(name_text))
        if profile_href:
            slug = _profile_slug(profile_href)
            if slug in self.by_slug:
                return self.by_slug[slug]
            if profile_href in self.profile_cache:
                return self.profile_cache[profile_href]
            if fetcher is not None:
                res = fetcher.get(profile_href)
                if res is not None:
                    parsed = parse_profile_page(_html(res), link_text=text)
                    if parsed:
                        self.profile_cache[profile_href] = parsed
                        last = parsed.split(",", 1)[0].strip().lower()
                        first = parsed.split(",", 1)[1].strip() if "," in parsed else ""
                        if last and last not in self.by_last:
                            self.by_last[last] = [(parsed, first)]
                        return parsed
            return text or "Staff"

        if not text or text.upper() in SKIP_INSTRUCTOR:
            return "Staff"

        if initial_pair := _split_initial(text):
            last, init = initial_pair
            return self._match_by_last(last, init) or f"{last}, {init}"

        # Bare surname like "Hurd" or "Lane Daymude"
        if "," not in text:
            return self._match_by_last(text) or text
        return text


def _split_plain_names(text):
    """Splits plain-text instructor chunks while keeping 'Last, F.' intact."""
    parts = []
    for chunk in re.split(r"\s*(?:&|;|\band\b)\s*", clean(normalize_apostrophes(text))):
        if not chunk:
            continue
        for piece in re.split(r",(?!\s*[A-Z]\.?(?:\s*,|\s*$))", chunk):
            piece = clean(piece).strip(", ")
            if piece:
                parts.append(piece)
    return parts


def parse_instructors(cell, base=SITE, resolve=None):
    """Parses the Instructor(s) cell into a deduplicated list of names (or ['Staff'])."""
    tokens = []
    buf = []

    def flush_buf():
        raw = "".join(buf)
        buf.clear()
        for part in _split_plain_names(raw):
            tokens.append((part, None))

    for child in cell.children:
        if getattr(child, "name", None) == "a" and "directory/profiles" in (child.get("href") or ""):
            flush_buf()
            link_text = clean(normalize_apostrophes(child.get_text(" ")))
            href = normalize_url(child["href"], base)
            if link_text or href:
                tokens.append((link_text, href))
        else:
            buf.append(str(child) if isinstance(child, str) else child.get_text(" "))
    flush_buf()

    names = []
    for text, href in tokens:
        if resolve is not None:
            resolved = resolve(text, href)
        else:
            resolved = _default_name(text)
        if resolved and resolved != "Staff":
            names.append(resolved)
    return list(dict.fromkeys(names)) or ["Staff"]


def _default_name(text):
    text = clean(normalize_apostrophes(text))
    if not text or text.upper() in SKIP_INSTRUCTOR:
        return "Staff"
    if initial_pair := _split_initial(text):
        return f"{initial_pair[0]}, {initial_pair[1]}"
    return text


def _pick_syllabus_pdf(cell, base, labelled=False):
    """Returns the absolute PDF URL for a Syllabus cell, skipping non-PDFs and First Assignments.
    labelled: only a link that says "Syllabus" counts (columns that also hold readings)."""
    candidates = []
    for link in cell.find_all("a", href=True):
        href = normalize_url(link["href"], base)
        if not href:
            continue
        parts = urlsplit(href)
        if (parts.hostname or "").lower() not in LAW_HOSTS:
            continue
        if not parts.path.lower().endswith(".pdf"):
            continue
        label = clean(link.get_text(" ")).lower()
        if "first assignment" in label or "first_assignment" in parts.path.lower():
            continue
        if labelled and "syllabus" not in label:
            continue
        candidates.append((0 if "syllabus" in label else 1, href))
    if not candidates:
        return None
    candidates.sort(key=lambda pair: pair[0])
    return candidates[0][1]


def _column_map(header_row):
    headers = [clean(c.get_text(" ")).lower() for c in header_row.find_all(["th", "td"])]
    cols = {}
    for idx, head in enumerate(headers):
        if "course" in head and "title" not in cols:
            cols["title"] = idx
        elif "num" in head and "num" not in cols:
            cols["num"] = idx
        elif "instructor" in head and "inst" not in cols:
            cols["inst"] = idx
        elif ("syllabus" in head or "learning portal" in head) and "syl" not in cols:
            cols["syl"] = idx
        elif "additional info" in head and "info" not in cols:
            cols["info"] = idx  # where pages before 2019 link the syllabus, among other files
    cols.setdefault("syl", cols.get("info", -1))
    if cols["syl"] < 0:
        return None
    return cols if "num" in cols and "syl" in cols else None


def parse_term_page(html, term=None, url=INDEX, resolve=None):
    """[Row] for each course row on a Scalia Law schedule page that links a syllabus PDF."""
    soup = BeautifulSoup(html, "html.parser")
    if term is None:
        h1 = soup.find("h1")
        title = soup.find("title")
        heading = clean(h1.get_text(" ")) if h1 else (clean(title.get_text(" ")) if title else "")
        term = term_from_text_or_url(heading, url)
    if term is None:
        return []

    root = soup.find("main") or soup
    rows = []
    for table in root.find_all("table"):
        trs = table.find_all("tr")
        if len(trs) < 2:
            continue
        cols = _column_map(trs[0])
        if not cols:
            continue
        required = max(cols["num"], cols["syl"])
        for tr in trs[1:]:
            cells = tr.find_all(["th", "td"])
            if len(cells) <= required:
                continue
            pdf_href = _pick_syllabus_pdf(cells[cols["syl"]], url, labelled=cols["syl"] == cols.get("info"))
            if not pdf_href:
                continue
            num_text = clean(cells[cols["num"]].get_text(" "))
            matches = list(COURSE_SEC.finditer(num_text))
            if not matches:
                continue
            codes = list(dict.fromkeys(f"LAW{m.group('num').upper()}" for m in matches))
            sections = [clean(m.group("sec")) for m in matches if m.group("sec") and clean(m.group("sec"))]
            section = ", ".join(dict.fromkeys(sections)) or "All"
            title = clean_title(cells[cols["title"]]) if "title" in cols and cols["title"] < len(cells) else ""
            instructors = (
                parse_instructors(cells[cols["inst"]], base=url, resolve=resolve)
                if "inst" in cols and cols["inst"] < len(cells)
                else ["Staff"]
            )
            rows.append(
                Row(
                    codes=codes,
                    section=section,
                    title=title,
                    instructors=instructors,
                    href=pdf_href,
                    term=term,
                    source="gmu-law",
                )
            )
    return rows


def _collect_pages(fetcher):
    pages = {}
    for index_url in (INDEX, ARCHIVES):
        res = fetcher.get(index_url)
        if res is None:
            continue
        for term, url in term_pages(_html(res), base=index_url):
            pages.setdefault(url, term)
    return sorted(pages.items(), key=lambda pair: (pair[1].key, "_jd" in pair[0], pair[0]), reverse=True)


def rows(fetcher, since, cache=None, today=None):
    """Every Scalia Law syllabus PDF listed on schedule pages; listings.choose keeps the newest per course."""
    today = today or date.today()
    pages = _collect_pages(fetcher)
    if not pages:
        log.warning("The Scalia Law schedule index did not answer; law waits for the next run")
        return

    directory = Directory()
    known = {}

    def in_catalog(code):
        if cache is None or not hasattr(cache, "course_title"):
            return True
        if code not in known:
            known[code] = bool(cache.course_title(code))
        return known[code]

    def resolve(name_text, profile_href):
        directory.load_feeds(fetcher)
        return directory.resolve(name_text, profile_href, fetcher=fetcher)

    found, dropped, fetched_pages = 0, 0, 0
    for url, term in pages:
        if term.key < since.key:
            continue
        year_match = TERM_LINK.search(urlsplit(url).path.rstrip("/"))
        page_year = int(year_match.group("year")) if year_match else term.year
        # Older academic years have had their syllabus PDFs stripped and stay empty; cache empty ones.
        if page_year < today.year and cache is not None and hasattr(cache, "listing_page"):
            cached = cache.listing_page(url)
            if cached is not None and not cached.get("rows"):
                continue

        res = fetcher.get(url)
        if res is None:
            continue
        fetched_pages += 1
        page_rows = parse_term_page(_html(res), term=term, url=url, resolve=resolve)
        if page_year < today.year and not page_rows and cache is not None and hasattr(cache, "save_listing_page"):
            cache.save_listing_page(url, {"rows": []})
        for row in page_rows:
            valid_codes = [c for c in row.codes if in_catalog(c)]
            if not valid_codes:
                dropped += 1
                continue
            row.codes = valid_codes
            found += 1
            yield Listed(row)
    log.info("Law: %d schedule pages checked, %d syllabi, %d dropped (not in catalog)", fetched_pages, found, dropped)
