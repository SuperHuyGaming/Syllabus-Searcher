"""Syllabi anywhere on *.gmu.edu, found by reading the files themselves (source "discover").

Department sources (cos.py, chss.py, wayback.py, ...) know where a site lists its syllabi and read
course and term from the listing or the file name. Most syllabi aren't listed anywhere: faculty post
them on their own pages (mason.gmu.edu/~user/...), with names like "211SYL-07.html" that don't say
the subject. This source finds them without knowing the site:

1. Candidates: every archived 200 URL on *.gmu.edu whose address contains "syllab", from the
   Internet Archive's CDX index, read page by page (one big query times out as "Temporarily Offline";
   mason.gmu.edu alone is 165 index pages, all of gmu.edu 4,300+). Known hosts (HOSTS) first, then the
   whole gmu.edu domain, so hosts nobody listed are found over time. INDEX_PAGES_PER_RUN pages a run in
   all; each index remembers where it stopped and is walked again after REWALK_DAYS. Hosts other
   sources already cover are skipped.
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
    # GMU's shared WordPress uploads: Public Health (HAP, HI), Business (MKTG, REAL, GBUS) and others post
    # syllabi here. First, because mason.gmu.edu alone takes many runs (165 index pages at about 12 a
    # run), and webdocs holds current syllabi. The Schar harvest (wayback.py) reads only Schar's
    # "-Accessible" files.
    "webdocs.gmu.edu",
    "mason.gmu.edu", "mymasonportal.gmu.edu", "chhs.gmu.edu", "publichealth.gmu.edu", "nursing.gmu.edu",
    "civil.gmu.edu", "statistics.gmu.edu", "law.gmu.edu", "business.gmu.edu", "som.gmu.edu",
    "cvpa.gmu.edu", "music.gmu.edu", "soa.gmu.edu", "dance.gmu.edu", "theater.gmu.edu", "honors.gmu.edu",
    "english.gmu.edu", "history.gmu.edu", "economics.gmu.edu", "philosophy.gmu.edu", "psychology.gmu.edu",
    "sociology.gmu.edu", "communication.gmu.edu", "mcl.gmu.edu", "physics.gmu.edu", "chemistry.gmu.edu",
    "cos.gmu.edu", "ggs.gmu.edu", "esp.gmu.edu", "spp.gmu.edu", "schar.gmu.edu", "scar.gmu.edu",
    "carter.gmu.edu", "ses.gmu.edu", "rht.gmu.edu", "cec.gmu.edu", "volgenau.gmu.edu", "bioengineering.gmu.edu",
    "me.gmu.edu", "cyber.gmu.edu", "c5i.gmu.edu", "cnl.gmu.edu", "krasnow.gmu.edu", "politicalscience.gmu.edu",
    "people.cs.gmu.edu", "kpmoran.cs.gmu.edu", "bas.gmu.edu", "computing.gmu.edu", "honorscollege.gmu.edu",
]
# Faculty home pages often name a syllabus after the course ("cs367.html", "211syl.pdf") without the
# word "syllabus", so these hosts are also read with FILE_NAME_URL (its own index walk and bookmark).
# webdocs names them the same way ("HAP-396_DL1-DL2_Spring-2026_Cohen.pdf").
FACULTY_HOSTS = ["webdocs.gmu.edu", "people.cs.gmu.edu", "kpmoran.cs.gmu.edu", "mason.gmu.edu"]
# Live, dated syllabi on faculty sites that the archive doesn't hold yet (checked 2026-12-05). They are read
# like any other candidate (each verdict is kept), without an archive copy to fall back to.
SEEDS = [
    "https://people.cs.gmu.edu/~xiao/Teaching/CS480_Spring2026/syllabus.html",
    "https://people.cs.gmu.edu/~kandrea/courses/F24/CS367_Syllabus_F24.html",
    # Health Administration's Spring 2026 syllabi on webdocs (found 2026-12-08, not archived yet).
    "https://webdocs.gmu.edu/wp-content/uploads/HAP-417-Spring-2026-Syllabus-Geschke.pdf",
    "https://webdocs.gmu.edu/wp-content/uploads/HAP-416-Spring-2026-Syllabus-Geschke.pdf",
    "https://webdocs.gmu.edu/wp-content/uploads/HAP-445-Syllabus-Spring-2026-Hightower.pdf",
    "https://webdocs.gmu.edu/wp-content/uploads/HAP-201_Syllabi_SPRING_2026_DeStefano.pdf",
    "https://webdocs.gmu.edu/wp-content/uploads/HAP-396_DL1-DL2_Spring-2026_Cohen.pdf",
]
# Sites other sources already read; their files would only be read twice.
SKIP_HOSTS = {
    "cs.gmu.edu", "cehd.gmu.edu", "education.gmu.edu", "science.gmu.edu", "math.gmu.edu", "binf.gmu.edu",
    "ece.gmu.edu", "ite.gmu.edu", "ist.gmu.edu", "www3.gmu.edu", "catalog.gmu.edu",
    "coscc.science.gmu.edu", "masonkorea.gmu.edu", "registrar.gmu.edu", "stearnscenter.gmu.edu",
}
SYLLABUS_URL = "urlkey:.*syllab.*"
# "syl" anywhere ("211syl-07.html"), or a last path segment that starts with a course code ("cs367.html",
# "math_113-fall.pdf"). The urlkey is lowercase; Wayback filters must match the whole key.
FILE_NAME_URL = r"urlkey:.*(syl.*|/[a-z]{2,4}[-_]?\d{3}(?![0-9])[^/]*\.(pdf|html?|docx?))"
DOCUMENT = re.compile(r"\.(pdf|html?|docx|php|aspx?)$|/$|^[^.]*$", re.I)  # last path segment
REWALK_DAYS = 90
INDEX_PAGES_PER_RUN = 150
# The archive slows to ~30 s a page when busy, so index reading also stops after this long and the
# run moves on to reading the files found; the walk continues next run.
INDEX_MINUTES = 20
CLASSIFY_PER_RUN = 300
TEXT_HEAD = 6000  # where a syllabus names its course and term

CODE = re.compile(r"\b([A-Z]{2,4})[ \t]?-?(\d{3})(?!\d)")
# Older syllabi often spell the subject out: "CHEMISTRY 211 Laboratory Syllabus", "Bio 103".
SUBJECT_NAMES = {
    "CHEMISTRY": "CHEM", "BIOLOGY": "BIOL", "BIO": "BIOL", "PHYSICS": "PHYS", "ECONOMICS": "ECON",
    "PSYCHOLOGY": "PSYC", "MATHEMATICS": "MATH", "STATISTICS": "STAT", "HISTORY": "HIST",
    "SOCIOLOGY": "SOCI", "PHILOSOPHY": "PHIL", "GOVERNMENT": "GOVT", "ACCOUNTING": "ACCT",
    "FINANCE": "FNAN", "MARKETING": "MKTG", "NURSING": "NURS", "GEOLOGY": "GEOL", "ASTRONOMY": "ASTR",
    "COMMUNICATION": "COMM", "CRIMINOLOGY": "CRIM", "ANTHROPOLOGY": "ANTH", "MUSIC": "MUSI",
}
NAMED_CODE = re.compile(rf"\b({'|'.join(SUBJECT_NAMES)})[ \t]?-?(\d{{3}})(?!\d)", re.I)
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


def course_in_text(text, known, url=""):
    """The catalog course a syllabus is for: the code named most often near the top. A code in the
    first lines counts extra, and a course number that is also in the file name ("212syl.htm") counts
    most, so a prerequisite mentioned more often doesn't win. None if no catalog course is named."""
    head = (text or "")[:TEXT_HEAD]
    name = unquote(urlsplit(url).path).rsplit("/", 1)[-1]
    scores, first, in_name = {}, {}, set()
    matches = [(m.start(), m.group(1), m.group(2)) for m in CODE.finditer(head)]
    matches += [(m.start(), SUBJECT_NAMES[m.group(1).upper()], m.group(2)) for m in NAMED_CODE.finditer(head)]
    for start, subject, number in matches:
        code = f"{subject}{number}"
        if not known(code):
            continue
        scores[code] = scores.get(code, 0) + (3 if start < 400 else 1)
        first[code] = min(first.get(code, start), start)
        if re.search(rf"(?<!\d){number}(?!\d)", name):
            in_name.add(code)
    if not scores:
        return None
    # A file named after a whole catalog course ("HI-361_Syllabus.pdf") is that course when the text
    # names its number, even if a cross-listed twin (HAP 361) is named more often.
    for m in FILE_CODE.finditer(name):
        code = f"{m.group(1).upper()}{m.group(2)}"
        if known(code) and any(c.endswith(m.group(2)) for c in scores):
            return code
    # The file name settles it: "212syl.htm" is CHEM 212 even if CHEM 211 is named more often.
    pool = in_name or scores.keys()
    return max(pool, key=lambda c: (scores[c], -first[c]))


