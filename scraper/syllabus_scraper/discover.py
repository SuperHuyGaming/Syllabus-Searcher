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
   sources already cover are skipped. Recent Common Crawl indexes (CC_CRAWLS) are also queried for
   *.gmu.edu "syllab" URLs and added as live-only candidates; finished crawls are cached in MongoDB
   ("listing_pages") and not asked again.
2. Each candidate is downloaded (live first, then the archive's copy) and read: it must look like a
   syllabus (grading, office hours, ... see search.is_syllabus_text) and name a course that is in the
   catalog. The term comes from the text or the file name, the section and instructor from the text.
   Word (.docx) files are read too. Every verdict is kept in MongoDB ("listing_pages"), so a file is
   read once; at most CLASSIFY_PER_RUN new files are read a run.
3. Rows go to the shared path (listings.py): newest syllabus per course, gaps first, a newer one
   replaces it later. The file read in step 2 is reused when it is saved (Fetcher.memo).
"""

import gzip
import json
import logging
import re
import time
import zlib
from datetime import datetime, timedelta, timezone
from urllib.parse import unquote, urljoin, urlsplit

from bs4 import BeautifulSoup
import requests

from . import docx
from .forms import is_full_syllabus, without_form
from .listings import KEEP_ALL, Listed, dept_of
from .parse import SEASONS, Row, Term, parse_term, year_of
from .names import instructor_in
from .search import TEXT_HEAD, UNKNOWN_TERM, is_listing_page, is_syllabus_text, opens_with, section_in
from .sources import wayback_url
from .store import detect_content_type
from .text import extract_text
from .unanswered import FAILURES_IN_A_ROW, GIVE_UP_AFTER, Unanswered
from . import extra, schedule
from .wayback import OLDEST, canonical, cdx_query

log = logging.getLogger("scraper")

# Hosts with many personal or department pages, queried directly (one CDX query each).
HOSTS = [
    # GMU's shared WordPress uploads: Public Health (HAP, HI), Business (MKTG, REAL, GBUS) and others post
    # syllabi here. First, because mason.gmu.edu alone takes many runs (165 index pages at about 12 a
    # run), and webdocs holds current syllabi. The Schar harvest (wayback.py) reads only Schar's
    # "-Accessible" files.
    "webdocs.gmu.edu",
    "people-ece.vse.gmu.edu",
    "mason.gmu.edu", "chhs.gmu.edu", "publichealth.gmu.edu", "nursing.gmu.edu",
    "civil.gmu.edu", "statistics.gmu.edu", "law.gmu.edu", "business.gmu.edu", "som.gmu.edu",
    "cvpa.gmu.edu", "music.gmu.edu", "soa.gmu.edu", "art.gmu.edu", "dance.gmu.edu", "theater.gmu.edu", "honors.gmu.edu",
    "english.gmu.edu", "history.gmu.edu", "economics.gmu.edu", "philosophy.gmu.edu", "psychology.gmu.edu",
    "sociology.gmu.edu", "communication.gmu.edu", "mcl.gmu.edu", "physics.gmu.edu", "chemistry.gmu.edu",
    "cos.gmu.edu", "ggs.gmu.edu", "esp.gmu.edu", "spp.gmu.edu", "schar.gmu.edu", "scar.gmu.edu",
    "carter.gmu.edu", "carterschool.gmu.edu", "ses.gmu.edu", "rht.gmu.edu", "cec.gmu.edu", "volgenau.gmu.edu",
    "bioengineering.gmu.edu", "me.gmu.edu", "mechanical.gmu.edu", "cyber.gmu.edu", "c5i.gmu.edu", "cnl.gmu.edu",
    "krasnow.gmu.edu", "politicalscience.gmu.edu",
    "people.cs.gmu.edu", "kpmoran.cs.gmu.edu", "nlp.cs.gmu.edu", "c4i.gmu.edu", "seor.vse.gmu.edu",
    "bas.gmu.edu", "computing.gmu.edu", "honorscollege.gmu.edu", "biology.gmu.edu",
]
# Faculty home pages often name a syllabus after the course ("cs367.html", "211syl.pdf") without the
# word "syllabus", so these hosts are also read with FILE_NAME_URL (its own index walk and bookmark).
# webdocs names them the same way ("HAP-396_DL1-DL2_Spring-2026_Cohen.pdf").
FACULTY_HOSTS = [
    "webdocs.gmu.edu", "people-ece.vse.gmu.edu", "people.cs.gmu.edu", "kpmoran.cs.gmu.edu",
    "mason.gmu.edu", "c4i.gmu.edu", "seor.vse.gmu.edu", "physics.gmu.edu",
]
# Live, dated syllabi on faculty sites that the archive doesn't hold yet (checked 2026-12-08). They are read
# like any other candidate (each verdict is kept), without an archive copy to fall back to.
# Personal sites of GMU faculty outside gmu.edu that post their GMU syllabi (checked by hand).
OFFSITE_FACULTY_HOSTS = {
    "dkepplinger.org", "jauerbach.github.io", "yichez.site", "atimidmule.org", "musi215.meganlavengood.com",
}

SEEDS = [
    # ECE, AVT, MUSI and other faculty syllabi from the department research (2026-12-09, verified 200).
    "https://atimidmule.org/wp-content/uploads/2026/08/AVT-280_001_Introduction-to-New-Media-Arts_Davis_FA26.pdf",
    "https://atimidmule.org/wp-content/uploads/2026/08/AVT-280_002_Introduction-to-New-Media-Arts_Davis_FA26.pdf",
    "https://cnl.gmu.edu/bjabbari/courses/ece462f2017/syllabus.html",
    "https://cnl.gmu.edu/bjabbari/courses/ece528/Syllabus.pdf",
    "https://cnl.gmu.edu/bjabbari/courses/ece528f2019/syllabus.html",
    "https://cnl.gmu.edu/bjabbari/courses/ece528f2020/syllabus.html",
    "https://cnl.gmu.edu/bjabbari/courses/ece528f2021/syllabus.html",
    "https://cnl.gmu.edu/bjabbari/courses/ece629/Syllabus.pdf",
    "https://cnl.gmu.edu/bjabbari/courses/ece642f2017/syllabus.html",
    "https://cnl.gmu.edu/bjabbari/courses/ece642s2022/syllabus.html",
    "https://cnl.gmu.edu/bjabbari/courses/ece741s2017/syllabus.html",
    "https://cnl.gmu.edu/teach.html",
    "https://jqub.ece.gmu.edu/2022/01/01/HA4ML/",
    "https://jqub.ece.gmu.edu/2024/01/01/24SECE448",
    "https://mason.gmu.edu/~alaemmer/bio214/main.html",
    "https://mason.gmu.edu/~alaemmer/bio214/syllabus-214-fall-2026.pdf",
    "https://people-ece.vse.gmu.edu/~bmark/syllabi/ECE465_Syllabus_Fall2022_001.pdf",
    "https://people-ece.vse.gmu.edu/~gbeale/ece_521/syl_521_s13.html",
    "https://people-ece.vse.gmu.edu/~kgaj/syllabi/ECE699_Syllabus_Spring2024_001_DL1.pdf",
    "https://yichez.site/images/ECE448_Syllabus_Spring_2026.pdf",
    # CHEM, BIOL, STAT and other science faculty syllabi on personal sites (found 2026-12-08, verified 200).
    "https://coscc.science.gmu.edu/wp-content/uploads/2024/05/CHEM-322_Quantitative-Chemical-Analysis-Lecture.pdf",
    "https://coscc.science.gmu.edu/wp-content/uploads/2024/12/BIOL-400_News-and-Views_Selected-Topics.pdf",
    "https://coscc.science.gmu.edu/wp-content/uploads/2025/12/BIOL-215_Cell-Structure-and-Function-Laboratory-All.pdf",
    "https://dkepplinger.org/pub/syllabus/stat463_f2023.pdf",
    "https://dkepplinger.org/pub/syllabus/stat463_f2024.html",
    "https://dkepplinger.org/pub/syllabus/stat507_s2025.html",
    "https://dkepplinger.org/pub/syllabus/stat634_s2021.pdf",
    "https://dkepplinger.org/pub/syllabus/stat634_s2022.pdf",
    "https://dkepplinger.org/pub/syllabus/stat665_f2021.pdf",
    "https://dkepplinger.org/pub/syllabus/stat665_f2023.pdf",
    "https://dkepplinger.org/pub/syllabus/stat778_s2023.pdf",
    "https://dkepplinger.org/pub/syllabus/stat778_s2024.pdf",
    "https://dkepplinger.org/pub/syllabus/stat778_s2025.html",
    "https://mason.gmu.edu/~alaemmer/bio102/syllabus-summer-2026.pdf",
    "https://mason.gmu.edu/~bbishop1/Chem468%20combined%20syllabus-2015.pdf",
    "https://mason.gmu.edu/~bbishop1/chem660syllabus.html",
    "https://mason.gmu.edu/~csutton/syl346.html",
    "https://mason.gmu.edu/~csutton/syl472.html",
    "https://mason.gmu.edu/~csutton/syl544.html",
    "https://mason.gmu.edu/~csutton/syl554.html",
    "https://mason.gmu.edu/~csutton/syl652.html",
    "https://mason.gmu.edu/~csutton/syl652002.html",
    "https://mason.gmu.edu/~csutton/syl672.html",
    "https://mason.gmu.edu/~csutton/sylnew652.html",
    "https://mason.gmu.edu/~ggrant1/images/BIOL213.pdf",
    "https://mason.gmu.edu/~ggrant1/images/BIOL484.pdf",
    "https://mason.gmu.edu/~ggrant1/images/BIOL485.pdf",
    "https://mason.gmu.edu/~ggrant1/images/BIOL498.pdf",
    "https://mason.gmu.edu/~ggrant1/images/BIOL585.pdf",
    "https://mason.gmu.edu/~ggrant1/images/BIOS740.pdf",
    "https://mason.gmu.edu/~grobert1/2020syl641.htm",
    "https://mason.gmu.edu/~grobert1/211syl_Fall2020.htm",
    "https://mason.gmu.edu/~grobert1/212syl_Summer2019.htm",
    "https://mason.gmu.edu/~grobert1/441syl2017.htm",
    "https://mason.gmu.edu/~grobert1/441syl2019.htm",
    "https://mason.gmu.edu/~grobert1/441syl2020.htm",
    "https://mason.gmu.edu/~hjing2/Syllabus/Chem%20336%20Syllabus-18%20Spring.pdf",
    "https://mason.gmu.edu/~jschreif/211/211syl/211syl.htm",
    "https://mason.gmu.edu/~jschreif/212/syl/212syl.htm",
    "https://mason.gmu.edu/~jschreif/422/syl/422.htm",
    "https://mason.gmu.edu/~jschreif/728/728syl.htm",
    "https://mason.gmu.edu/~kdavies/211SYL-07.html",
    "https://mason.gmu.edu/~kdavies/446SYL-Fall-11.html",
    "https://mason.gmu.edu/~kknierie/syllabus.html",
    "https://mason.gmu.edu/~lliotta/Spring%202008%20Bios%20743%20Syllabus.htm",
    "https://mason.gmu.edu/~lrockwoo/308%20Lecture%20Syllabus_Summer2014.doc",
    "https://mason.gmu.edu/~lrockwoo/648%20Syllabus%20fall%202014.doc",
    "https://mason.gmu.edu/~lrockwoo/New%20syllabus%20of%20543.doc",
    "https://mason.gmu.edu/~mghani4/Syllabus.html",
    "https://mason.gmu.edu/~mkocache/BIOL305%20Summer%20Syllabus.doc",
    "https://mason.gmu.edu/~mkocache/SYLLABUS.fall.DOC",
    "https://mason.gmu.edu/~mkocache/Syllabus.DOC",
    "https://mason.gmu.edu/~rhoneych/313syllb.pdf",
    "https://mason.gmu.edu/~rhoneych/617syllb.pdf",
    "https://mason.gmu.edu/~sslayden/Chem350/info/350syll.htm",
    "https://mason.gmu.edu/~sslayden/lec/313/313-syll.htm",
    "https://mason.gmu.edu/~vthomps2/syllabus.html",
    "https://www3.gmu.edu/schools/vse/seor/syllabi/14B/OR719.pdf",
    "https://people.cs.gmu.edu/~xiao/Teaching/CS480_Spring2026/syllabus.html",
    "https://people.cs.gmu.edu/~kandrea/courses/F24/CS367_Syllabus_F24.html",
    # Health Administration's Spring 2026 syllabi on webdocs (found 2026-12-08, not archived yet).
    "https://webdocs.gmu.edu/wp-content/uploads/HAP-417-Spring-2026-Syllabus-Geschke.pdf",
    "https://webdocs.gmu.edu/wp-content/uploads/HAP-416-Spring-2026-Syllabus-Geschke.pdf",
    "https://webdocs.gmu.edu/wp-content/uploads/HAP-445-Syllabus-Spring-2026-Hightower.pdf",
    "https://webdocs.gmu.edu/wp-content/uploads/HAP-201_Syllabi_SPRING_2026_DeStefano.pdf",
    "https://webdocs.gmu.edu/wp-content/uploads/HAP-396_DL1-DL2_Spring-2026_Cohen.pdf",
    # Live faculty syllabi on mason.gmu.edu (verified 200 on 2026-12-08).
    "https://mason.gmu.edu/~alaemmer/bio103/syllabus-fall-2026.pdf",
    "https://mason.gmu.edu/~alaemmer/bio103/syllabus-summer-2026.pdf",
    "https://mason.gmu.edu/~egero/homepage/Course_Offerings_files/ACTING_I_SYLLABUS.pdf",
    "https://mason.gmu.edu/~spatanar/465_syllabus.html",
    "https://mason.gmu.edu/~spatanar/315_syllabus.html",
    "https://mason.gmu.edu/~hjing2/Syllabus/Syllabus%20CHEM212-004-Spring%202018.pdf",
    # Live ECE faculty syllabi on people-ece.vse.gmu.edu (verified 200 on 2026-12-08).
    "https://people-ece.vse.gmu.edu/~kgaj/syllabi/ECE545_Syllabus_Fall2026_001_DL1.pdf",
    "https://people-ece.vse.gmu.edu/~kgaj/syllabi/PQC_Syllabus_Fall2026_001_DL1.pdf",
    "https://people-ece.vse.gmu.edu/~jkaps/courses/ece331/syllabus.pdf",
    "https://people-ece.vse.gmu.edu/~jkaps/courses/ece445/syllabus.pdf",
    "https://people-ece.vse.gmu.edu/~jkaps/courses/ece447-f20/syllabus.pdf",
    "https://people-ece.vse.gmu.edu/~jkaps/courses/ece511-f11/syllabus.pdf",
    "https://people-ece.vse.gmu.edu/~bmark/syllabi/ECE201_Syllabus_Spring2023_001.pdf",
    "https://people-ece.vse.gmu.edu/~qli/ECE305/ECE305%20syllabus%20Spring2023.pdf",
    "https://people-ece.vse.gmu.edu/~hayes/courses/SignalAnalysis/Syllabus.pdf",
    "https://people-ece.vse.gmu.edu/~hayes/courses/SignalsSystems/Syllabus.pdf",
    "https://people-ece.vse.gmu.edu/~clorie/courses/spring2014/ece331/syllabus.pdf",
    "https://people-ece.vse.gmu.edu/~clorie/courses/spring2014/ece447/syllabus.pdf",
    "https://people-ece.vse.gmu.edu/~clorie/courses/spring2014/ece286/syllabus.pdf",
    "https://people-ece.vse.gmu.edu/kwage/courses/syllabi/ece201_fall2018_syllabus.pdf",
    "https://people-ece.vse.gmu.edu/kwage/courses/syllabi/ece220_spring2020_syllabus.pdf",
    "https://people-ece.vse.gmu.edu/kwage/courses/syllabi/ece320_spring2017_syllabus.pdf",
    "https://people-ece.vse.gmu.edu/kwage/courses/syllabi/ece499_fall2020_syllabus.pdf",
    "https://people-ece.vse.gmu.edu/kwage/courses/syllabi/ece590_fall2016_syllabus.pdf",
    "https://people-ece.vse.gmu.edu/kwage/courses/syllabi/ece754_spring2021_syllabus.pdf",
    "https://people-ece.vse.gmu.edu/kwage/courses/syllabi/ece754_spring2019_syllabus.pdf",
    # Live CS syllabi on nlp.cs.gmu.edu and people.cs.gmu.edu (verified 200 on 2026-12-08).
    "https://nlp.cs.gmu.edu/course/cs478-fall23/syllabus/",
    "https://nlp.cs.gmu.edu/course/cs478-fall24/syllabus/",
    "https://nlp.cs.gmu.edu/course/cs478-fall26/syllabus/",
    "https://nlp.cs.gmu.edu/course/cs478-spring23/syllabus/",
    "https://nlp.cs.gmu.edu/course/cs499-spring21/syllabus/",
    "https://nlp.cs.gmu.edu/course/cs499-spring22/syllabus/",
    "https://nlp.cs.gmu.edu/course/cs678-fall22/syllabus/",
    "https://nlp.cs.gmu.edu/course/cs678-fall23/syllabus/",
    "https://nlp.cs.gmu.edu/course/cs678-fall24/syllabus/",
    "https://nlp.cs.gmu.edu/course/cs678-fall25/syllabus/",
    "https://nlp.cs.gmu.edu/course/cs678-fall26/syllabus/",
    "https://nlp.cs.gmu.edu/course/cs678-spring23/syllabus/",
    "https://nlp.cs.gmu.edu/course/cs678-spring24/syllabus/",
    "https://nlp.cs.gmu.edu/course/cs688-spring22/syllabus/",
    "https://nlp.cs.gmu.edu/course/cs695-fall20/syllabus/",
    "https://nlp.cs.gmu.edu/course/cs695-fall21/syllabus/",
    "https://nlp.cs.gmu.edu/course/cs795-fall25/syllabus/",
    "https://nlp.cs.gmu.edu/course/cs795-fall26/syllabus/",
    "https://nlp.cs.gmu.edu/course2/cs499-spring21/syllabus/",
    "https://people.cs.gmu.edu/~gordon/teaching/crypto/syllabus.html",
    # Live CYSE / SYST / OR / ISA syllabi on c4i.gmu.edu (verified 200 on 2026-12-08).
    "https://c4i.gmu.edu/~pcosta/syllabi/CYSE220_S16_Syllabus.pdf",
    "https://c4i.gmu.edu/~pcosta/syllabi/CYSE700_S25_Syllabus.pdf",
    "https://c4i.gmu.edu/~pcosta/syllabi/ISA763_F14_Syllabus.pdf",
    "https://c4i.gmu.edu/~pcosta/syllabi/OR719_S10_Syllabus.pdf",
    "https://c4i.gmu.edu/~pcosta/syllabi/OR719_S14_Syllabus.pdf",
    "https://c4i.gmu.edu/~pcosta/syllabi/Syst221_S12_Syllabus.pdf",
    "https://c4i.gmu.edu/~pcosta/syllabi/Syst221_S13_Syllabus.pdf",
    "https://c4i.gmu.edu/~pcosta/syllabi/Syst371_S13_Syllabus.pdf",
    "https://c4i.gmu.edu/~pcosta/syllabi/Syst371_S14_Syllabus.pdf",
    "https://c4i.gmu.edu/~pcosta/syllabi/Syst371_S15_Syllabus.pdf",
    "https://c4i.gmu.edu/~pcosta/syllabi/Syst371_S16_Syllabus.pdf",
    "https://c4i.gmu.edu/~pcosta/syllabi/Syst473_F09_Syllabus.pdf",
    "https://c4i.gmu.edu/~pcosta/syllabi/Syst542_F12_Syllabus.pdf",
    "https://c4i.gmu.edu/~pcosta/syllabi/Syst542_F13_Syllabus.pdf",
    "https://c4i.gmu.edu/~pcosta/syllabi/Syst542_F14_Syllabus.pdf",
    "https://c4i.gmu.edu/~pcosta/syllabi/Syst542_F15_Syllabus.pdf",
    "https://c4i.gmu.edu/~pcosta/syllabi/Syst542_F16_Syllabus.pdf",
    "https://c4i.gmu.edu/~pcosta/syllabi/Syst542_S09_Syllabus.pdf",
    # Live SYST / OR / STAT / IT syllabi on seor.vse.gmu.edu (verified 200 on 2026-12-08).
    "https://seor.vse.gmu.edu/~klaskey/SYST664/Syllabus.html",
    "https://seor.vse.gmu.edu/~klaskey/SYST210/",
    "http://seor.vse.gmu.edu/~cchen9/or335.htm",
    "http://seor.vse.gmu.edu/~cchen9/or645.htm",
    "http://seor.vse.gmu.edu/~cchen9/it735.htm",
    # Live PUAD / SYST / OR / PHYS syllabi on mason.gmu.edu and physics.gmu.edu (verified 200 on 2026-12-08).
    "https://mason.gmu.edu/~jconant/courses/2004fall/PUAD502SyllabusFall04.pdf",
    "https://mason.gmu.edu/~jconant/courses/2004fall/PUAD700Syl.Fall04.pdf",
    "https://mason.gmu.edu/~jconant/courses/2005fall/PUAD502Fall05.pdf",
    "https://mason.gmu.edu/~jconant/courses/2005fall/PUAD700Fall05.pdf",
    "https://mason.gmu.edu/~jconant/courses/2006fall/PUAD502SylFall2006.pdf",
    "https://mason.gmu.edu/~jconant/courses/2006fall/PUAD700SylFall2006.pdf",
    "https://mason.gmu.edu/~jconant/courses/2006summer/PUAD700Syl.Summer06.pdf",
    "https://mason.gmu.edu/~jconant/courses/2007summer/PUAD700SylSummer2007.pdf",
    "https://mason.gmu.edu/~jshortle/syst320.html",
    "https://mason.gmu.edu/~rpolyak/Courses/OR441.pdf",
    "https://mason.gmu.edu/~rpolyak/Courses/OR541.pdf",
    "https://mason.gmu.edu/~rpolyak/Courses/OR641.pdf",
    "https://mason.gmu.edu/~rpolyak/Courses/OR649.pdf",
    "https://mason.gmu.edu/~rpolyak/Courses/OR741.html",
    "https://mason.gmu.edu/~rpolyak/Courses/OR784.pdf",
    "http://physics.gmu.edu/~dmaria/phys260spring2011/syllabusphys260.html",
]
# Course websites of GMU instructors outside gmu.edu, with the courses and term each is for (checked by hand 2026-12-23).
# They often name only their prerequisites, or say the term in a menu, so neither can be read from the text.
# "" is a file that names no term.
COURSE_SITES = {
    "https://gmu-gd.github.io/history20-spring/syllabus/": ("AVT318", "Spring 2020"),
    "https://gmu-gd.github.io/junior24-spring/": ("AVT303", "Spring 2024"),
    "https://gmu-gd.github.io/web26-fall/": ("AVT415", "Fall 2026"),
    "https://gmu-gd.github.io/web22-spring/syllabus/": ("AVT415 AVT619", "Spring 2022"),
    "https://gmu-gd.github.io/package26-spring/syllabus/": ("AVT417", "Spring 2026"),
    "https://gmu-gd.github.io/poster21-fall/syllabus/": ("AVT419", "Fall 2021"),
    "https://gmu-gd.github.io/letterpress26-spring/": ("AVT347", "Spring 2026"),
    "https://gmu-gd.github.io/web26-fall-intro/": ("AVT217", "Fall 2026"),
    "https://gmu-gd.github.io/motion26-fall/": ("AVT411", "Fall 2026"),
    "https://gmu-gd.github.io/type24-summer/syllabus/": ("AVT215", "Summer 2024"),
    "https://gmu-gd.github.io/map25-fall/files/AVT311-Syllabus-Fall2025.pdf": ("AVT311", "Fall 2025"),
    "https://gmu-gd.github.io/publication26-spring/files/AVT313-Syllabus-Spring2026.pdf": ("AVT313", "Spring 2026"),
    "https://musi215.meganlavengood.com/syllabus/": ("MUSI215", "Spring 2024"),
    "https://musi216.meganlavengood.com/syllabus/": ("MUSI216", "Fall 2024"),
    "https://instruments.meganlavengood.com/syllabus/": ("MUSI810", "Fall 2025"),
    "https://textvulture.github.io/syllabi/GLOA610.html": ("GLOA610", "Spring 2025"),
    "https://textvulture.github.io/syllabi/GLOA720.html": ("GLOA720", "Spring 2025"),
    "https://jasonheppler.org/courses/dph.2025/": ("HIST694", "Spring 2025"),
    "https://lincolnmullen.com/courses/christianity.2026/": ("RELI384", "Fall 2026"),
    "https://lincolnmullen.com/courses/scriptures.2026/": ("RELI334", "Spring 2026"),
    "https://lincolnmullen.com/courses/data.2025/": ("HIST697", "Spring 2025"),
    "https://robertmatz.com/english-324/": ("ENGH324", "Spring 2026"),
    "https://robertmatz.com/mason/3441-2/": ("ENGH321", "Spring 2025"),
    "https://robertmatz.com/mason/english-421-renaissance-maker-spaces/": ("ENGH421", "Spring 2017"),
    "https://alexandermonea.github.io/documents/Monea_ENGH470.pdf": ("ENGH470", ""),
    "https://alexandermonea.github.io/documents/Monea_CULT860.pdf": ("CULT860", ""),
    "https://scholarlydigitalstorytelling.org/wp-content/uploads/Schrum-Syllabus-Scholarly-Digital-Storytelling-F19.pdf": ("HE792", "Fall 2019"),
    "https://jeffreykgrim.com/wp-content/uploads/2024/08/gmu-students-in-he.docx": ("HE706", "Spring 2024"),
    "https://jeffreykgrim.com/wp-content/uploads/2024/08/gmu-policy.docx": ("HE711", "Fall 2023"),
    "https://textvulture.github.io/syllabi/GLOA605_Syllabus.pdf": ("GLOA605", "Fall 2016"),
    "https://textvulture.github.io/syllabi/GLOA615_Syllabus.pdf": ("GLOA615", "Spring 2022"),
    "https://vadimsokolov.github.io/courses/600.html": ("AII600", "Fall 2026"),
    "https://vadimsokolov.github.io/courses/610.html": ("OR610", "Spring 2022"),
    "https://vadimsokolov.github.io/courses/664.html": ("SYST664 OR664", "Spring 2025"),
}
# Sites other sources already read; their files would only be read twice. And the old course portal, whose robots.txt
# said "Disallow: /" (checked in the archive's copies of 2021 and 2023); saved syllabi from it stay.
SKIP_HOSTS = {
    "mymasonportal.gmu.edu",
    "cs.gmu.edu", "cehd.gmu.edu", "education.gmu.edu", "science.gmu.edu", "math.gmu.edu", "binf.gmu.edu",
    "ece.gmu.edu", "ite.gmu.edu", "ist.gmu.edu", "www3.gmu.edu", "catalog.gmu.edu",
    "coscc.science.gmu.edu", "masonkorea.gmu.edu", "registrar.gmu.edu", "stearnscenter.gmu.edu",
}
SYLLABUS_URL = "urlkey:.*syllab.*"
# "syl" anywhere ("211syl-07.html"), or a last path segment that starts with a course code ("cs367.html",
# "math_113-fall.pdf"). The urlkey is lowercase; Wayback filters must match the whole key.
FILE_NAME_URL = r"urlkey:.*(syl.*|/[a-z]{2,4}[-_]?\d{3}(?![0-9])[^/]*\.(pdf|html?|docx?))"
DOCUMENT = re.compile(r"\.(pdf|html?|docx?|php|aspx?)$|/$|^[^.]*$", re.I)  # last path segment
REWALK_DAYS = 90
INDEX_PAGES_PER_RUN = 150
# The archive slows to ~30 s a page when busy, so index reading also stops after this long and the
# run moves on to reading the files found; the walk continues next run.
INDEX_MINUTES = 20
CLASSIFY_PER_RUN = 300
CLASSIFY_MINUTES = 60  # reading files stops here, whatever the count
# One more when files refused so far could pass, or were refused by mistake: they are then read once more, a few
# each run. Files refused before 2 include those that only failed to download.
RULES = 2
REREAD_PER_RUN = 100
CC_COLLINFO = "https://index.commoncrawl.org/collinfo.json"
CC_DATA = "https://data.commoncrawl.org"
CC_CRAWLS = 12  # newest crawls to read (about two years; each is ~11 gmu.edu blocks, read once)
CC_BLOCKS_PER_RUN = 200
CC_MINUTES = 8  # own deadline, independent of INDEX_MINUTES
CC_CLUSTER_WINDOW = 64 * 1024
CC_MAX_200_BYTES = 1024 * 1024  # accept 200 only for small answers (collinfo, small test files)
CC_TIMEOUT = (15, 30)
CC_BODY_DEADLINE = 120
CC_TRIES = 4
CC_PAUSE = 10  # seconds; doubled after each 503/504/connection error
CC_DELAY = 0.5  # polite pause between requests
CC_SURT_LO = "edu,gmu)"
CC_SURT_HI = "edu,gmu-"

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
    best = None
    for match in URL_TERM.finditer(unquote(urlsplit(url).path)):
        season, year = match.groups()
        # A written-out term before a short one: in "BIOL-103-F01-Spring-2026.pdf", F01 is the section.
        clear = (len(year) == 4, len(season) > 1)
        if 2000 <= year_of(year) <= 2035 and (best is None or clear > best[0]):
            best = clear, Term(SEASON_OF[season.lower()], year_of(year))
    return best and best[1]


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
    for m in FILE_CODE.finditer(name.upper()):
        code = f"{m.group(1).upper()}{m.group(2)}"
        if known(code) and any(c.endswith(m.group(2)) for c in scores):
            return code
        # "ACCT 330 Syllabus.pdf", when ACCT 330 left the catalog: the text's ACCT 203 is its prerequisite.
        if not known(code) and any((subject, number) == m.groups() for _, subject, number in matches):
            return None
    # The file name settles it: "212syl.htm" is CHEM 212 even if CHEM 211 is named more often.
    pool = in_name or scores.keys()
    return max(pool, key=lambda c: (scores[c], -first[c]))


# A course code in a file name: "HI-361_Syllabus", "mktg-303-master", "Fall-2023-GOVT-301".
FILE_CODE = re.compile(r"(?<![a-z])([a-z]{2,4})[-_ ]?(\d{3})(?!\d)", re.I)


def reading_rank(url, missing, subjects=None):
    """0 for a file whose address names a course without a syllabus ("~c/csi-899/syllabus.pdf"), 1 when it
    names no course, 2 when it only names courses that have one. `missing` holds codes like "CSI 899"."""
    subjects = subjects if subjects is not None else {code.split()[0] for code in missing}
    named = {(m.group(1).upper(), m.group(2)) for m in FILE_CODE.finditer(unquote(urlsplit(url).path))}
    named = {f"{subject} {number}" for subject, number in named if subject in subjects}
    return 1 if not named else 0 if named & missing else 2


def looks_like_syllabus(text):
    """Two syllabus markers (grading, office hours, ...), where calling itself a syllabus near the top
    counts as one: "CHEMISTRY 211 Laboratory Syllabus" plus its attendance rules is enough."""
    head = (text or "")[:1500].lower()
    if not (is_syllabus_text(text) or ("syllab" in head and is_syllabus_text(text + " grading"))):
        return False
    # Pages that list syllabi or programs name grading or policies too, but have no more than one part of a syllabus.
    return is_full_syllabus(without_form(text), 1 if "syllabus" in head else 2)


def instructor_in_text(text):
    return [instructor_in((text or "")[:TEXT_HEAD]) or "Staff"]


def section_in_text(text):
    return section_in(text) or "All"


def wanted(original, allowlist=None):
    """A gmu.edu page or document not covered by another source (no images, archives, slides)."""
    if is_listing_page(original):
        return False
    parts = urlsplit(original)
    host = (parts.hostname or "").lower().removeprefix("www.")
    allowed_offsite = host in OFFSITE_FACULTY_HOSTS or (allowlist is not None and host in allowlist)
    if not (host == "gmu.edu" or host.endswith(".gmu.edu") or allowed_offsite) or host in SKIP_HOSTS:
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


def _saved_pages(cache, prefix):
    """key -> saved page, for the many keys that start with `prefix`: one query instead of one for each."""
    if cache is None:
        return lambda key: None
    if not hasattr(cache, "listing_pages"):
        return cache.listing_page
    return {doc["_id"]: doc for doc in cache.listing_pages(prefix)}.get


def walk(fetcher, url, match, budget, cache=None, memory=None, now=None, sleep=time.sleep,
         pattern=SYLLABUS_URL, name="", from_year=None, to_year=None):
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

    year_params = ([("from", str(from_year))] if from_year else []) + ([("to", str(to_year))] if to_year else [])
    key = f"discover:index:{match}:{url}" + (f":{name}" if name else "")
    state = load(key) or {}
    total, page = state.get("pages"), state.get("next", 0)
    finished = bool(total) and page >= total
    if not (finished and _age_ok(state.get("doneAt"), REWALK_DAYS, now)) and _has_budget(budget):
        if finished:
            total, page = None, 0  # walk it again; pages read last time stay until replaced
        if not total:
            answer = cdx_query(fetcher, [("url", url), ("matchType", match), ("showNumPages", "true"), *year_params],
                               f"{url} (size)", sleep=sleep)
            total = answer if isinstance(answer, int) and not isinstance(answer, bool) else None
        start = page
        while total and page < total and _has_budget(budget):
            params = [("url", url), ("matchType", match), ("output", "json"), ("fl", "timestamp,original"),
                      ("filter", "statuscode:200"), ("filter", pattern), ("page", str(page)), *year_params]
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
    pages = _saved_pages(cache, f"{key}:") if cache is not None else load
    for i in range(total or state.get("pages") or 0):
        found.extend(tuple(r) for r in (pages(f"{key}:{i}") or {}).get("rows", []))
    return found


def _cc_header(headers, name):
    target = name.lower()
    for k, v in (headers or {}).items():
        if k.lower() == target:
            return v
    return None


def _cc_content_range_total(headers):
    value = _cc_header(headers, "Content-Range")
    if value and "/" in value:
        tail = value.rsplit("/", 1)[1].strip()
        if tail.isdigit():
            return int(tail)
    return None


def _cc_read_body(res, max_bytes=None):
    """Reads response body into bytes; returns None if max_bytes is exceeded."""
    if max_bytes is not None:
        cl = _cc_header(getattr(res, "headers", None), "Content-Length")
        if cl is not None and cl.strip().isdigit() and int(cl.strip()) > max_bytes:
            return None
    if hasattr(res, "iter_content"):
        start, chunks, total = time.monotonic(), [], 0
        for chunk in res.iter_content(64 * 1024):
            total += len(chunk)
            if max_bytes is not None and total > max_bytes:
                return None
            if time.monotonic() - start > CC_BODY_DEADLINE:
                raise requests.RequestException("Common Crawl response timed out")
            chunks.append(chunk)
        return b"".join(chunks)
    data = res.content
    if max_bytes is not None and len(data) > max_bytes:
        return None
    return data


def _cc_fetch(session, url, label, parse, byte_range=None, tries=CC_TRIES, sleep=time.sleep, deadline=None):
    """Fetches a Common Crawl URL (with optional Range header) via session, retrying 503/504/errors."""
    headers = {"Range": f"bytes={byte_range[0]}-{byte_range[1]}"} if byte_range is not None else None
    pause = CC_PAUSE
    for attempt in range(tries):
        if deadline is not None and time.monotonic() >= deadline:
            return None
        res, status, retryable = None, None, False
        try:
            res = session.get(url, headers=headers, timeout=CC_TIMEOUT, stream=True)
            status = getattr(res, "status_code", None)
            if status == 206 and byte_range is not None:
                data = _cc_read_body(res)
                return parse(data, res)
            if status == 200:
                data = _cc_read_body(res, max_bytes=CC_MAX_200_BYTES)
                if data is None:
                    log.warning("discover: Common Crawl %s returned oversized 200; skipping", label)
                    return None
                return parse(data, res)
            retryable = status in (429, 500, 502, 503, 504)
        except (requests.RequestException, ValueError, OSError, EOFError, zlib.error):
            retryable = True
        finally:
            if res is not None and hasattr(res, "close"):
                res.close()
        if not retryable or attempt + 1 >= tries:
            break
        if deadline is not None and time.monotonic() + pause >= deadline:
            break
        log.info("discover: Common Crawl did not answer for %s (status %s); waiting %ds", label, status, pause)
        sleep(pause)
        pause *= 2
    return None


def _parse_collinfo(data, _res=None):
    parsed = json.loads(data)
    if not isinstance(parsed, list):
        raise ValueError("expected crawl list")
    return parsed


def _parse_cluster_chunk(data, res):
    if getattr(res, "status_code", 200) == 200:
        return data, len(data), True
    total = _cc_content_range_total(getattr(res, "headers", None))
    if total is None:
        raise ValueError("missing Content-Range total")
    return data, total, False


def _cc_parse_cluster_line(line):
    parts = line.split("\t")
    if len(parts) < 4:
        return None
    surt = parts[0].split(" ", 1)[0]
    try:
        return surt, parts[1], int(parts[2]), int(parts[3])
    except ValueError:
        return None


def _cc_cluster_lines(data, offset, total, skip_first=True):
    """Returns [(start_byte, end_byte, (surt, cdx_file, block_off, block_len))] for complete lines."""
    chunk_end = offset + len(data)
    if skip_first and offset > 0:
        nl = data.find(b"\n")
        if nl == -1:
            return []
        pos = nl + 1
    else:
        pos = 0
    lines = []
    while pos < len(data):
        nl = data.find(b"\n", pos)
        if nl == -1:
            if chunk_end < total:
                break
            raw, end_pos = data[pos:], len(data)
        else:
            raw, end_pos = data[pos:nl], nl + 1
        text = raw.decode("utf-8", errors="replace").rstrip("\r")
        if text:
            parsed = _cc_parse_cluster_line(text)
            if parsed is not None:
                lines.append((offset + pos, offset + end_pos, parsed))
        pos = end_pos
    return lines


def _cc_collect_blocks(session, crawl_id, total, window, pos, prev_entry, initial_lines=(),
                       sleep=time.sleep, deadline=None):
    """Collects [[cdx_file, offset, length], ...] from line start `pos` past CC_SURT_HI."""
    idx_url = f"{CC_DATA}/cc-index/collections/{crawl_id}/indexes/cluster.idx"
    selected, seen_lo, prev = [], False, prev_entry

    def feed(lines):
        nonlocal prev, seen_lo
        for _, _, entry in lines:
            key = entry[0]
            if not seen_lo:
                if key < CC_SURT_LO:
                    prev = entry
                    continue
                seen_lo = True
                if prev is not None:
                    selected.append([prev[1], prev[2], prev[3]])
            if key > CC_SURT_HI:
                return True
            selected.append([entry[1], entry[2], entry[3]])
        return False

    if initial_lines and feed(initial_lines):
        return selected

    while pos < total:
        if deadline is not None and time.monotonic() >= deadline:
            return None
        sleep(CC_DELAY)
        end = min(total - 1, pos + window - 1)
        got = _cc_fetch(session, idx_url, f"{crawl_id} cluster.idx", _parse_cluster_chunk,
                        byte_range=(pos, end), sleep=sleep, deadline=deadline)
        if got is None:
            return None
        data, _, _ = got
        if not data:
            break
        lines = _cc_cluster_lines(data, pos, total, skip_first=False)
        if not lines:
            if pos + len(data) >= total:
                break
            return None
        if feed(lines):
            return selected
        if pos + len(data) >= total:
            break
        pos = lines[-1][1]

    if not seen_lo and prev is not None:
        selected.append([prev[1], prev[2], prev[3]])
    return selected


def _cc_find_blocks(session, crawl_id, window=None, sleep=time.sleep, deadline=None):
    """Binary-searches cluster.idx for blocks covering SURT prefixes edu,gmu) and edu,gmu,."""
    window = CC_CLUSTER_WINDOW if window is None else window
    idx_url = f"{CC_DATA}/cc-index/collections/{crawl_id}/indexes/cluster.idx"
    got = _cc_fetch(session, idx_url, f"{crawl_id} cluster.idx", _parse_cluster_chunk,
                    byte_range=(0, window - 1), sleep=sleep, deadline=deadline)
    if got is None:
        return None
    data, total, is_full = got
    if total == 0:
        return []
    first_lines = _cc_cluster_lines(data, 0, total, skip_first=False)
    if is_full or len(data) >= total:
        return _cc_collect_blocks(session, crawl_id, total, window, total, None,
                                  initial_lines=first_lines, sleep=sleep, deadline=deadline)
    if not first_lines:
        return None
    if first_lines[-1][2][0] >= CC_SURT_LO:
        return _cc_collect_blocks(session, crawl_id, total, window, first_lines[-1][1], None,
                                  initial_lines=first_lines, sleep=sleep, deadline=deadline)

    lo, hi, prev_entry = first_lines[-1][1], total, first_lines[-1][2]
    while hi - lo > window:
        if deadline is not None and time.monotonic() >= deadline:
            return None
        sleep(CC_DELAY)
        mid = (lo + hi) // 2
        end = min(total - 1, mid + window - 1)
        got = _cc_fetch(session, idx_url, f"{crawl_id} cluster.idx", _parse_cluster_chunk,
                        byte_range=(mid, end), sleep=sleep, deadline=deadline)
        if got is None:
            return None
        data, _, _ = got
        chunk_lines = _cc_cluster_lines(data, mid, total, skip_first=True)
        if not chunk_lines:
            hi = mid
            continue
        first_start, _, first_entry = chunk_lines[0]
        if first_entry[0] >= CC_SURT_LO:
            hi = first_start if first_start < hi else mid
            continue
        for i, (_, _, entry) in enumerate(chunk_lines):
            if entry[0] >= CC_SURT_LO:
                next_pos = total if mid + len(data) >= total else chunk_lines[-1][1]
                return _cc_collect_blocks(session, crawl_id, total, window, next_pos, chunk_lines[i - 1][2],
                                          initial_lines=chunk_lines[i:], sleep=sleep, deadline=deadline)
        lo = chunk_lines[-1][1]
        prev_entry = chunk_lines[-1][2]

    return _cc_collect_blocks(session, crawl_id, total, window, lo, prev_entry, sleep=sleep, deadline=deadline)


def _parse_cdx_block(data, _res=None):
    """Decompresses one gzip CDX block and keeps status-200 gmu.edu URLs containing 'syllab'."""
    text = gzip.decompress(data).decode("utf-8", errors="replace")
    urls = []
    for line in text.splitlines():
        parts = line.split(" ", 2)
        if len(parts) < 3:
            continue
        try:
            obj = json.loads(parts[2])
        except ValueError:
            continue
        if not isinstance(obj, dict) or str(obj.get("status")) != "200":
            continue
        url = obj.get("url")
        if not isinstance(url, str) or "syllab" not in url.lower():
            continue
        host = (urlsplit(url).hostname or "").lower()
        if host == "gmu.edu" or host.endswith(".gmu.edu"):
            urls.append(url)
    return urls


def commoncrawl_urls(fetcher, cache=None, crawls=CC_CRAWLS, blocks_per_run=CC_BLOCKS_PER_RUN,
                     deadline=None, sleep=time.sleep, now=None):
    """Original URLs on *.gmu.edu containing 'syllab' (status 200) from the newest Common Crawl
    raw index files (data.commoncrawl.org). Finished crawls are kept in listing_pages and not read
    again; partly read crawls resume at their next block."""
    if crawls <= 0 or blocks_per_run <= 0:
        return []
    now = now or datetime.now(timezone.utc)
    if deadline is None:
        deadline = time.monotonic() + CC_MINUTES * 60
    budget = [blocks_per_run, deadline]
    if not _has_budget(budget):
        return []

    collinfo = _cc_fetch(fetcher.session, CC_COLLINFO, "collinfo", _parse_collinfo,
                         sleep=sleep, deadline=deadline)
    if collinfo is None:
        log.warning("discover: Common Crawl index list did not answer; skipping this run")
        return []

    memory = {}
    load = cache.listing_page if cache is not None else memory.get

    def save(key, doc):
        if cache is not None:
            cache.save_listing_page(key, doc)
        else:
            memory[key] = {"_id": key, **doc}

    found, seen_all, did_request = [], set(), True
    for entry in collinfo[:crawls]:
        if not isinstance(entry, dict):
            continue
        crawl_id = entry.get("id")
        if not crawl_id:
            cdx_api = entry.get("cdx-api")
            crawl_id = cdx_api.rstrip("/").rsplit("/", 1)[-1].removesuffix("-index") if cdx_api else None
        if not crawl_id:
            continue
        key = f"discover:commoncrawl:{crawl_id}"
        state = load(key) or {}
        blocks = state.get("blocks")
        next_idx = state.get("next", 0)
        crawl_urls = list(state.get("urls", []))
        finished = blocks is not None and next_idx >= len(blocks)
        if not finished and _has_budget(budget):
            blocks_new = False
            if blocks is None:
                if did_request:
                    sleep(CC_DELAY)
                did_request = True
                blocks = _cc_find_blocks(fetcher.session, crawl_id, sleep=sleep, deadline=deadline)
                if blocks is None:
                    log.warning("discover: Common Crawl %s cluster.idx did not answer; skipping this run", crawl_id)
                    continue
                blocks_new = True
            start = next_idx
            seen = set(crawl_urls)
            while next_idx < len(blocks) and _has_budget(budget):
                cdx_file, offset, length = blocks[next_idx]
                if did_request:
                    sleep(CC_DELAY)
                did_request = True
                block_url = f"{CC_DATA}/cc-index/collections/{crawl_id}/indexes/{cdx_file}"
                block_urls = _cc_fetch(fetcher.session, block_url, f"{crawl_id} block {next_idx}",
                                       _parse_cdx_block, byte_range=(offset, offset + length - 1),
                                       sleep=sleep, deadline=deadline)
                if block_urls is None:
                    log.warning("discover: Common Crawl %s block %d did not answer; skipping this run",
                                crawl_id, next_idx)
                    break
                for u in block_urls:
                    if u not in seen:
                        seen.add(u)
                        crawl_urls.append(u)
                next_idx += 1
                budget[0] -= 1
            if next_idx > start or blocks_new or not state:
                save(key, {"blocks": blocks, "next": next_idx, "urls": crawl_urls,
                           "doneAt": now if next_idx >= len(blocks) else None, "fetchedAt": now})
            if next_idx > start:
                log.info("discover: Common Crawl %s blocks %d-%d of %d read (%d URLs)",
                         crawl_id, start, next_idx - 1, len(blocks), len(crawl_urls))
        for u in crawl_urls:
            if u not in seen_all:
                seen_all.add(u)
                found.append(u)
    return found


CHHS_PATHS = [
    "chhs.gmu.edu/nursing/",
    "chhs.gmu.edu/nutrition/",
    "chhs.gmu.edu/gch/",
    "chhs.gmu.edu/socw/",
]
FACULTY_MINUTES = 6
FACULTY_PAGES_PER_RUN = 150
FACULTY_SUBPAGES_LIMIT = 3
FACULTY_REFRESH_DAYS = 30
ARCHIVE_READS_PER_RUN = 40  # gone personal pages read from the Internet Archive instead
ARCHIVE_NEAR = "2026"  # the archive answers with the capture nearest this
# Confirmed GMU department faculty directory pages (checked 2026-12-09).
PEOPLE_PAGES = [
    "https://cs.gmu.edu/people/faculty",
    "https://ece.gmu.edu/people/faculty",
    "https://statistics.gmu.edu/people/faculty",
    "https://economics.gmu.edu/people/all_faculty",
    "https://psychology.gmu.edu/people/all_faculty",
    "https://historyarthistory.gmu.edu/people/all_faculty",
    "https://soan.gmu.edu/people/all_faculty",
    "https://english.gmu.edu/people/all_faculty",
    "https://communication.gmu.edu/people/all_faculty",
    "https://globalaffairs.gmu.edu/people/all_faculty",
    "https://integrative.gmu.edu/people/all_faculty",
    "https://cls.gmu.edu/people/all_faculty",
    "https://mcl.gmu.edu/people/all_faculty",
    "https://philosophy.gmu.edu/people/all_faculty",
    "https://religiousstudies.gmu.edu/people/all_faculty",
    "https://wmst.gmu.edu/people/all_faculty",
    "https://linguistics.gmu.edu/people/all_faculty",
    "https://culturalstudies.gmu.edu/people/all_faculty",
    "https://mechanical.gmu.edu/people/faculty",
    "https://civil.gmu.edu/people/faculty",
]
NON_PERSONAL_HOSTS = {
    "facebook.com", "twitter.com", "x.com", "linkedin.com", "youtube.com", "youtu.be",
    "instagram.com", "threads.net", "gomason.com", "maps.app.goo.gl", "goo.gl",
    "google.com", "scholar.google.com", "orcid.org", "researchgate.net", "github.com",
    "gitlab.com", "zoom.us", "arxiv.org", "acm.org", "ieee.org", "doi.org", "ssrn.com",
    "amazon.com", "wordpress.org", "drupal.org",
}
_PROFILE_CATEGORY_SLUGS = {
    "faculty", "all_faculty", "full_time_faculty", "tenure_line_faculty", "part_time_faculty",
    "affiliate_faculty", "emeritus_faculty", "affiliate-faculty", "adjunct-faculty",
    "emeriti-faculty", "emeritus-and-retired-faculty", "research-faculty", "dfor-faculty",
    "other-faculty", "awards-and-honors", "staff", "phd-students", "graduate_assistants", "contact",
}
_TEACHING_LINK_RE = re.compile(r"teach|course|syllab", re.I)
# On a site outside gmu.edu, which is mostly about other things: "/english-324/", "Syllabus" -> "/files/f19.pdf".
_COURSE_LINK_RE = re.compile(r"syll|teach|cours|class|(?<!\d)[1-9]\d\d(?!\d)", re.I)
OFFSITE_LINKS = 40  # from one personal site
_NAMES_GMU = re.compile(r"\bMason\b|gmu\.edu|\bGMU\b")
_PERSONAL_TEXT_RE = re.compile(r"\b(personal|professional|faculty|home)\s*(web\s*site|page)|web\s*page|homepage\b", re.I)
_ASSET_EXT_RE = re.compile(r"\.(jpg|jpeg|png|gif|svg|css|js|ico)$", re.I)
_BINARY_SUBPAGE_RE = re.compile(r"\.(pdf|docx?|xlsx?|pptx?|zip|tar|gz)$", re.I)


def _host_of(url):
    return (urlsplit(url).hostname or "").lower().removeprefix("www.")


def _strip_fragment(url):
    return url.split("#", 1)[0]


def _is_gmu_host(host):
    return host == "gmu.edu" or host.endswith(".gmu.edu")


def _is_non_personal_host(host):
    return not host or host in NON_PERSONAL_HOSTS or any(host.endswith(f".{h}") for h in NON_PERSONAL_HOSTS)


def _is_profile_url(url, dir_url):
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https"):
        return False
    if _host_of(url) != _host_of(dir_url):
        return False
    segs = [s for s in parts.path.split("/") if s]
    if len(segs) != 2 or segs[0].lower() not in ("profiles", "people"):
        return False
    return segs[1].lower() not in _PROFILE_CATEGORY_SLUGS


def _is_personal_url(url, text="", from_profile=False):
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https"):
        return False
    host = _host_of(url)
    if _is_non_personal_host(host):
        return False
    if _is_gmu_host(host):
        if host in ("gmu.edu", "peoplefinder.gmu.edu", "catalog.gmu.edu", "registrar.gmu.edu"):
            return False
        if "/~" in parts.path:
            return True
        if host.startswith("people") and parts.path.strip("/"):
            return True
        if _PERSONAL_TEXT_RE.search(text or "") and not any(p in parts.path.lower() for p in ("/people/", "/profiles/")):
            return True
        return False
    if host.endswith(".github.io"):
        return True
    if _ASSET_EXT_RE.search(parts.path):
        return False
    return bool(from_profile or not parts.path.endswith((".xml", ".json")))


def _is_home_page(url):
    """True for the address of a site ("jdoe.org", "uni.edu/~jdoe/home.html"): most links of a profile lead to an
    article, a book or a CV instead."""
    parts = urlsplit(url)
    segs = [seg for seg in parts.path.split("/") if seg]
    if not re.fullmatch(r"[\w.-]+", parts.hostname or "") or parts.query or re.search(r"\.(pdf|docx?)$", parts.path, re.I):
        return False
    if segs and segs[0].startswith("~"):
        return len(segs) <= 2
    if parts.hostname == "sites.google.com":
        return len(segs) <= 3
    return not segs or (len(segs) == 1 and len(segs[0]) <= 25)


def _netid_guess(name):
    if "," not in (name or ""):
        return None
    last_raw, first_raw = name.split(",", 1)
    first = re.sub(r"[^a-z]", "", (first_raw.strip().split() or [""])[0].lower())
    last = re.sub(r"[^a-z]", "", last_raw.strip().lower())
    if not first or not last:
        return None
    return f"https://mason.gmu.edu/~{first[0]}{last[:7]}/"


def _html_of(res, url):
    if res is None:
        return None
    data = getattr(res, "content", b"") or b""
    if not data or data.startswith(b"%PDF-") or docx.is_docx(data):
        return None
    hdr = (getattr(res, "headers", None) or {}).get("Content-Type", "")
    if hdr and "html" not in hdr.lower() and "text" not in hdr.lower():
        return None
    return data.decode("utf-8", errors="replace")


def _extract_links(html, base_url):
    soup = BeautifulSoup(html, "html.parser")
    return [(_strip_fragment(urljoin(base_url, a["href"])), a.get_text(" ", strip=True))
            for a in soup.find_all("a", href=True)]


def _faculty_cache_get(cache, memory, key):
    if cache is None:
        return memory.get(key)
    if hasattr(cache, "faculty_page"):
        return cache.faculty_page(key)
    return cache.listing_page(key)


def _faculty_cache_save(cache, memory, key, doc):
    if cache is None:
        memory[key] = {"_id": key, **doc}
    elif hasattr(cache, "save_faculty_page"):
        cache.save_faculty_page(key, doc)
    else:
        cache.save_listing_page(key, doc)


def _discover_from_people_page(fetcher, people_url, cache, memory, now, deadline):
    key = f"faculty:dir:{people_url}"
    cached = _faculty_cache_get(cache, memory, key) or {}
    if _age_ok(cached.get("fetchedAt"), FACULTY_REFRESH_DAYS, now):
        return list(cached.get("pages") or [])
    if time.monotonic() >= deadline:
        return list(cached.get("pages") or [])
    res = fetcher.get(people_url, retries=1)
    html = _html_of(res, people_url)
    if not html:
        return list(cached.get("pages") or [])
    base = getattr(res, "url", None) or people_url
    pages, seen_pages = [], set()
    profiles, seen_profiles = [], set()
    for href, text in _extract_links(html, base):
        if _is_profile_url(href, base):
            if href not in seen_profiles:
                seen_profiles.add(href)
                profiles.append(href)
        elif _is_personal_url(href, text, from_profile=False) and href not in seen_pages:
            seen_pages.add(href)
            pages.append(href)
    completed = True
    for prof_url in profiles:
        if time.monotonic() >= deadline:
            completed = False
            break
        p_res = fetcher.get(prof_url, retries=1)
        p_html = _html_of(p_res, prof_url)
        if not p_html:
            continue
        p_base = getattr(p_res, "url", None) or prof_url
        for href, text in _extract_links(p_html, p_base):
            if _is_personal_url(href, text, from_profile=True) and href not in seen_pages:
                seen_pages.add(href)
                pages.append(href)
    if completed:
        _faculty_cache_save(cache, memory, key, {"pages": pages, "fetchedAt": now})
    return pages


def _accept_faculty_link(link_url, page_host, allow_offsite=False):
    if urlsplit(link_url).scheme not in ("http", "https"):
        return False
    if wanted(link_url):
        return True
    if allow_offsite and _host_of(link_url) == page_host and not is_listing_page(link_url):
        last = unquote(urlsplit(link_url).path).rsplit("/", 1)[-1]
        return not last or bool(DOCUMENT.search(last))
    return False


def _scrape_personal_page(fetcher, page_url, allow_offsite, subpages_limit, deadline, archive=None):
    """Syllabus-looking links on a personal page and up to `subpages_limit` teaching subpages.
    When the page is gone and `archive` (a one-item list of archive reads left) allows, its newest
    archived copy is read instead and `archive` gets the page's URL appended."""
    res = fetcher.get(page_url, retries=1)
    html = _html_of(res, page_url)
    base = getattr(res, "url", None) or page_url
    from_archive = False
    if not html and archive is not None and archive[0] > 0:
        archive[0] -= 1
        from_archive = True
        html = _html_of(fetcher.get(wayback_url(ARCHIVE_NEAR, page_url), retries=1), page_url)
        base = page_url
        if html:
            archive.append(page_url)
    if not html:
        return []
    page_host = _host_of(base)
    found, seen = [], set()
    subpages, seen_sub = [], {_strip_fragment(base)}

    def collect(links):
        offsite = not _is_gmu_host(page_host)
        for href, text in links:
            if offsite and (len(found) >= OFFSITE_LINKS or not _COURSE_LINK_RE.search(f"{urlsplit(href).path} {text}")):
                continue
            if href not in seen and _accept_faculty_link(href, page_host, allow_offsite=allow_offsite):
                seen.add(href)
                found.append(href)

    top_links = _extract_links(html, base)
    collect(top_links)
    for href, text in top_links:
        if len(subpages) >= subpages_limit:
            break
        if href in seen_sub or urlsplit(href).scheme not in ("http", "https"):
            continue
        if _host_of(href) != page_host:
            continue
        if _BINARY_SUBPAGE_RE.search(urlsplit(href).path):
            continue
        if _TEACHING_LINK_RE.search(f"{text} {href}"):
            seen_sub.add(href)
            subpages.append(href)

    for sub_url in subpages:
        if time.monotonic() >= deadline:
            break
        s_res = fetcher.get(wayback_url(ARCHIVE_NEAR, sub_url) if from_archive else sub_url, retries=1)
        s_html = _html_of(s_res, sub_url)
        if s_html:
            collect(_extract_links(s_html, sub_url if from_archive else getattr(s_res, "url", None) or sub_url))
    return found


