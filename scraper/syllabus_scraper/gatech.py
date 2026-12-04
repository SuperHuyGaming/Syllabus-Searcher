"""Georgia Tech syllabi from its official public library, syllabus.gatech.edu (source "gatech").

Georgia's university system requires public course syllabi (USG Board of Regents policy), and
Georgia Tech posts them at https://syllabus.gatech.edu/search-syllabi: a table of 50 rows a page
(about 520 pages, 26,000 syllabi in Dec 2026) with the course prefix and number, section,
semester, year, course name and a link to the PDF under /sites/default/files/. robots.txt blocks
/search/ but not /search-syllabi.

The PDFs stay on Georgia Tech's site: this source is link-only (scrape.py LINK_ONLY_SOURCES), so
only a link record and the searchable text are kept. Rows go to the shared path (listings.py),
which keeps the newest syllabus per course. Codes carry the school: "gatech:CS1301".
"""

import logging
import re
import time
from urllib.parse import urljoin, urlsplit, urlunsplit

from bs4 import BeautifulSoup

from .listings import Listed
from .parse import Row, Term
from .schools import school_code

log = logging.getLogger("scraper")

SCHOOL = "gatech"
BASE = "https://syllabus.gatech.edu"
LIST = f"{BASE}/search-syllabi"
MAX_PAGES = 1000  # stops at the first empty page long before this
PAUSE = 1.0  # seconds between pages, on top of the fetcher's own delay
SEASONS = {"fall": "Fall", "spring": "Spring", "summer": "Summer"}
PREFIX = re.compile(r"^[A-Z]{2,5}$")
NUMBER = re.compile(r"^\d{4}[A-Z]?$")


def clean(text):
    return re.sub(r"\s+", " ", (text or "").replace("\xa0", " ")).strip()


def _cell(tr, field):
    td = tr.find("td", class_=f"views-field-field-{field}")
    return td


def has_results(html):
    """True when the page still has library rows, even if none of them pass parse_page's checks."""
    return BeautifulSoup(html, "html.parser").find("td", class_="views-field-field-course-prefix") is not None


def parse_page(html, base=BASE):
    """[Row] for every table row with a course, a term and a PDF link."""
    soup = BeautifulSoup(html, "html.parser")
    rows = []
    for tr in soup.find_all("tr"):
        prefix_td, number_td, pdf_td = _cell(tr, "course-prefix"), _cell(tr, "course-number"), _cell(tr, "upload-a-pdf")
        season_td, section_td = _cell(tr, "semester"), _cell(tr, "section")
        # The year is the "academic-year" column whose header is "Year" (the title cell reuses that class).
        year_td = tr.find("td", attrs={"headers": "view-field-academic-year-table-column"})
        title_td = tr.find("td", attrs={"headers": "view-title-table-column"})
        if not (prefix_td and number_td and pdf_td and season_td and year_td):
            continue
        prefix, number = clean(prefix_td.get_text()).upper(), clean(number_td.get_text()).upper()
        season = SEASONS.get(clean(season_td.get_text()).lower())
        year = clean(year_td.get_text())
        link = pdf_td.find("a", href=True)
        if not (PREFIX.match(prefix) and NUMBER.match(number) and season and year.isdigit() and link):
            continue
        parts = urlsplit(urljoin(base, link["href"].strip()))
        if not parts.path.lower().endswith(".pdf"):
            continue
        # The site answers on https; the API only opens https links.
        scheme = "https" if parts.hostname == urlsplit(BASE).hostname else parts.scheme
        href = urlunsplit((scheme, parts.netloc, parts.path, parts.query, ""))
        section = clean(section_td.get_text()) if section_td else ""
        rows.append(Row(
            codes=[school_code(SCHOOL, f"{prefix}{number}")],
            section=section or "All",
            title=clean(title_td.get_text()) if title_td else "",
            instructors=["Staff"],  # the library doesn't list instructors
            href=href,
            term=Term(season, int(year)),
            source="gatech-library",
        ))
    return rows


def rows(fetcher, since, cache=None, max_pages=MAX_PAGES, sleep=time.sleep):
    """Every syllabus in the library for a course in Georgia Tech's catalog, oldest terms included;
    listings.choose keeps the newest per course."""
    found, pages, unknown = 0, 0, 0
    known = {}
    for page in range(max_pages):
        res = fetcher.get(f"{LIST}?page={page}")
        if res is None:
            log.warning("Georgia Tech syllabus library: page %d did not answer; the rest waits for the next run", page)
            break
        page_rows = parse_page(res.text)
        if not page_rows and not has_results(res.text):
            break  # past the last page
        pages += 1
        for row in page_rows:
            code = row.codes[0]
            if cache is not None and hasattr(cache, "course_title"):
                if code not in known:
                    known[code] = bool(cache.course_title(code))
                if not known[code]:
                    unknown += 1
                    continue
            found += 1
            yield Listed(row)
        sleep(PAUSE)
    log.info("Georgia Tech library: %d pages, %d syllabi of catalog courses, %d of courses not in the catalog",
             pages, found, unknown)
