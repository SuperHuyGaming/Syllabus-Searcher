"""Schar School syllabi of 2019-2024, read in the Internet Archive (source "scharold").

schar.gmu.edu had one page per subject and term ("govt-spring-2023") that listed each class, its instructor
and a link to its syllabus. The pages are gone and so is the server behind the links (mymasonportal), but the
archive has both. schar.py's newer files are found by wayback.py ("schar").

The archive's index says which files it has, about 800 of the 1,070. A page never changes any more, so each is
read once and what it lists is kept in MongoDB ("listing_pages"), like the index.
Numbers get reused, so a class only counts when it had the title the course has today, or when the course is a
special-topics one, whose classes each have their own.
"""

import logging
import re
import time
from urllib.parse import unquote

from bs4 import BeautifulSoup, NavigableString

from .cehd import instructors
from .lawold import same_course
from .listings import Listed
from .parse import Row, parse_term
from .sources import wayback_url
from .wayback import cdx_query

log = logging.getLogger("scraper")

FAILURES_IN_A_ROW = 3  # pages; then the archive is down and the rest waits for the next run
SITE = "https://schar.gmu.edu/{}/academic-advising-student-services/course-syllabi/{}"
FILES = "/orgs/AU_Schar_Web/"
INDEX_ID = "scharold:index"
# "timestamp:page" of the pages that link to files the archive has, newest term first.
PAGES = tuple(tuple(page.split(":")) for page in """
    20240606205023:biod-syllabi-fall-2024 20240520080659:gcp-syllabi-fall-2024 20240606205023:govt-syllabi-fall-2024
    20240606205024:odkm-syllabi-fall-2024 20240710030557:pogo-syllabi-fall-2024
    20240606205024:puad-syllabi-fall-2024 20240606205024:pubp-syllabi-fall-2024 20240606205024:biod-summer-2024
    20240606205023:gcp-summer-2024 20240606205023:govt-summer-2024 20240606205023:odkm-summer-2024
    20240709193944:pogo-summer-2024 20240606205023:puad-summer-2024 20231030201458:biod-spring-2024
    20240606205024:gcp-spring-2024 20231030201458:govt-spring-2024 20231030201458:odkm-spring-2024
    20240606205024:pogo-spring-2024 20231030201500:puad-spring-2024 20231030202403:pubp-spring-2024
    20230417030344:biod-fall-2023 20230415212817:govt-fall-2023 20230608202626:odkm-fall-2023
    20230417032907:pogo-fall-2023 20230417030344:puad-fall-2023 20230415214619:pubp-fall-2023
    20230330003318:govt-summer-2023 20230322192426:irtn-summer-2023 20230525010957:odkm-summer-2023
    20230304021056:pogo-summer-2023 20230322191655:puad-summer-2023 20230207215027:biod-spring-2023
    20230207220222:govt-spring-2023 20230113204230:itrn-spring-2023 20230113204226:odkm-spring-2023
    20230113204218:pogo-spring-2023 20230114201413:puad-spring-2023 20230113204214:pubp-spring-2023
    20221208065343:biod-fall-2022 20230207210438:govt-fall-2022 20221208054043:itrn-fall-2022
    20230206084810:odkm-fall-2022 20221208071123:pogo-fall-2022 20230113204216:puad-fall-2022
    20221208052331:pubp-fall-2022 20230206091643:biod-summer-2022 20230206095435:govt-summer-2022
    20230113204217:itrn-summer-2022 20221208070246:odkm-summer-2022 20221208061950:pogo-summer-2022
    20221208070607:puad-summer-2022 20221208065257:pubp-summer-2022 20230113204232:biod-spring-2022
    20221208060915:govt-spring-2022 20230114201416:itrn-spring-2022 20230207083612:odkm-spring-2022
    20230114201417:pogo-spring-2022 20230113204215:puad-spring-2022 20230113204221:pubp-spring-2022
    20230113204217:biod-fall-2021 20230113204217:govt-fall-2021 20221208052046:itrn-fall-2021
    20221208051328:odkm-fall-2021 20230113204215:pogo-fall-2021 20230113204216:puad-fall-2021
    20230113204218:pubp-fall-2021 20230113204220:govt-summer-2021 20230113204217:itrn-summer-2021
    20230207084144:odkm-summer-2021 20230113204227:pogo-summer-2021 20230113204221:puad-summer-2021
    20230113204217:biod-spring-2021 20230206085937:govt-spring-2021 20230113204214:itrn-spring-2021
    20230114201414:odkm-spring-2021 20230207072439:pogo-spring-2021 20230113204228:puad-spring-2021
    20230113204219:pubp-spring-2021 20230113204217:biod-fall-2020 20230113204215:govt-fall-2020
    20230114201415:itrn-fall-2020 20230113204218:odkm-fall-2020 20230113204220:pogo-fall-2020
    20230113204216:puad-fall-2020 20230113204215:pubp-fall-2020 20230207075222:govt-summer-2020
    20230114202916:itrn-summer-2020 20230113204219:odkm-summer-2020 20230113204217:pogo-summer-2020
    20230113204218:puad-summer-2020 20230113204215:biod-spring-2020 20230113204214:itrn-spring-2020
    20230921175329:odkm-spring-2020-archived 20230113204222:pogo-spring-2020 20230113204219:puad-spring-2020
    20230113204216:pubp-spring-2020 20210601192040:biod-fall-2019 20210622200509:govt-fall-2019
    20210622203520:itrn-fall-2019 20210601192037:odkm-fall-2019 20210601181120:pogo-fall-2019
    20210622202933:puad-fall-2019 20210601221743:pubp-fall-2019 20210601220234:govt-summer-2019
    20210601172809:itrn-summer-2019 20210601182847:odkm-summer-2019 20210602002330:pogo-summer-2019
    20210601170549:puad-summer-2019 20210601192043:pubp-summer-2019 20210622203722:biod-spring-2019
    20210622211511:govt-spring-2019 20210601174231:itrn-spring-2019 20210601181117:odkm-spring-2019
    20210622205436:pogo-spring-2019 20210601221747:puad-spring-2019 20210601200943:pubp-spring-2019
""".split())

