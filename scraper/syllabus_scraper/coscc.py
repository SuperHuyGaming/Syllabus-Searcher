"""Syllabi attached to course proposals of the College of Science Curriculum Committee (source "coscc").

coscc.science.gmu.edu/meeting-archives/ lists every meeting's agenda since 2010, newest first, a few
meetings per page. Each new or changed course is a link, "GGS 434: Three-Dimensional GIS*", to a PDF
under /wp-content/uploads/: the approval form, and for most new courses the proposed syllabus after it.
They cover BIOL, FRSC, CHEM, EVPP, CONS, GEOL, PHYS and the rest of the college.

Many of the PDFs are the form alone, so each file is read and checked first (fullcheck.py), and only
for courses still without a syllabus. The links are kept in MongoDB ("listing_pages") for REFRESH_DAYS.
robots.txt allows the pages and asks for 10 seconds between requests (CRAWL_DELAY).
"""

import logging
import re
import time
from datetime import datetime, timedelta, timezone
from urllib.parse import unquote, urljoin, urlsplit

from bs4 import BeautifulSoup

from .fullcheck import Candidate, verified, wanted_codes

log = logging.getLogger("scraper")

HOST = "coscc.science.gmu.edu"
INDEX = f"https://{HOST}/meeting-archives/"
CRAWL_DELAY = 10
REFRESH_DAYS = 30
MAX_PAGES = 40  # 18 on 2026-12-22
READS_PER_RUN = 60  # about 10 minutes at CRAWL_DELAY
CACHE_ID = "coscc:links"

CODE = re.compile(r"(?<![A-Za-z])([A-Z]{2,4})[-_ ]{0,3}(\d{3})(?!\d)")
REMOVED = re.compile(r"(?<![a-z])(del|delete[sd]?|deletion|inact\w*)(?![a-z])", re.I)
NEW = re.compile(r"(?<![a-z])new", re.I)
UPLOADED = re.compile(r"/uploads/(\d{4}/\d{2})/")


class PoliteFetcher:
    """The run's fetcher, waiting CRAWL_DELAY before each request."""

    def __init__(self, fetcher, sleep=time.sleep):
        self.fetcher = fetcher
        self.sleep = sleep

    def get(self, url, retries=3):
        self.sleep(max(0, CRAWL_DELAY - getattr(self.fetcher, "delay", 0)))
        return self.fetcher.get(url, retries=retries)

    def remember(self, url, res):
        if hasattr(self.fetcher, "remember"):
            self.fetcher.remember(url, res)


def parse_page(html, url=INDEX):
    """([(link text, file url)], number of the last archive page) of one archive page."""
    soup = BeautifulSoup(html, "html.parser")
    links, last = [], 1
    for a in soup.find_all("a", href=True):
        href = urljoin(url, a["href"].strip())
        parts = urlsplit(href)
        if parts.hostname != HOST:
            continue
        page = re.search(r"/meeting-archives/page/(\d+)/?$", parts.path)
        if page:
            last = max(last, int(page.group(1)))
        elif "/wp-content/uploads/" in parts.path and re.search(r"\.(pdf|docx?)$", parts.path, re.I):
            links.append((re.sub(r"\s+", " ", a.get_text(" ")).strip(), href))
    return links, last


def read_links(fetcher, cache=None, now=None):
    """Every file link of the archive, kept for REFRESH_DAYS. A dry run reads only the first page."""
    now = now or datetime.now(timezone.utc)
    doc = cache.listing_page(CACHE_ID) if cache is not None else None
    fetched = (doc or {}).get("fetchedAt")
    if fetched is not None and fetched.tzinfo is None:
        fetched = fetched.replace(tzinfo=timezone.utc)
    kept = [tuple(link) for link in (doc or {}).get("links", [])]
    if fetched and now - fetched < timedelta(days=REFRESH_DAYS):
        return kept
    links, page, last = [], 1, 1
    while page <= min(last, MAX_PAGES):
        url = INDEX if page == 1 else f"{INDEX}page/{page}/"
        res = fetcher.get(url)
        if res is None:
            log.warning("coscc: archive page %d didn't answer; using the list kept before", page)
            return kept or links
        found, seen = parse_page(res.text, url)
        links += found
        last = max(last, seen) if cache is not None else 1
        page += 1
    links = list(dict.fromkeys(links))
    if cache is not None and links:
        cache.save_listing_page(CACHE_ID, {"fetchedAt": now, "links": [list(link) for link in links]})
    return links


def candidates_in(links, wanted=None):
    """Candidates for the wanted courses. The course is read from the link text, else the file name."""
    for text, href in links:
        name = unquote(urlsplit(href).path).rsplit("/", 1)[-1]
        if REMOVED.search(name) or REMOVED.search(text):
            continue
        uploaded = UPLOADED.search(href)
        rank = (bool(NEW.search(name)), uploaded.group(1) if uploaded else "")
        for subject, number in dict.fromkeys(CODE.findall(text) or CODE.findall(name.upper())):
            code = f"{subject}{number}"
            if wanted is None or code in wanted:
                yield Candidate(code, unquote(href), href, rank=rank)


def rows(fetcher, since, cache=None, sleep=time.sleep):
    """Listed rows for courses without a syllabus (`since` is ignored: they only fill gaps)."""
    wanted = wanted_codes(cache)
    if wanted is not None and not wanted:
        log.info("coscc: no missing courses to look for (no coverage report yet?)")
        return
    polite = PoliteFetcher(fetcher, sleep=sleep)
    found = candidates_in(read_links(polite, cache=cache), wanted)
    yield from verified(polite, "coscc", found, cache=cache, reads_per_run=READS_PER_RUN)