# A course code in a file name: "HI-361_Syllabus", "mktg-303-master", "Fall-2023-GOVT-301".
FILE_CODE = re.compile(r"(?<![a-z])([a-z]{2,4})[-_ ]?(\d{3})(?!\d)", re.I)


def looks_like_syllabus(text):
    """Two syllabus markers (grading, office hours, ...), where calling itself a syllabus near the top
    counts as one: "CHEMISTRY 211 Laboratory Syllabus" plus its attendance rules is enough."""
    head = (text or "")[:1500].lower()
    return is_syllabus_text(text) or ("syllab" in head and is_syllabus_text(text + " grading"))


# Words that follow "Instructor:" on a blank template ("Instructor:  Office Hours: ...") and aren't a name.
NOT_A_NAME = {"office", "hours", "email", "e-mail", "phone", "tba", "tbd", "staff", "course", "class", "room",
              "location", "section", "name", "contact", "information", "info", "website", "zoom", "virtual"}


def instructor_in_text(text):
    match = INSTRUCTOR_RE.search((text or "")[:TEXT_HEAD])
    if not match:
        return ["Staff"]
    words = match.group(1).split()
    if any(w.lower().strip(".") in NOT_A_NAME for w in words):
        return ["Staff"]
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

def _age_ok(when, days, now):
    if when is None:
        return False
    if when.tzinfo is None:
        when = when.replace(tzinfo=timezone.utc)
    return now - when < timedelta(days=days)


