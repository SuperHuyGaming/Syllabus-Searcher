"""Who teaches each course, from GMU's public schedule of classes (PatriotWeb, no login).

One request per (term, subject) for subjects with missing courses, cached in MongoDB
`faculty_pages`. A past term never changes, so it is read once; the newest two are re-read
every REFRESH_DAYS. Only names and GMU user IDs are kept: the ID names a personal page
(mason.gmu.edu/~id) and the name goes into search queries.
"""
import logging
import re
import time
from datetime import datetime, timezone

log = logging.getLogger("scraper")

BASE = "https://patriotweb.gmu.edu/pls/prod/"
# The server answers only with the trailing slash.
TERMS_URL = BASE + "bwckschd.p_disp_dyn_sched/"
QUERY_URL = BASE + "bwckschd.p_get_crse_unsec/"
TERMS = 7  # newest terms read (about two years)
LIVE_TERMS = 2  # these can still change
REQUESTS_PER_RUN = 150
MINUTES = 6
REFRESH_DAYS = 30

_TERM_OPTION = re.compile(r'<option value="(\d{6})"', re.I)
_SECTION = re.compile(r'<th class="ddtitle"', re.I)
_TITLE = re.compile(r"<a [^>]*>([^<]+)</a>", re.I)
_CODE = re.compile(r" - ([A-Z]{2,4}) (\d{3})[A-Z]? - ")
_PRIMARY = re.compile(
    r"([A-Za-z.'\- ]+?)\s*\(<abbr title= ?\"Primary\">P</abbr>\)(?:<a href=\"mailto:([A-Za-z0-9]+)@gmu\.edu)?",
    re.I)
_DUMMIES = "&".join(f"{k}=dummy" for k in
                    ("sel_subj", "sel_day", "sel_schd", "sel_insm", "sel_camp", "sel_levl", "sel_sess",
                     "sel_instr", "sel_ptrm", "sel_attr"))


def query_body(term, subject):
    return (f"term_in={term}&{_DUMMIES}&sel_subj={subject}&sel_crse=&sel_title=&sel_schd=%25&sel_insm=%25"
            "&sel_from_cred=&sel_to_cred=&sel_camp=%25&sel_levl=%25&sel_ptrm=%25&sel_instr=%25&sel_attr=%25"
            "&begin_hh=0&begin_mi=0&begin_ap=a&end_hh=0&end_mi=0&end_ap=a")


def parse_terms(html, count=TERMS):
    """Newest `count` term codes ("202670") offered on the schedule's term page."""
    return _TERM_OPTION.findall(html or "")[:count]


def parse_sections(html):
    """{"ME 151": [[name, user id or ""], ...]} from one schedule results page."""
    courses = {}
    for block in _SECTION.split(html or "")[1:]:
        title = _TITLE.search(block)
        code = _CODE.search(title.group(1)) if title else None
        if not code:
            continue
        people = courses.setdefault(f"{code.group(1)} {code.group(2)}", [])
        for name, netid in _PRIMARY.findall(block):
            entry = [re.sub(r"\s+", " ", name).strip(), (netid or "").lower()]
            if entry[0] and entry not in people:
                people.append(entry)
    return courses


def _post(fetcher, url, body):
    robots = getattr(fetcher, "robots", None)
    if robots and not robots.allowed(url):
        return None
    time.sleep(getattr(fetcher, "delay", 0))
    if robots:
        robots.wait(url)
    try:
        res = fetcher.session.post(url, data=body, timeout=(15, 60),
                                   headers={"Content-Type": "application/x-www-form-urlencoded",
                                            "Referer": TERMS_URL})
    except Exception:  # noqa: BLE001 - one subject failing waits for the next run
        return None
    return res.text if res.status_code == 200 else None


def _fresh(doc, live, now):
    when = (doc or {}).get("fetchedAt")
    if when is None:
        return False
    if not live:
        return True
    if when.tzinfo is None:
        when = when.replace(tzinfo=timezone.utc)
    return (now - when).days < REFRESH_DAYS


def read(fetcher, cache, subjects, now=None, requests_per_run=REQUESTS_PER_RUN, minutes=MINUTES):
    """Reads uncached (term, subject) pages within the run's budget. Returns how many were read."""
    if cache is None or not subjects:
        return 0
    now = now or datetime.now(timezone.utc)
    res = fetcher.get(TERMS_URL, retries=2)
    terms = parse_terms(res.content.decode("utf-8", "replace") if res is not None else "")
    if not terms:
        log.warning("schedule: the schedule of classes didn't answer; instructors wait for the next run")
        return 0
    deadline = time.monotonic() + minutes * 60
    read_count = 0
    for subject in sorted(subjects):
        key = f"schedule:{subject}"
        doc = cache.faculty_page(key) or {}
        by_term = dict(doc.get("terms") or {})
        changed = False
        for i, term in enumerate(terms):
            if _fresh(by_term.get(term), i < LIVE_TERMS, now):
                continue
            if read_count >= requests_per_run or time.monotonic() >= deadline:
                break
            read_count += 1
            html = _post(fetcher, QUERY_URL, query_body(term, subject))
            if html is None:
                continue
            by_term[term] = {"fetchedAt": now, "courses": parse_sections(html)}
            changed = True
        if changed:
            cache.save_faculty_page(key, {"terms": by_term})
        if read_count >= requests_per_run or time.monotonic() >= deadline:
            break
    log.info("schedule: read %d subject pages this run", read_count)
    return read_count


def instructors(cache, code):
    """[[name, user id]] who taught `code` ("ME 151") in the cached terms, newest term first."""
    if cache is None or not hasattr(cache, "faculty_page"):
        return []
    doc = cache.faculty_page(f"schedule:{code.split()[0]}") or {}
    people = []
    for term in sorted(doc.get("terms") or {}, reverse=True):
        for entry in (doc["terms"][term].get("courses") or {}).get(code, []):
            if list(entry) not in people:
                people.append(list(entry))
    return people