def faculty_candidates(fetcher, cache=None, people_pages=None, pages_per_run=FACULTY_PAGES_PER_RUN,
                       subpages_limit=FACULTY_SUBPAGES_LIMIT, deadline=None, now=None, allowlist=None,
                       missing=None, archived=None):
    """Candidate syllabus URLs from GMU faculty directory pages and stored instructor names.
    Rotates up to `pages_per_run` personal pages per run under `deadline` (FACULTY_MINUTES),
    remembering when each was checked in `faculty_pages`. Populates `allowlist` with off-site
    personal hosts discovered from GMU people pages."""
    now = now or datetime.now(timezone.utc)
    if deadline is None:
        deadline = time.monotonic() + FACULTY_MINUTES * 60
    people_pages = PEOPLE_PAGES if people_pages is None else people_pages
    allowlist = set() if allowlist is None else allowlist
    if pages_per_run <= 0 or time.monotonic() >= deadline:
        return []
    memory = {}

    entries = {}
    for people_url in people_pages:
        if time.monotonic() >= deadline:
            break
        for page_url in _discover_from_people_page(fetcher, people_url, cache, memory, now, deadline):
            if not _is_gmu_host(_host_of(page_url)) and not _is_home_page(page_url):
                continue
            entries[_strip_fragment(page_url)] = True

    if cache is not None and hasattr(cache, "instructor_names"):
        for name in cache.instructor_names(now=now, refresh_days=FACULTY_REFRESH_DAYS):
            guess = _netid_guess(name)
            if guess:
                entries.setdefault(guess, False)

    # Pages most likely to hold a missing course's syllabus are read first: the personal pages of
    # who teaches it (schedule of classes), and pages search found that link to syllabi.
    priority = set()
    for code in sorted(missing or ()):
        for _name, netid in schedule.instructors(cache, code):
            if netid:
                url = f"https://mason.gmu.edu/~{netid}/"
                entries.setdefault(url, False)
                priority.add(url)
    if cache is not None and hasattr(cache, "search_leads"):
        for url in cache.search_leads():
            entries.setdefault(url, True)
            priority.add(url)

    for page_url, from_people in entries.items():
        if from_people:
            host = _host_of(page_url)
            if host and not _is_gmu_host(host):
                allowlist.add(host)

    epoch = datetime.min.replace(tzinfo=timezone.utc)
    states = {}
    for page_url in entries:
        states[page_url] = _faculty_cache_get(cache, memory, f"faculty:page:{page_url}") or {}

    def sort_key(item):
        page_url, from_people = item
        when = states[page_url].get("checkedAt")
        if when is not None and when.tzinfo is None:
            when = when.replace(tzinfo=timezone.utc)
        return (when is not None, when or epoch, page_url not in priority, not from_people, page_url)

    ordered = sorted(entries.items(), key=sort_key)
    archive = [ARCHIVE_READS_PER_RUN]
    read = 0
    for page_url, from_people in ordered[:pages_per_run]:
        if time.monotonic() >= deadline:
            break
        read += 1
        links = _scrape_personal_page(fetcher, page_url, from_people, subpages_limit, deadline,
                                      archive=archive if from_people else None)
        doc = {"checkedAt": now, "links": links, "fromPeoplePage": from_people,
               "archived": archive[-1] == page_url if len(archive) > 1 else False}
        _faculty_cache_save(cache, memory, f"faculty:page:{page_url}", doc)
        states[page_url] = doc

    urls, seen_urls = [], set()
    for page_url in entries:
        for link in states[page_url].get("links") or []:
            if link not in seen_urls:
                seen_urls.add(link)
                urls.append(link)
                if archived is not None and states[page_url].get("archived"):
                    archived.add(link)
    listed = sum(1 for from_people in entries.values() if from_people)
    log.info("discover: faculty pages: %d from people pages, %d guessed from instructor names, "
             "%d teaching missing courses or found by search, %d read this run (%d from the archive); "
             "%d syllabus links, %d off-site hosts",
             listed, len(entries) - listed, len(priority), read, len(archive) - 1, len(urls), len(allowlist))
    return urls