def _has_budget(budget):
    """budget = [index pages left, monotonic deadline (optional)]."""
    return budget[0] > 0 and (len(budget) < 2 or time.monotonic() < budget[1])


def walk(fetcher, url, match, budget, cache=None, memory=None, now=None, sleep=time.sleep,
         pattern=SYLLABUS_URL, name=""):
    """[(timestamp, original)] of syllabus-looking captures in one CDX index (a host prefix or the whole
    domain), read a page at a time. A big index takes several runs: `budget` (a one-item list) is the
    number of index pages this run may still read, shared by every index, and where each index stopped
    is remembered (cache, or `memory` for a dry run). A finished index is walked again after REWALK_DAYS.
    None when the archive gave nothing and nothing was read before. `pattern` is the CDX filter; a walk
    with another pattern keeps its own bookmark under `name`."""
    now = now or datetime.now(timezone.utc)
    memory = {} if memory is None else memory
    load = cache.listing_page if cache is not None else memory.get

    def save(key, doc):
        if cache is not None:
            cache.save_listing_page(key, doc)
        else:
            memory[key] = {"_id": key, **doc}

    key = f"discover:index:{match}:{url}" + (f":{name}" if name else "")
    state = load(key) or {}
    total, page = state.get("pages"), state.get("next", 0)
    finished = bool(total) and page >= total
    if not (finished and _age_ok(state.get("doneAt"), REWALK_DAYS, now)) and _has_budget(budget):
        if finished:
            total, page = None, 0  # walk it again; pages read last time stay until replaced
        if not total:
            answer = cdx_query(fetcher, [("url", url), ("matchType", match), ("showNumPages", "true")],
                               f"{url} (size)", sleep=sleep)
            total = answer if isinstance(answer, int) and not isinstance(answer, bool) else None
        start = page
        while total and page < total and _has_budget(budget):
            params = [("url", url), ("matchType", match), ("output", "json"), ("fl", "timestamp,original"),
                      ("filter", "statuscode:200"), ("filter", pattern), ("page", str(page))]
            answer = cdx_query(fetcher, params, f"{url} page {page}", sleep=sleep)
            if not isinstance(answer, list):
                break  # offline: carry on from this page next run
            rows = [[r[0], r[1]] for r in answer if len(r) >= 2 and r[0] != "timestamp"]  # json pages start with a header
            save(f"{key}:{page}", {"rows": rows})
            page += 1
            budget[0] -= 1
        if total:
            save(key, {"pages": total, "next": page, "doneAt": now if page >= total else None})
            if page > start:
                log.info("discover: %s index pages %d-%d of %d read", url, start, page - 1, total)
        elif not state:
            return None
    found = []
    for i in range(total or state.get("pages") or 0):
        found.extend(tuple(r) for r in (load(f"{key}:{i}") or {}).get("rows", []))
    return found


