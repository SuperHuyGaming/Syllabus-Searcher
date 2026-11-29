"""Syllabi anywhere on *.gmu.edu, found by reading the files themselves (source "discover").

Department sources (cos.py, chss.py, wayback.py, ...) know where a site lists its syllabi and read
course and term from the listing or the file name. Most syllabi aren't listed anywhere: faculty post
them on their own pages (mason.gmu.edu/~user/...), with names like "211SYL-07.html" that don't say
the subject. This source finds them without knowing the site:

1. Candidates: every archived 200 URL on *.gmu.edu whose address contains "syllab", from the
   Internet Archive's CDX index. Known hosts (HOSTS) get one query each (kept 30 days). The whole
   gmu.edu domain is also walked page by page, DOMAIN_PAGES_PER_RUN pages a run (4,000+ pages in all),
   so hosts nobody listed are found over time. Hosts other sources already cover are skipped.
2. Each candidate is downloaded (live first, then the archive's copy) and read: it must look like a
   syllabus (grading, office hours, ... see search.is_syllabus_text) and name a course that is in the
   catalog. The term comes from the text or the file name, the section and instructor from the text.
   Word (.docx) files are read too. Every verdict is kept in MongoDB ("listing_pages"), so a file is
   read once; at most CLASSIFY_PER_RUN new files are read a run.
3. Rows go to the shared path (listings.py): newest syllabus per course, gaps first, a newer one
   replaces it later. The file read in step 2 is reused when it is saved (Fetcher.memo).
"""

import logging
import re
import time
from datetime import datetime, timedelta, timezone
from urllib.parse import unquote, urlsplit

from . import docx
from .listings import KEEP_ALL, Listed, dept_of
from .parse import SEASONS, Row, Term, parse_term
from .search import INSTRUCTOR_RE, SECTION_RE, UNKNOWN_TERM, is_syllabus_text
from .sources import wayback_url
from .store import detect_content_type
from .text import extract_text
from .wayback import OLDEST, canonical, cdx_query

log = logging.getLogger("scraper")

# Hosts with many personal or department pages, queried directly (one CDX query each).
HOSTS = [
    "mason.gmu.edu", "mymasonportal.gmu.edu", "chhs.gmu.edu", "publichealth.gmu.edu", "nursing.gmu.edu",
    "civil.gmu.edu", "statistics.gmu.edu", "law.gmu.edu", "business.gmu.edu", "som.gmu.edu",
    "cvpa.gmu.edu", "music.gmu.edu", "soa.gmu.edu", "dance.gmu.edu", "theater.gmu.edu", "honors.gmu.edu",
    "english.gmu.edu", "history.gmu.edu", "economics.gmu.edu", "philosophy.gmu.edu", "psychology.gmu.edu",
    "sociology.gmu.edu", "communication.gmu.edu", "mcl.gmu.edu", "physics.gmu.edu", "chemistry.gmu.edu",
    "cos.gmu.edu", "ggs.gmu.edu", "esp.gmu.edu", "spp.gmu.edu", "schar.gmu.edu", "scar.gmu.edu",
    "carter.gmu.edu", "ses.gmu.edu", "rht.gmu.edu", "cec.gmu.edu", "volgenau.gmu.edu", "bioengineering.gmu.edu",
    "me.gmu.edu", "cyber.gmu.edu", "c5i.gmu.edu", "cnl.gmu.edu", "krasnow.gmu.edu", "politicalscience.gmu.edu",
]
# Sites other sources already read; their files would only be read twice.
SKIP_HOSTS = {
    "cs.gmu.edu", "cehd.gmu.edu", "education.gmu.edu", "science.gmu.edu", "math.gmu.edu", "binf.gmu.edu",
    "ece.gmu.edu", "ite.gmu.edu", "ist.gmu.edu", "webdocs.gmu.edu", "www3.gmu.edu", "catalog.gmu.edu",
    "coscc.science.gmu.edu", "masonkorea.gmu.edu", "registrar.gmu.edu", "stearnscenter.gmu.edu",
}
SYLLABUS_URL = "urlkey:.*syllab.*"
DOCUMENT = re.compile(r"\.(pdf|html?|docx|php|aspx?)$|/$|^[^.]*$", re.I)  # last path segment
REFRESH_DAYS = 30
DOMAIN_PAGES_PER_RUN = 40
CLASSIFY_PER_RUN = 300
TEXT_HEAD = 6000  # where a syllabus names its course and term

CODE = re.compile(r"\b([A-Z]{2,4})[ \t]?-?(\d{3})(?!\d)")
URL_TERM = re.compile(r"(?<![a-z])(spring|summer|fall|spr|sum|sp|su|fa|f|s)[\s_.-]?'?(20\d\d|\d\d)(?!\d)", re.I)
SEASON_OF = {"spring": "Spring", "spr": "Spring", "sp": "Spring", "s": "Spring",
             "summer": "Summer", "sum": "Summer", "su": "Summer",
             "fall": "Fall", "fa": "Fall", "f": "Fall"}