CLASS = re.compile(r"^\W*([A-Z]{3,4})[\s-]*(\d{3})(?:-([A-Z0-9]{3})(?![A-Z0-9]))?[^:]*:\s*(.+)$", re.S)
NUMBER_IN_NAME = re.compile(r"(?<!\d)(\d{3})(?!\d)")
MISSPELLED = {"OKDM": "ODKM", "GVOT": "GOVT", "PUPB": "PUBP", "PAUD": "PUAD"}


def page_url(slug):
    return SITE.format("programs" if slug.endswith("2019") else "current-students", slug)


def page_term(slug):
    return parse_term(" ".join(re.search(r"(spring|summer|fall)-(\d{4})", slug).groups()))


def parse_page(html, timestamp, term):
    """[Row] of one page: "<a href=...>GOVT-304-001: American State and Local Government</a> Instructor: William Bolling"."""
    soup = BeautifulSoup(html, "html.parser")
    found = []
    for link in soup.find_all("a", href=True):
        href = re.sub(r"^//", "https://", re.sub(r"^https?://web\.archive\.org/web/\w+/", "", link["href"].strip()))
        named = CLASS.search(re.sub(r"\s+", " ", link.get_text(" ")).strip())
        if FILES not in href or not named:
            continue
        subject, number, section, title = named.groups()
        # "Deitz-GOVT-442-001-SP-23.pdf" under "GOVT-422-001": one of the two is wrong.
        in_name = NUMBER_IN_NAME.findall(href.rsplit("/", 1)[-1])
        if in_name and number not in in_name:
            continue
        who = ""
        for node in link.next_elements:
            if getattr(node, "name", None) == "p" or getattr(node, "name", None) == "a" and node.get_text(strip=True):
                break
            if type(node) is NavigableString and re.search(r"Instructors?:", node):
                who = re.sub(r"\s+", " ", node).split(":", 1)[1]
                break
        found.append(Row(codes=[f"{MISSPELLED.get(subject, subject)}{number}"], section=section or "All",
                         title=title.strip(), instructors=instructors(who),
                         href=wayback_url(timestamp, href), term=term))
    return found


def names_course(code):
    """accepts() for Listed: the file names the course's number, unless it is a scan without text."""
    number = re.search(r"\d+", code).group()
    return lambda text: len(text.strip()) < 200 or re.search(rf"(?<!\d){number}(?!\d)", text) is not None


def file_key(href):
    """The part of a file's address that is the same in the pages and in the index."""
    return unquote(href).rpartition(FILES)[2].lower()


def archived_files(fetcher, cache=None, sleep=time.sleep):
    """file_key of every file the archive has, or None while it is offline. The file server sent every reader on
    to another address, so the index has its files as redirects."""
    doc = cache.listing_page(INDEX_ID) if cache is not None else None
    listed = (doc or {}).get("files")  # file_keys
    if not listed:
        listed = cdx_query(fetcher, [("url", f"mymasonportal.gmu.edu/bbcswebdav{FILES}"), ("matchType", "prefix"),
                                     ("output", "json"), ("fl", "original"), ("filter", "statuscode:302"),
                                     ("collapse", "urlkey")], "the Schar files", sleep=sleep)
        listed = [file_key(row[0]) for row in (listed or [])[1:]]  # first row is the header
        if not listed:
            return None
        if cache is not None:
            cache.save_listing_page(INDEX_ID, {"files": listed})
    return set(listed)


def rows(fetcher, since, cache=None, sleep=time.sleep):
    """Listed rows of every page whose file is archived. `since` is ignored: the oldest page is newer."""
    archived = archived_files(fetcher, cache=cache, sleep=sleep)
    if archived is None:
        log.warning("scharold: the Internet Archive's index is offline; everything waits for the next run")
        return
    failed = waiting = found = renamed = gone = 0
    for timestamp, slug in PAGES if cache is not None else PAGES[:1]:
        key, term = f"scharold:{slug}", page_term(slug)
        doc = cache.listing_page(key) if cache is not None else None
        if doc is None:
            res = fetcher.get(wayback_url(timestamp, page_url(slug))) if failed < FAILURES_IN_A_ROW else None
            page = parse_page(res.text, timestamp, term) if res is not None else []
            if not page:  # every page in PAGES has files, so this is the archive's "Temporarily Offline" page
                failed += 1
                waiting += 1
                continue
            failed = 0
            if cache is not None:
                cache.save_listing_page(key, {"rows": [
                    [row.codes, row.section, row.title, row.instructors, row.href] for row in page]})
        else:
            page = [Row(codes=codes, section=section, title=title, instructors=names, href=href, term=term)
                    for codes, section, title, names, href in doc.get("rows", [])]
        for row in page:
            code = row.codes[0]
            topics = getattr(cache, "is_special_topics", None)
            if topics is None or not topics(code):
                if cache is not None and not same_course(row.title, cache.course_title(code)):
                    renamed += 1
                    continue
                row.title = ""  # listings.py fills in today's title
            row.source = "gmu-schar"
            if file_key(row.href) not in archived:
                gone += 1
                continue
            found += 1
            yield Listed(row, accepts=names_course(code))
    log.info("scharold: %d syllabi listed, %d not archived, %d of courses with another title today or none, "
             "%d pages wait for the next run", found, gone, renamed, waiting)
