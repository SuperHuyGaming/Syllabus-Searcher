"""Syllabi on old GMU department sites, found by course code in the file name (source "oldsites").

discover.py looks for addresses containing "syllab", on hosts it knows. Many old sites are missed:
their files are named only by course ("CONF300SP07.pdf", "DANC251_001.doc", "Zhang-PUBP-504-003-Fall-20.pdf"),
and Art's folder is misspelled "Sylabbi". The sites are gone, but the Internet Archive has the files.

Each FOLDERS entry is one address prefix, listed with one archive query (kept for REFRESH_DAYS,
wayback.py). Three kinds:

- syllabus folders of departments and schools: Schar and the School of Public Policy, the Carter
  School (ICAR, S-CAR), Art, Dance, Theater, Film, Nursing, Public Health, Languages, Statistics, ...
- personal pages of faculty on classweb and mason.gmu.edu: the course's page, but also notes and student work;
- course proposals sent to the Graduate Council (2005-2012, every college) and the CHSS curriculum
  committee: an approval form, for a new course usually with the syllabus attached.

Only courses still without a syllabus are looked at, and each file is read and checked first
(fullcheck.py). A real syllabus wins over a proposal. Saved as fill-only (scrape.py): it never replaces one.
"""

import logging
import re
from dataclasses import dataclass
from urllib.parse import unquote

from .discover import url_term
from .fullcheck import MIN_PARTS, Candidate, verified, wanted_codes
from .parse import SEASONS, Term
from .sources import wayback_url
from .wayback import Harvest, canonical, listed_urls, path_of, season_of, year_of

log = logging.getLogger("scraper")

# A course code in the address, and only documents: these keep the archive's answers small.
FILTERS = (
    r"mimetype:(application/(pdf|msword|vnd.openxml.*)|text/html)",
    r"urlkey:.*[^a-z][a-z]{2,4}[-_ +]*(%20)*[0-9]{3}([^0-9].*|$)",
)
FOLDER_PARTS = 2  # a department's own syllabi can be one page, and have no approval form to mistake for one
CONF_FILTERS = (r"mimetype:application/(pdf|msword)", r"urlkey:.*[0-9]{3}[^/]*")


@dataclass(frozen=True)
class Folder:
    prefix: str
    subject: str = ""  # for files named by number only: "08FA_300-2.pdf" is CONF 300
    proposals: bool = False
    personal: bool = False  # faculty and student pages: also lecture notes, essays and portfolios
    filters: tuple = FILTERS

    @property
    def harvest(self):
        return Harvest("oldsites", self.prefix, None, self.filters)