# Files that name no term get search.UNKNOWN_TERM ("Unknown term", key "0000-0"): it sorts before any
# real term, so any dated syllabus of the course replaces it.

assert set(SEASON_OF.values()) <= set(SEASONS)


def url_term(url):
    """'syllabus-summer-2025.pdf' -> Summer 2025, '211syl_Fall2020.htm' -> Fall 2020, 'bio103_S19' -> Spring 2019."""
    name = unquote(urlsplit(url).path)
    for match in URL_TERM.finditer(name):
        year = int(match.group(2))
        year = year + 2000 if year < 100 else year
        if 2000 <= year <= 2035:
            return Term(SEASON_OF[match.group(1).lower()], year)
    return None


def course_in_text(text, known):
    """The catalog course a syllabus is for: the code named most often near the top (a code in the
    first lines counts extra, so a prerequisite mentioned twice doesn't win). None if none is known."""
    head = (text or "")[:TEXT_HEAD]
    scores, first = {}, {}
    for match in CODE.finditer(head):
        code = f"{match.group(1)}{match.group(2)}"
        if not known(code):
            continue
        scores[code] = scores.get(code, 0) + (3 if match.start() < 400 else 1)
        first.setdefault(code, match.start())
    if not scores:
        return None
    return max(scores, key=lambda c: (scores[c], -first[c]))


def instructor_in_text(text):
    match = INSTRUCTOR_RE.search((text or "")[:TEXT_HEAD])
    if not match:
        return ["Staff"]
    words = match.group(1).split()
    return [f"{words[-1]}, {' '.join(words[:-1])}"]


def section_in_text(text):
    match = SECTION_RE.search((text or "")[:TEXT_HEAD])
    return match.group(1).upper() if match else "All"


def wanted(original):
    """A gmu.edu page or document not covered by another source (no images, archives, slides)."""
    parts = urlsplit(original)
    host = (parts.hostname or "").lower().removeprefix("www.")
    if not (host == "gmu.edu" or host.endswith(".gmu.edu")) or host in SKIP_HOSTS:
        return False
    last = unquote(parts.path).rsplit("/", 1)[-1]
    return not last or bool(DOCUMENT.search(last))


# ---------- candidates ----------

def _fresh(doc, now):
    fetched = doc.get("fetchedAt") if doc else None
    if fetched is not None and fetched.tzinfo is None:
        fetched = fetched.replace(tzinfo=timezone.utc)
    return bool(fetched and now - fetched < timedelta(days=REFRESH_DAYS))


def host_rows(fetcher, host, cache=None, now=None, sleep=time.sleep):
    """[(timestamp, original)] of syllabus-looking URLs on one host (kept REFRESH_DAYS), or None."""
    now = now or datetime.now(timezone.utc)
    key = f"discover:host:{host}"
    doc = cache.listing_page(key) if cache is not None else None
    if _fresh(doc, now):
        return [tuple(r) for r in doc.get("rows", [])]
    params = [("url", f"{host}/"), ("matchType", "prefix"), ("output", "json"), ("fl", "timestamp,original"),
              ("filter", "statuscode:200"), ("filter", SYLLABUS_URL), ("collapse", "urlkey")]
    answer = cdx_query(fetcher, params, host, sleep=sleep)
    if isinstance(answer, list):
        rows = [(r[0], r[1]) for r in answer[1:] if len(r) >= 2]
        if cache is not None:
            cache.save_listing_page(key, {"fetchedAt": now, "rows": [list(r) for r in rows]})
        return rows
    return [tuple(r) for r in doc.get("rows", [])] if doc else None


def domain_rows(fetcher, cache=None, pages_per_run=DOMAIN_PAGES_PER_RUN, sleep=time.sleep):
    """Syllabus-looking URLs anywhere on gmu.edu, from the pages of the domain index read so far.
    Reads up to `pages_per_run` new index pages a run; needs the cache to remember where it stopped."""
    if cache is None or pages_per_run <= 0:
        return []
    state = cache.listing_page("discover:domain") or {}
    total = state.get("pages")
    if not total:
        total = cdx_query(fetcher, [("url", "gmu.edu"), ("matchType", "domain"), ("filter", "statuscode:200"),
                                    ("filter", SYLLABUS_URL), ("showNumPages", "true")], "gmu.edu pages", sleep=sleep)
        if not isinstance(total, int):
            total = None
    start = state.get("next", 0)
    page = start
    if total:
        while page < total and page - start < pages_per_run:
            params = [("url", "gmu.edu"), ("matchType", "domain"), ("output", "json"), ("fl", "timestamp,original"),
                      ("filter", "statuscode:200"), ("filter", SYLLABUS_URL), ("page", str(page))]
            answer = cdx_query(fetcher, params, f"gmu.edu page {page}", sleep=sleep)
            if not isinstance(answer, list):
                break  # offline: continue from this page next run
            # With output=json each page starts with the header row.
            rows = [[r[0], r[1]] for r in answer if len(r) >= 2 and r[0] != "timestamp"]
            cache.save_listing_page(f"discover:domain:{page}", {"rows": rows})
            page += 1
        cache.save_listing_page("discover:domain", {"pages": total, "next": page})
        log.info("discover: gmu.edu index pages %d-%d of %d read this run", start, page - 1, total)
    found = []
    for i in range(page):
        doc = cache.listing_page(f"discover:domain:{i}")
        found.extend(tuple(r) for r in (doc or {}).get("rows", []))
    return found