def candidates(fetcher, cache=None, hosts=HOSTS, pages_per_run=INDEX_PAGES_PER_RUN, sleep=time.sleep, now=None,
               faculty_hosts=None, seeds=None, cc_crawls=None, cc_blocks_per_run=CC_BLOCKS_PER_RUN,
               chhs_paths=None, people_pages=None, faculty_pages_per_run=FACULTY_PAGES_PER_RUN):
    """{canonical url: newest capture timestamp} for every syllabus-looking file found so far.
    Common Crawl runs first under its own deadline, then known hosts, faculty hosts by file name and
    the whole gmu.edu index, then faculty personal pages under FACULTY_MINUTES.
    Common Crawl URLs, faculty-page links and seeds have no capture (None): they are read live only."""
    faculty_hosts = FACULTY_HOSTS if faculty_hosts is None else faculty_hosts
    seeds = SEEDS if seeds is None else seeds
    cc_crawls = CC_CRAWLS if cc_crawls is None else cc_crawls
    chhs_paths = CHHS_PATHS if chhs_paths is None else chhs_paths
    found, offline, memory = {}, 0, {}
    for url in commoncrawl_urls(fetcher, cache=cache, crawls=cc_crawls, blocks_per_run=cc_blocks_per_run,
                                sleep=sleep, now=now):
        if wanted(url):
            found.setdefault(canonical(url), None)
    budget = [pages_per_run, time.monotonic() + INDEX_MINUTES * 60]
    targets = [(f"{host}/", "prefix", SYLLABUS_URL, "", None, None) for host in hosts]
    targets += [(f"{host}/", "prefix", FILE_NAME_URL, "names", None, None) for host in faculty_hosts]
    targets += [(path, "prefix", FILE_NAME_URL, "2008-2015", 2008, 2015) for path in chhs_paths]
    # Thousands of index pages: last, or it uses up every run's budget for months.
    targets += [("gmu.edu", "domain", SYLLABUS_URL, "", None, None)]
    for url, match, pattern, name, from_year, to_year in targets:
        rows = walk(fetcher, url, match, budget, cache=cache, memory=memory, now=now, sleep=sleep,
                    pattern=pattern, name=name, from_year=from_year, to_year=to_year)
        if rows is None:
            offline += 1
            continue
        for timestamp, original in rows:
            if wanted(original):
                canon = canonical(original)
                found[canon] = max(found.get(canon) or "", timestamp)
    missing = cache.missing_courses() if cache is not None and hasattr(cache, "missing_courses") else set()
    if missing and hasattr(cache, "faculty_page"):
        schedule.read(fetcher, cache, {code.split()[0] for code in missing}, now=now)
    allowlist, archived = set(), set()
    for url in faculty_candidates(fetcher, cache=cache, people_pages=people_pages,
                                  pages_per_run=faculty_pages_per_run, now=now, allowlist=allowlist,
                                  missing=missing, archived=archived):
        if wanted(url, allowlist=allowlist):
            found.setdefault(canonical(url), ARCHIVE_NEAR if url in archived else None)
    if missing and hasattr(cache, "faculty_page"):
        extra_urls = extra.psych_archive(fetcher, cache, missing, now=now)
        if hasattr(cache, "known_syllabus_urls"):
            extra_urls += extra.sibling_guesses(fetcher, cache, missing, cache.known_syllabus_urls(), now=now)
        for url in extra_urls:
            if wanted(url):
                found.setdefault(canonical(url), None)
    for seed in seeds:
        if wanted(seed):
            found.setdefault(canonical(seed), None)
    found.update(dict.fromkeys(COURSE_SITES))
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
    """(href, Row or None): the address that answered, None when neither the site nor the archive did, and a Row
    if the file is a syllabus of a catalog course. Keeps the download in fetcher.memo so saving it doesn't
    download it again."""
    if is_listing_page(url):
        return url, None
    href, res, data = _download(fetcher, url, timestamp)
    return href, _row_of(fetcher, url, href, res, data, known) if data else None