def candidates(fetcher, cache=None, hosts=HOSTS, pages_per_run=INDEX_PAGES_PER_RUN, sleep=time.sleep, now=None,
               faculty_hosts=None, seeds=None):
    """{canonical url: newest capture timestamp} for every syllabus-looking file found so far.
    Known hosts first, then the whole gmu.edu index with whatever page budget is left, then faculty
    hosts by file name. Seeds have no capture (None): they are read live only."""
    faculty_hosts = FACULTY_HOSTS if faculty_hosts is None else faculty_hosts
    seeds = SEEDS if seeds is None else seeds
    found, offline, budget, memory = {}, 0, [pages_per_run, time.monotonic() + INDEX_MINUTES * 60], {}
    targets = [(f"{host}/", "prefix", SYLLABUS_URL, "") for host in hosts] + [("gmu.edu", "domain", SYLLABUS_URL, "")]
    targets += [(f"{host}/", "prefix", FILE_NAME_URL, "names") for host in faculty_hosts]
    for url, match, pattern, name in targets:
        rows = walk(fetcher, url, match, budget, cache=cache, memory=memory, now=now, sleep=sleep,
                    pattern=pattern, name=name)
        if rows is None:
            offline += 1
            continue
        for timestamp, original in rows:
            if wanted(original):
                canon = canonical(original)
                found[canon] = max(found.get(canon, ""), timestamp)
    for seed in seeds:
        if wanted(seed):
            found.setdefault(canonical(seed), None)
    if offline:
        log.warning("discover: the Internet Archive didn't answer for %d indexes; they wait for the next run", offline)
    return found


# ---------- reading one file ----------

def _download(fetcher, url, timestamp):
    """(href, response, bytes) from the live site, else the archive's copy (when there is a capture),
    else (None, None, None)."""
    tries = [(url, 1)] + ([(wayback_url(timestamp, url), 2)] if timestamp else [])
    for href, retries in tries:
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
    if not looks_like_syllabus(text):
        return None
    code = course_in_text(text, known, url)
    if not code:
        return None
    # A term in the file name ("HI-456-Syllabus_Spring_2026.pdf") is what the file is for; the text
    # can name other dates first (last revised, a prior term).
    term = url_term(url) or parse_term(text[:TEXT_HEAD]) or UNKNOWN_TERM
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


def rows(fetcher, since, cache=None, classify_per_run=CLASSIFY_PER_RUN, pages_per_run=INDEX_PAGES_PER_RUN,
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
    for url, timestamp in sorted(found.items(), key=lambda item: item[1] or "9", reverse=True):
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