def candidates(fetcher, cache=None, hosts=HOSTS, pages_per_run=DOMAIN_PAGES_PER_RUN, sleep=time.sleep, now=None):
    """{canonical url: newest capture timestamp} for every syllabus-looking file found so far."""
    found = {}
    offline = 0
    for host in hosts:
        rows = host_rows(fetcher, host, cache=cache, now=now, sleep=sleep)
        if rows is None:
            offline += 1
            continue
        for timestamp, original in rows:
            if wanted(original):
                url = canonical(original)
                found[url] = max(found.get(url, ""), timestamp)
    for timestamp, original in domain_rows(fetcher, cache=cache, pages_per_run=pages_per_run, sleep=sleep):
        if wanted(original):
            url = canonical(original)
            found[url] = max(found.get(url, ""), timestamp)
    if offline:
        log.warning("discover: the Internet Archive didn't answer for %d hosts; they wait for the next run", offline)
    return found


# ---------- reading one file ----------

def _download(fetcher, url, timestamp):
    """(href, response, bytes) from the live site, else the archive's copy, else (None, None, None)."""
    for href, retries in ((url, 1), (wayback_url(timestamp, url), 2)):
        res = fetcher.get(href, retries=retries)
        if res is not None and res.content:
            return href, res, res.content
    return None, None, None


def classify(fetcher, url, timestamp, known):
    """A Row for the file if it is a syllabus of a catalog course, else None. Keeps the download
    in fetcher.memo so saving it doesn't download it again."""
    href, res, data = _download(fetcher, url, timestamp)
    if data is None:
        return None
    readable = docx.to_html(data) if docx.is_docx(data) else data
    content_type = detect_content_type(readable or b"", url) if readable else None
    if not content_type:
        return None
    text = extract_text(readable, content_type)
    if not is_syllabus_text(text):
        return None
    code = course_in_text(text, known)
    if not code:
        return None
    term = parse_term(text[:TEXT_HEAD]) or url_term(url) or UNKNOWN_TERM
    if hasattr(fetcher, "remember"):
        fetcher.remember(href, res)
    return Row(codes=[code], section=section_in_text(text), title="", instructors=instructor_in_text(text),
               href=href, term=term, source="gmu-discover")


def _to_doc(row):
    if row is None:
        return {"syllabus": False}
    known_term = row.term is not UNKNOWN_TERM
    return {"syllabus": True, "codes": row.codes, "section": row.section, "instructors": row.instructors,
            "href": row.href, "season": row.term.season if known_term else None,
            "year": row.term.year if known_term else None}


def _from_doc(doc):
    if not doc.get("syllabus"):
        return None
    term = Term(doc["season"], doc["year"]) if doc.get("season") else UNKNOWN_TERM
    return Row(codes=doc["codes"], section=doc["section"], title="", instructors=doc["instructors"],
               href=doc["href"], term=term, source="gmu-discover")


def rows(fetcher, since, cache=None, classify_per_run=CLASSIFY_PER_RUN, pages_per_run=DOMAIN_PAGES_PER_RUN,
         sleep=time.sleep):
    """Listed rows for every file judged to be a syllabus so far; reads up to `classify_per_run` new files."""
    known_codes = {}

    def known(code):
        if cache is None or not hasattr(cache, "course_title"):
            return True
        if code not in known_codes:
            known_codes[code] = bool(cache.course_title(code))
        return known_codes[code]

    found = candidates(fetcher, cache=cache, pages_per_run=pages_per_run, sleep=sleep)
    read, waiting, syllabi, not_syllabi = 0, 0, 0, 0
    for url, timestamp in sorted(found.items(), key=lambda item: item[1], reverse=True):
        key = f"discover:file:{url}"
        doc = cache.listing_page(key) if cache is not None else None
        if doc is None:
            if read >= classify_per_run:
                waiting += 1
                continue
            read += 1
            row = classify(fetcher, url, timestamp, known)
            if cache is not None:
                cache.save_listing_page(key, _to_doc(row))
        else:
            row = _from_doc(doc)
        if row is None:
            not_syllabi += 1
            continue
        if row.term.key < OLDEST.key and row.term is not UNKNOWN_TERM:
            continue
        if row.term.key < since.key and dept_of(row.codes[0]) in KEEP_ALL:
            continue
        syllabi += 1
        yield Listed(row, timestamp)
    log.info("discover: %d candidate files, %d read this run, %d wait for the next run; %d syllabi, %d not syllabi",
             len(found), read, waiting, syllabi, not_syllabi)