def _row_of(fetcher, url, href, res, data, known):
    readable = docx.to_html(data) if docx.is_docx(data) else data
    hdr_ct = (getattr(res, "headers", None) or {}).get("Content-Type")
    content_type = detect_content_type(readable or b"", url, header_content_type=hdr_ct) if readable else None
    if not content_type:
        return None
    text = extract_text(readable, content_type)
    if not looks_like_syllabus(text):
        return None
    if url in COURSE_SITES:
        codes, term = COURSE_SITES[url]
        codes, term = [code for code in codes.split() if known(code)], parse_term(term) or UNKNOWN_TERM
        return _syllabus_row(fetcher, codes, term, href, res, text) if codes else None
    if not _is_gmu_host(_host_of(url)) and not _NAMES_GMU.search(text):
        return None  # another university's
    code = _course_of(text, known, url)
    if not code:
        return None
    # A term in the file name ("HI-456-Syllabus_Spring_2026.pdf") is what the file is for; the text
    # can name other dates first (last revised, a prior term).
    term = url_term(url) or parse_term(text[:TEXT_HEAD]) or UNKNOWN_TERM
    return _syllabus_row(fetcher, [code], term, href, res, text)


def _course_of(text, known, url):
    code = course_in_text(text, known, url)
    # A course that left the catalog can only be told by its prerequisites, which are other courses.
    return code if code and (opens_with(text, code) or opens_with(urlsplit(url).path[-60:], code)) else None


