"""More candidate files for discover, aimed at courses still without a syllabus.

- psych_archive: Psychology's syllabus archive (psychsyllabi.gmu.edu, 2000-2010), whose files are
  named by course and section ("Fall10/211001.doc" is PSYC 211-001).
- sibling_guesses: a syllabus URL that names its course ("~jkaps/courses/ece331/syllabus.pdf")
  often has siblings for the same department's other courses at the same path. Missing courses are
  tried there, cross-listed pairs (431/531) first.
Every candidate is still read and checked by discover.classify before anything is saved.
"""
import hashlib
import logging
import re
import time
from datetime import datetime, timezone
from urllib.parse import unquote, urljoin, urlsplit

from .wayback import canonical

log = logging.getLogger("scraper")

PSYCH_INDEX = "https://psychsyllabi.gmu.edu/"
PSYCH_REFRESH_DAYS = 90
PSYCH_FILES_PER_COURSE = 3
_PSYCH_FILE = re.compile(r"(?<!\d)(\d{3})(\d{3})\.(docx?|pdf|html?|rtf)$", re.I)
_PAGE_YEAR = re.compile(r"(?:(20\d\d)|(?:fa|fall|sp|spr|spring|su|sum|summer)(\d\d))(?!\d)", re.I)

GUESSES_PER_RUN = 60
GUESS_MINUTES = 2
GUESSES_PER_TEMPLATE = 12
GUESS_REFRESH_DAYS = 180


def _links(html, base):
    return [urljoin(base, href) for href in re.findall(r'href="([^"#]+)"', html or "", re.I)]


def _page_year(url):
    """Year a psychsyllabi term page is for (0 when unknown); 2-digit years 00-29 are 20xx."""
    match = _PAGE_YEAR.search(unquote(url.rsplit("/", 1)[-1]))
    if not match:
        return 0
    if match.group(1):
        return int(match.group(1))
    yy = int(match.group(2))
    return 2000 + yy if yy < 30 else 1900 + yy


def _cached(cache, key, days, now):
    doc = cache.faculty_page(key) if cache is not None else None
    when = (doc or {}).get("fetchedAt")
    if when is None:
        return None
    if when.tzinfo is None:
        when = when.replace(tzinfo=timezone.utc)
    return doc if (now - when).days < days else None


def psych_archive(fetcher, cache, missing, now=None):
    """URLs of archived PSYC syllabi for missing courses, newest terms first."""
    now = now or datetime.now(timezone.utc)
    wanted_numbers = {code.split()[1] for code in missing if code.startswith("PSYC ")}
    if not wanted_numbers:
        return []
    key = "extra:psychsyllabi"
    doc = _cached(cache, key, PSYCH_REFRESH_DAYS, now)
    if doc is None:
        res = fetcher.get(PSYCH_INDEX, retries=2)
        if res is None:
            return []
        pages = sorted({u for u in _links(res.content.decode("utf-8", "replace"), PSYCH_INDEX)
                        if urlsplit(u).hostname == "psychsyllabi.gmu.edu" and u.lower().endswith(".html")
                        and _page_year(u) >= 2000})
        files = []
        for page in pages:
            p_res = fetcher.get(page, retries=1)
            if p_res is None:
                continue
            year = _page_year(page)
            for link in _links(p_res.content.decode("utf-8", "replace"), page):
                name = unquote(urlsplit(link).path).rsplit("/", 1)[-1]
                match = _PSYCH_FILE.search(name)
                if match and urlsplit(link).hostname == "psychsyllabi.gmu.edu":
                    files.append([match.group(1), year, link])
        doc = {"files": files, "fetchedAt": now}
        if cache is not None:
            cache.save_faculty_page(key, doc)
    per_course, urls = {}, []
    for number, _, link in sorted(doc.get("files") or [], key=lambda f: -f[1]):
        if number in wanted_numbers and per_course.get(number, 0) < PSYCH_FILES_PER_COURSE:
            per_course[number] = per_course.get(number, 0) + 1
            urls.append(link)
    log.info("discover: psychology archive: %d files for %d missing PSYC courses", len(urls), len(per_course))
    return urls