FOLDERS = [
    # Schar School, and before it the School of Public Policy (SPP) and Public and International Affairs (PIA).
    Folder("schar.gmu.edu/sites/default/files/current-students/Courses/"),
    Folder("schar.gmu.edu/wp-content/uploads/"),
    Folder("policy.gmu.edu/"),
    Folder("www.gmu.edu/depts/spp/syllabi/"),
    Folder("www.gmu.edu/departments/spp/syllabi/"),
    Folder("pia.gmu.edu/"),
    # Carter School, earlier S-CAR and ICAR.
    Folder("icar.gmu.edu/", subject="CONF", filters=CONF_FILTERS),
    Folder("scar.gmu.edu/docs/syllabi/", subject="CONF", filters=CONF_FILTERS),
    Folder("scar.gmu.edu/sites/default/files/", subject="CONF", filters=CONF_FILTERS),
    Folder("www.gmu.edu/depts/ICAR/", subject="CONF", filters=CONF_FILTERS),
    # Visual and Performing Arts.
    Folder("avt.gmu.edu/"),
    Folder("soa.gmu.edu/"),
    Folder("art.gmu.edu/wp-content/uploads/"),
    Folder("dance.gmu.edu/"),
    Folder("theater.gmu.edu/"),
    Folder("cvpa.gmu.edu/favs/downloads/"),
    Folder("favs.gmu.edu/downloads/"),
    Folder("game.gmu.edu/"),
    # Public Health.
    Folder("nursing.gmu.edu/"),
    Folder("chhs.gmu.edu/"),
    Folder("rht.gmu.edu/"),
    Folder("classweb.gmu.edu/cnhs/"),
    # Humanities, Business, Statistics.
    Folder("mcl.gmu.edu/"),
    Folder("som.gmu.edu/"),
    Folder("statistics.gmu.edu/"),
    Folder("business.gmu.edu/media/com_managedlists/"),
    Folder("philosophy.gmu.edu/"),
    Folder("ncc.gmu.edu/pdffiles/"),
    # Science and Engineering.
    Folder("chemistry.gmu.edu/"),
    Folder("bioengineering.gmu.edu/wp-content/uploads/"),
    Folder("ece.gmu.edu/sites/ece/files/syllabus/"),
    Folder("ise.gmu.edu/syllabi/"),
    Folder("seor.gmu.edu/syllabi/"),
    Folder("cs.gmu.edu/syllabus/"),
    # Education, before cehd.gmu.edu.
    Folder("gse.gmu.edu/syllabi/"),
    # Course proposals.
    Folder("provost.gmu.edu/council/courses/", proposals=True),
    Folder("provost.gmu.edu/wp-content/uploads/", proposals=True),
    Folder("www.gmu.edu/departments/provost/council/courses/", proposals=True),
    Folder("chss.gmu.edu/curriculum/docs/", proposals=True),
    # The College of Science committee's old address; coscc.py reads the files its new site still lists.
    Folder("cos.gmu.edu/coscc/wp-content/uploads/", proposals=True),
    # Departments, before they had a site of their own.
    Folder("www.gmu.edu/departments/music/"),
    Folder("www.gmu.edu/departments/comm/"),
    Folder("www.gmu.edu/depts/comm/"),
    Folder("www.gmu.edu/departments/pia/syllabi/"),
    Folder("www.gmu.edu/departments/theatre/"),
    Folder("www.gmu.edu/departments/theater/"),
    Folder("www.gmu.edu/departments/mmb/biodefense/"),
    Folder("www.gmu.edu/depts/chemistry/"),
    Folder("www.gmu.edu/departments/ICAR/", subject="CONF", filters=CONF_FILTERS),
    Folder("www.gmu.edu/departments/fld/"),
    Folder("www.gmu.edu/departments/religious_studies/"),
    Folder("www.gmu.edu/departments/philosophy/"),
    Folder("www.gmu.edu/departments/cultural/"),
    Folder("www.gmu.edu/departments/t-phd/"),
    Folder("www.gmu.edu/depts/chhs/"),
    Folder("historyarthistory.gmu.edu/documents/syllabi/"),
    Folder("civil.gmu.edu/"),
    # Personal pages of faculty (and some students). The longest lists, so they come last.
    Folder("ece.gmu.edu/~", personal=True),
    Folder("ite.gmu.edu/~", personal=True),
    Folder("math.gmu.edu/~", personal=True),
    Folder("physics.gmu.edu/~", personal=True),
    Folder("classweb.gmu.edu/", personal=True),
    Folder("osf1.gmu.edu/", personal=True),
    Folder("mason.gmu.edu/", personal=True),
]

DOCUMENT = re.compile(r"\.(pdf|docx?|html?)$", re.I)
CODE = re.compile(r"(?<![A-Za-z])([A-Za-z]{2,4})[-_ ]{0,3}(\d{3})(?!\d)")
# Cross-listed: "GEOL_CHEM_658.pdf", "BIOL_465_565.pdf" (the graduate twin has the same last two digits).
TWO_SUBJECTS = re.compile(r"(?<![A-Za-z])([A-Za-z]{2,4})[-_ ]([A-Za-z]{2,4})[-_ ]{0,3}(\d{3})(?!\d)")
TWO_NUMBERS = re.compile(r"(?<![A-Za-z])([A-Za-z]{2,4})[-_ ]{0,3}\d(\d\d)[-_ ](\d\2)(?!\d)")
# "08FA_300-2.pdf": the subject comes from the folder.
NUMBER_ONLY = re.compile(r"^(?P<yy>\d{2})(?P<season>FA|SP|SU)_(?P<num>\d{3})(?!\d)", re.I)
NUMBERED_TERM = re.compile(r"/(?P<year>20\d{2})_(?P<n>[123])/")  # policy.gmu.edu/syllabi/2007_3/ is Fall 2007
YEAR_FIRST = re.compile(r"(?<!\d)(?P<year>20\d{2})[-_ ](?P<season>Fall|Spring|Summer)(?![a-z])", re.I)
REMOVED = re.compile(r"(?<![a-z])(del|delete[sd]?|deletion|inact\w*)(?![a-z])", re.I)
# One page of a course's site, class material and student work.
NOT_SYLLABUS = re.compile(
    r"(?<![a-z])(?:policies|text ?books?|objectives|slides?|lectures?|lec[-_ ]?\d+|chap(?:ter)?[-_ ]?\d+|home ?works?"
    r"|hws?|problem[-_ ]?sets?|solutions?|proposal|contract[-_ ]?draft|papers?|essays?|reflections?|study[-_ ]?guide"
    r"|mid-?terms?|exams?|quiz(?:zes)?|lab[-_ ]?\d\d?(?!\d)|assignments?|handouts?|worksheets?|notes)(?![a-z])", re.I)
