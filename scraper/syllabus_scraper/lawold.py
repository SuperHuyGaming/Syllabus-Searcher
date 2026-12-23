"""Law syllabi from before law.py's pages, read in the Internet Archive (source "lawold").

law.gmu.edu lists every class of a term in one table and links its syllabus, but takes the links down when
the year is over. The archive has the tables from 2008 on, copied while the links were still there, and the
files behind them.

Law numbers get reused (LAW 131 was "Constitutional Law: The Founding", now it is "Intelligence Law"), so a
file only counts when the class had today's title. The school itself labels these files "Syllabus", so their
text isn't checked: most are lists of readings per class, which fullcheck.py's word counts would refuse.
Only courses without a syllabus are looked for. A table never changes any more, so each is read once and
what it had for them is kept in MongoDB ("listing_pages").
"""

import logging
import re

from . import law
from .listings import Listed
from .parse import Row
from .sources import wayback_url

log = logging.getLogger("scraper")

FAILURES_IN_A_ROW = 3  # pages; then the archive is down and the rest waits for the next run
# When the links were up: the middle of the term.
MIDDLE = {"spring": "0315", "summer": "0701", "fall": "1015", "winter": "0110"}
# The tables with syllabus links, newest first.
PAGES = tuple((year, slug) for year, slugs in {
    "2026": "summer_jd",
    "2025": "fall_jd summer_jd winter_jd spring_jd",
    "2024": "summer_jd winter_jd spring_jm_llm spring_jm spring_jd spring",
    "2023": "2023_fall_jd 2023_summer_jd spring_jd",
    "2022": "fall_jm_llm fall_jd summer winter spring",
    "2021": "fall winter spring",
    "2020": "fall summer winter spring",
    "2019": "fall summer winter spring 2019_winter_week",
    "2018": "fall summer spring",
    "2017": "fall summer spring",
    "2016": "fall summer spring",
    "2015": "fall 2015_fall summer spring",
    "2014": "fall summer spring",
    "2013": "fall summer2 summer spring",
    "2012": "fall summer spring",
    "2011": "fall summer spring",
    "2010": "fall summer spring",
    "2009": "fall summer spring",
    "2008": "fall spring",
}.items() for slug in slugs.split())

TITLE_STOP = {"advanced", "seminar", "introduction", "intro", "special", "topics", "with", "from", "selected"}
# "/faculty/directory/adjunct/isenstadt_ernest"
PERSON = re.compile(r"faculty/directory/(?:[a-z]+/)?(?P<last>[a-z'-]+)_(?P<first>[a-z'-]+)[\"']", re.I)


def same_course(old, today):
    """True when two titles name the same course: most words of the shorter one are in the other."""
    old, today = (re.sub(r"\([^)]*\)", " ", title or "").lower() for title in (old, today))
    letters = [re.sub(r"[^a-z]", "", title) for title in (old, today)]
    if not all(letters):
        return False
    if letters[0] == letters[1]:
        return True
    a, b = ({word[:5] for word in re.findall(r"[a-z]{4,}", title) if word not in TITLE_STOP}
            for title in (old, today))
    shorter = min(len(a), len(b))
    if shorter < 2:  # one word is too little: "Patent Law" isn't "Patent Remedies"
        return bool(a) and a == b
    return len(a & b) >= shorter * 0.6


def name_reader(html):
    """resolve() for law.parse_term_page: "ISENSTADT" -> "Isenstadt, Ernest", from the link when the page has one."""
    firsts = {}
    for match in PERSON.finditer(html):
        firsts.setdefault(match["last"].lower(), set()).add(match["first"].lower())

    def resolve(text, href=None):
        name = law._default_name(text)
        if name.isupper():
            name = name.title()
        first = firsts.get(name.lower(), ())
        return f"{name}, {next(iter(first)).title()}" if len(first) == 1 else name

    return resolve


def read_page(fetcher, year, slug, wanted=None):
    """[Row] of the wanted courses on one term's table, linking to the archive's copies; None without an answer."""
    season = next(word for word in MIDDLE if word in slug)
    timestamp = f"{year}{MIDDLE[season]}000000"
    url = f"{law.INDEX}{year}/{slug}"
    res = fetcher.get(wayback_url(timestamp, url))
    if res is None:
        return None
    html = law._html(res)
    rows = law.parse_term_page(html, term=law.term_from_url(url), url=url, resolve=name_reader(html))
    if not rows:  # every page in PAGES has syllabi, so this is the archive's "Temporarily Offline" page
        return None
    kept = []
    for row in rows:
        row.codes = [code for code in row.codes if wanted is None or code in wanted]
        if row.codes:
            row.href = wayback_url(timestamp, row.href)
            row.instructors = [name for names in row.instructors for name in names.split("/")]
            kept.append(row)
    return kept


def rows(fetcher, since, cache=None):
    """Listed rows for law courses without a syllabus (`since` is ignored: they only fill gaps)."""
    wanted = None
    if cache is not None and hasattr(cache, "missing_courses"):
        # Externships and one-week courses too, which the web searches leave out: here the syllabus is named.
        wanted = {code.replace(" ", "") for code in cache.missing_courses() if code.startswith("LAW")}
        if not wanted:
            log.info("lawold: no missing law courses to look for")
            return
    failed = waiting = found = 0
    for year, slug in PAGES if cache is not None else PAGES[:1]:
        key = f"lawold:{year}/{slug}"
        doc = cache.listing_page(key) if cache is not None else None
        if doc is None and failed >= FAILURES_IN_A_ROW:
            waiting += 1
            continue
        if doc is None:
            page = read_page(fetcher, year, slug, wanted)
            if page is None:
                failed += 1
                waiting += 1
                continue
            failed = 0
            if cache is not None:
                cache.save_listing_page(key, {"rows": [
                    [row.codes, row.section, row.title, row.instructors, row.href] for row in page]})
        else:
            term = law.term_from_url(f"{law.INDEX}{year}/{slug}")
            page = [Row(codes=codes, section=section, title=title, instructors=instructors, href=href, term=term)
                    for codes, section, title, instructors, href in doc.get("rows", [])]
        for row in page:
            if wanted is not None:
                row.codes = [code for code in row.codes
                             if code in wanted and same_course(row.title, cache.course_title(code))]
            if not row.codes:
                continue
            row.title = ""  # listings.py fills in today's title
            row.source = "gmu-law"
            found += 1
            yield Listed(row)
    log.info("lawold: %d syllabi of missing law courses, %d pages wait for the next run", found, waiting)