_GENERIC = {"syllabus", "syllabi", "syl", "syll", "course", "outline", "info", "index", "final", "spring",
            "summer", "fall", "winter", "sp", "fa", "su", "f", "s", "sec", "section", "html", "htm", "pdf", "doc",
            "docx", "dl"}
_CODE = re.compile(r"([A-Z]{2,4})\s?(\d{3})$")


def templates(known):
    """[(url with {n} in place of the course number, department, number)] from (code, url) pairs.
    Only where the code names a folder ("~jkaps/courses/ece331/syllabus.pdf") or a file whose other
    words are generic ("CS367_Syllabus_F24.html"); a title or name in the file won't fit another course."""
    out, seen = [], set()
    for code, url in known:
        parsed = _CODE.match((code or "").strip().upper())
        if not parsed:
            continue
        dept, number = parsed.groups()
        split = urlsplit(url)
        plain = unquote(split.path)
        match = None
        for match in re.finditer(rf"(?<![A-Za-z]){re.escape(dept)}[-_ ]?{number}(?!\d)", plain, re.I):
            pass
        if not match:
            continue
        last_start = plain.rfind("/") + 1
        if match.start() >= last_start:
            rest = plain[last_start:match.start()] + plain[match.end():]
            if any(word.lower() not in _GENERIC for word in re.findall(r"[A-Za-z]+", rest)):
                continue
        template = (f"{split.scheme}://{split.netloc}{plain[: match.start()]}"
                    f"{plain[match.start(): match.end()][:-3]}{{n}}{plain[match.end():]}")
        # One template per folder and department: the same folder's other file names add little.
        folder = (template.rsplit("/", 1)[0] if "{n}" in template.rsplit("/", 1)[-1] else template, dept)
        if folder not in seen:
            seen.add(folder)
            out.append((template, dept, number))
    return out


def _order(number, numbers):
    """Missing numbers to try next to `number`: cross-listed pair first, then the same level."""
    n = int(number)
    pair = [str(n + 100), str(n - 100)]
    first = [x for x in pair if x in numbers]
    rest = sorted((x for x in numbers if x not in first and x[0] == number[0]), key=lambda x: abs(int(x) - n))
    return first + rest


def sibling_guesses(fetcher, cache, missing, known, now=None, per_run=GUESSES_PER_RUN, minutes=GUESS_MINUTES):
    """Guessed URLs that answered 200; each answer is kept in fetcher.memo for classify."""
    now = now or datetime.now(timezone.utc)
    by_dept = {}
    for code in missing:
        dept, _, number = code.partition(" ")
        by_dept.setdefault(dept, set()).add(number)
    key = "extra:guesses"
    doc = (cache.faculty_page(key) if cache is not None else None) or {}
    tried = dict(doc.get("tried") or {})
    cutoff = now.timestamp() - GUESS_REFRESH_DAYS * 86400
    tried = {u: t for u, t in tried.items() if t >= cutoff}
    hits = list(doc.get("hits") or [])
    deadline = time.monotonic() + minutes * 60
    asked = 0
    for template, dept, number in templates(known):
        for other in _order(number, by_dept.get(dept, set()))[:GUESSES_PER_TEMPLATE]:
            url = template.replace("{n}", other)
            ukey = hashlib.sha1(url.encode()).hexdigest()[:16]
            if ukey in tried:
                continue
            if asked >= per_run or time.monotonic() >= deadline:
                break
            asked += 1
            tried[ukey] = now.timestamp()
            res = fetcher.get(url, retries=1)
            if res is not None and getattr(res, "content", b""):
                if hasattr(fetcher, "remember"):
                    fetcher.remember(canonical(url), res)
                if url not in hits:
                    hits.append(url)
        if asked >= per_run or time.monotonic() >= deadline:
            break
    if cache is not None:
        cache.save_faculty_page(key, {"tried": tried, "hits": hits})
    log.info("discover: sibling guesses: %d tried this run, %d answered so far", asked, len(hits))
    return hits