def _syllabus_row(fetcher, codes, term, href, res, text):
    if hasattr(fetcher, "remember"):
        fetcher.remember(href, res)
    return Row(codes=codes, section=section_in_text(text), title="", instructors=instructor_in_text(text),
               href=href, term=term, source="gmu-discover")


def _to_doc(row):
    if row is None:
        return {"syllabus": False, "rules": RULES}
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
    read, reread, waiting, syllabi, not_syllabi = 0, 0, [0, 0, 0], 0, 0
    docs = _saved_pages(cache, "discover:file:")
    silent = Unanswered(fetcher, lambda key, times: cache is not None and cache.save_listing_page(key, {"unanswered": times}))
    deadline = time.monotonic() + CLASSIFY_MINUTES * 60
    missing = cache.missing_courses() if cache is not None and hasattr(cache, "missing_courses") else set()
    subjects = {code.split()[0] for code in missing}
    ranks = {url: reading_rank(url, missing, subjects) for url in found}
    # Files named after a course without a syllabus first, then the newest.
    queue = sorted(found.items(), key=lambda item: item[1] or "9", reverse=True)
    queue.sort(key=lambda item: ranks[item[0]])
    # A file read in an earlier run tells an outage from a few dead links at the start of this one.
    before = (docs(f"discover:file:{url}") or {} for url in found)
    silent.works = next((doc["href"] for doc in before if "web.archive.org/" in (doc.get("href") or "")), None)
    again = set()
    for url, timestamp in queue:
        key = f"discover:file:{url}"
        doc = docs(key)
        if doc is not None and doc.get("syllabus"):
            # A course website whose entry in COURSE_SITES was corrected.
            old = url in COURSE_SITES and not set(doc["codes"]) <= set(COURSE_SITES[url][0].split())
        else:
            old = doc is not None and doc.get("syllabus") is False and (doc.get("rules", 1) < RULES or url in COURSE_SITES)
        if old and url not in again:
            again.add(url)
            queue.append((url, timestamp))  # after the new files
            continue
        unanswered = (doc or {}).get("unanswered", 0)
        if doc is None or old or 0 < unanswered < GIVE_UP_AFTER:
            if read >= classify_per_run or (old and reread >= REREAD_PER_RUN) or silent.down or time.monotonic() > deadline:
                waiting[ranks[url]] += 1
                continue
            read += 1
            reread += old
            href, row = classify(fetcher, url, timestamp, known)
            if href is None:
                silent.missed(key, unanswered + 1)
                continue
            if cache is not None:
                cache.save_listing_page(key, _to_doc(row))
            silent.answered(href)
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

        def accepts(text, url=url, key=key, codes=row.codes):
            # Three parts of a syllabus are enough for one that never calls itself a syllabus.
            fits = (not is_listing_page(url) and (looks_like_syllabus(text) or is_full_syllabus(without_form(text), 3))
                    and _course_of(text, known, url) in codes)
            if not fits and cache is not None:
                cache.save_listing_page(key, _to_doc(None))
            return fits

        checked = url in COURSE_SITES
        yield Listed(row, timestamp, checked=checked, accepts=None if checked else accepts)
    silent.finish()
    if silent.down:
        log.warning("discover: %d files in a row didn't answer; the rest waits for the next run", FAILURES_IN_A_ROW)
    log.info("discover: %d candidate files, %d read this run, %d wait for the next run; %d syllabi, %d not syllabi",
             len(found), read, sum(waiting), syllabi, not_syllabi)
    log.info("discover: of those waiting, %d are named after a course without a syllabus, %d after no course, "
             "%d after a course that has one", *waiting)