SAYS_SYLLABUS = re.compile(r"s[yi]ll?[ae]b", re.I)
STUDENT_WORK = re.compile(r"/(?:portfolio|documentation)/", re.I)
NEW = re.compile(r"(?<![a-z])new(?![a-z])", re.I)


def term_of(path):
    """The term an address names, or None: "/2007_3/", "08FA_300-2.pdf", "TECM_620_2010_Spring", "puad502_fa05"."""
    numbered = NUMBERED_TERM.search(path)
    if numbered:
        return Term(SEASONS[int(numbered.group("n")) - 1], int(numbered.group("year")))
    short = NUMBER_ONLY.match(path.rsplit("/", 1)[-1])
    if short:
        return Term(season_of(short.group("season")), year_of(short.group("yy")))
    year_first = YEAR_FIRST.search(path)
    if year_first:
        return Term(season_of(year_first.group("season")), int(year_first.group("year")))
    return url_term(path)


def codes_of(name, subject=""):
    codes = [f"{m.group(1).upper()}{m.group(2)}" for m in CODE.finditer(name)]
    codes += [f"{m.group(1).upper()}{m.group(3)}" for pattern in (TWO_SUBJECTS, TWO_NUMBERS) for m in pattern.finditer(name)]
    short = NUMBER_ONLY.match(name)
    if short and subject:
        codes.append(f"{subject}{short.group('num')}")
    if subject:
        codes = [code for code in codes if code.startswith(subject)]
    return list(dict.fromkeys(codes))


def candidates_in(folder, urls, wanted=None):
    """Candidates for the wanted courses among the archive's [(timestamp, original)] list of one folder."""
    for timestamp, original in urls:
        path = path_of(original)
        name = path.rsplit("/", 1)[-1]
        if not DOCUMENT.search(name) or (folder.proposals and REMOVED.search(name)):
            continue
        if NOT_SYLLABUS.search(name) and not SAYS_SYLLABUS.search(name) and not folder.proposals:
            continue
        if folder.personal and STUDENT_WORK.search(path):
            continue
        term = None if folder.proposals else term_of(path)
        # "CONF801FA21.pdf", archived in 2003, isn't Fall 2021: the syllabus itself says which term it is.
        if term and term.year > int(timestamp[:4]) + 1:
            term = None
        for code in codes_of(name, folder.subject):
            if wanted is not None and code not in wanted:
                continue
            url = canonical(original)
            yield Candidate(code, unquote(url), wayback_url(timestamp, url), timestamp, term,
                            rank=(0 if folder.proposals else 1 if folder.personal else 2, bool(NEW.search(name)), term.key if term else "", timestamp),
                            parts=MIN_PARTS if folder.proposals or folder.personal else FOLDER_PARTS,
                            need_subject=not folder.subject)


def rows(fetcher, since, cache=None, folders=None):
    """Listed rows for courses without a syllabus. `since` is ignored: these files are old, and only
    fill courses that have nothing."""
    wanted = wanted_codes(cache)
    if wanted is not None and not wanted:
        log.info("oldsites: no missing courses to look for (no coverage report yet?)")
        return
    found, offline = {}, 0  # one folder can hold another; the first one listed says how its files are read
    for folder in FOLDERS if folders is None else folders:
        urls = listed_urls(fetcher, folder.harvest, cache=cache)
        if urls is None:
            offline += 1
            if offline >= 2:  # each unanswered query already waited minutes
                break
            continue
        for candidate in candidates_in(folder, urls, wanted):
            found.setdefault((candidate.code, candidate.url), candidate)
        if cache is None and found:
            break  # a dry run only shows how it reads one folder
    if offline:
        log.warning("oldsites: the Internet Archive didn't list %d folders; they wait for the next run", offline)
    yield from verified(fetcher, "oldsites", found.values(), cache=cache)
