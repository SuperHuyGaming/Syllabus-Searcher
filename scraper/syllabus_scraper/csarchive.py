"""GMU CS syllabus archive on GitHub (github.com/cs-gmu/cs-syllaby, source "csarchive").

The repository holds historical CS, SWE, ISA, INFS, IT, and COMP syllabi from Spring 2007
through Fall 2024 under `docs/pdf_html/<Term>/<FILE>.(html|pdf)`, indexed by
`docs/Markdown/<Term>.md`.

To stay well within GitHub's unauthenticated API limit (60 requests/hour), we make a single
git-tree request to discover every term index and file, read the Markdown tables from
raw.githubusercontent.com (which is not API rate-limited), and fall back to `docs/index.md` on
raw.githubusercontent.com if the tree API fails. Parsed tree and term rows are cached in
MongoDB ("listing_pages") for REFRESH_DAYS.

Some Markdown tables in the upstream archive (notably Spring 2024) have off-by-one link
shifts where row N's course/instructor columns are paired with row N+1's file link. When a
linked filename names a different course number than the Markdown row, we parse the metadata
from the filename instead so a syllabus is never filed under the wrong course. Unlinked files
in `docs/pdf_html/<Term>/` from the tree listing are also parsed by filename.

Rows go through the shared download path (listings.py) as full copies (HTML and PDFs on GitHub
may move or change), covering all terms including pre-2018 offerings without replacing newer
syllabi already in the store.
"""

import logging
import posixpath
import re
from datetime import datetime, timedelta, timezone
from urllib.parse import quote, unquote

from . import parse
from .listings import Listed
from .parse import Row, Term

log = logging.getLogger("scraper")

REPO = "cs-gmu/cs-syllaby"
TREE_URL = f"https://api.github.com/repos/{REPO}/git/trees/main?recursive=1"
RAW_BASE = f"https://raw.githubusercontent.com/{REPO}/main"
INDEX_MD_URL = f"{RAW_BASE}/docs/index.md"
SOURCE_NAME = "gmu-csarchive"
REFRESH_DAYS = 7

FILE_TYPES = (".html", ".htm", ".pdf")
TERM_FOLDER = re.compile(r"^(Spring|Summer|Fall)(\d{4})$", re.I)
MD_ROW = re.compile(r"^\|\s*\[([^\]]+)\]\(([^)]+)\)\s*\|\s*([^|]*)\|\s*([^|]*)\|\s*([^|]*)\|")
INDEX_LINK = re.compile(r"\[(?:Spring|Summer|Fall)\s+\d{4}\]\((Markdown/([A-Za-z]+\d{4})\.md)\)", re.I)
SECTION_TOKEN = re.compile(r"(?:(?<![a-z])DL\d?|(?<![a-z])[BHP]\d{2}|\d{3})", re.I)
FILE_COURSE = re.compile(
    r"^(?:(?P<dept>[A-Za-z]{2,5})[-_ ]?(?P<num>\d{3})|(?P<bare>[1-9]\d{2}))(?!\d)(?P<rest>.*)$"
)
FILE_REST = re.compile(
    r"^(?P<names>[A-Za-z'_.-]*?)(?P<section>(?:\d{3}|(?<![a-z])DL\d?|(?<![a-z])[BHP]\d{2}).*|(?<![a-z])(?i:all(?:_sections)?))?$"
)


def clean(text):
    return re.sub(r"\s+", " ", (text or "").replace("\xa0", " ")).strip()


def raw_url(repo_path):
    """Builds a raw.githubusercontent.com URL for a repository path."""
    return f"{RAW_BASE}/{quote(repo_path.lstrip('/'), safe='/')}"


def parse_folder_term(name):
    """'Fall2024' -> Term('Fall', 2024); None for invalid folder/file stems like ''."""
    match = TERM_FOLDER.fullmatch((name or "").strip())
    if not match:
        return None
    return Term(match.group(1).capitalize(), int(match.group(2)))


def parse_codes(text, default_dept="CS"):
    """Parses course code strings from cs-syllaby Markdown tables.

    Handles single codes ('CS 310', 'cs600', 'COMP 502'), shared numbers ('CS 450/550',
    'SWE/CS 795', 'CS/SWE-795'), paired cross-listings ('CS 695 / SWE 699',
    'CS 499 / ISA 564'), and bare numbers ('112' -> ['CS112']). Ignores 4-digit typos.
    """
    upper = clean(text).upper()
    codes, pending_depts, last_dept = [], [], default_dept
    for match in re.finditer(r"(?P<dept>[A-Z]{2,5})|(?P<num>(?<!\d)[1-9]\d{2}(?!\d))", upper):
        dept = match.group("dept")
        if dept:
            if dept in {"AND", "OR"}:
                continue
            pending_depts.append(dept)
            continue
        num = match.group("num")
        if pending_depts:
            for d in pending_depts:
                codes.append(f"{d}{num}")
            last_dept = pending_depts[-1]
            pending_depts.clear()
        elif last_dept:
            codes.append(f"{last_dept}{num}")
    return list(dict.fromkeys(codes))


def parse_sections(text):
    """Normalizes section strings like '-001/-002', 'All Sections', '001 (DL)', '1'."""
    cleaned = clean(text)
    if not cleaned:
        return "N/A"
    if "all" in cleaned.lower():
        return "All"
    # Strip cross-list course prefixes like '450-004/550-005' so 450/550 aren't read as sections.
    stripped = re.sub(r"\b[1-9]\d{2}-", "", cleaned)
    tokens = []
    for tok in SECTION_TOKEN.findall(stripped):
        up = tok.upper()
        if up not in tokens:
            tokens.append(up)
    if tokens:
        return ", ".join(tokens)
    bare = cleaned.lstrip("-").strip()
    if bare.isdigit() and len(bare) <= 2:
        return bare.zfill(3)
    return bare.strip(",/ ") or "N/A"


def _normalize_single_name(text):
    text = clean(text).rstrip(".,").strip()
    if not text:
        return None
    if text.lower() in {"tba", "tbd", "staff"}:
        return None
    if text.islower():
        text = text.title()
    return text


def parse_instructors(text):
    """Parses instructor strings from cs-syllaby Markdown tables."""
    cleaned = clean(text)
    if not cleaned or cleaned.upper() in {"TBA", "TBD", "STAFF"}:
        return ["Staff"]
    if re.fullmatch(r"all(?:\s+(?:instructors?|professors?))?,?", cleaned, re.I):
        return ["All instructors"]

    # Multiple "Last, F" entries separated by ";", ".,", or multiple spaces.
    if ";" in cleaned or re.search(r",\s*[A-Z]\.?(?:,\s*|\s{2,})[A-Z]", text or "", re.I):
        raw_parts = re.split(r"\s*;\s*|\s*\.,\s*|\s{2,}", text.strip())
        names = []
        for part in raw_parts:
            norm = _normalize_single_name(part)
            if norm:
                names.append(norm)
        return list(dict.fromkeys(names)) or ["Staff"]

    if cleaned.endswith(","):
        parsed = parse.parse_instructors(cleaned)
        return [_normalize_single_name(n) or n for n in parsed]

    norm = _normalize_single_name(cleaned)
    return [norm] if norm else ["Staff"]


def _file_instructors(names):
    names = re.sub(r"(?:CS|SWE|ISA|IT|INFS|COMP|CYSE)-$", "", names, flags=re.I).strip("_-. ")
    if not names:
        return ["Staff"]
    if names == "All":
        return ["All instructors"]
    parts = [p for p in names.split("_") if p and not re.fullmatch(r"[A-Z]\.?", p)]
    if not parts:
        return ["Staff"]
    if parts[-1].endswith("All") and len(parts[-1]) > 3:
        parts[-1] = parts[-1][:-3]
    if parts == ["All"]:
        return ["All instructors"]
    single = re.match(r"^(.*[a-z])([A-Z]{1,2})$", parts[-1])
    if single:
        surname = " ".join(parts[:-1] + [single.group(1)])
        return [f"{surname}, {single.group(2)}"]
    return [_normalize_single_name(p) or p for p in parts]


def _file_sections(section, course_number):
    if not section:
        return "N/A"
    if section.lower().startswith("all"):
        return "All"
    tokens = [t.upper() for t in SECTION_TOKEN.findall(section) if t != course_number]
    return ", ".join(dict.fromkeys(tokens)) or "N/A"


def parse_archive_filename(repo_path, term):
    """Builds a Row from a file path like 'docs/pdf_html/Fall2024/SWE_621SoundararajanSDL1_002.pdf'.

    Returns None when the file name contains no 3-digit course number (e.g. '002.html').
    """
    filename = unquote(repo_path.rsplit("/", 1)[-1])
    if not filename.lower().endswith(FILE_TYPES):
        return None
    stem = filename.rsplit(".", 1)[0]
    match = FILE_COURSE.match(stem)
    if not match:
        return None
    dept = (match.group("dept") or "CS").upper()
    num = match.group("num") or match.group("bare")
    rest_raw = re.sub(r"^(?:[-_/]?\d{3})+", "", match.group("rest")).lstrip("_- ")
    # Avoid matching 'All' or '001' as part of instructor names when separated by '-' (e.g. 'CS_110MaddoxT-001').
    rest_match = FILE_REST.match(rest_raw)
    if rest_match:
        names_raw, sec_raw = rest_match.group("names"), rest_match.group("section")
    else:
        names_raw, sec_raw = "", rest_raw
    return Row(
        codes=[f"{dept}{num}"],
        section=_file_sections(sec_raw, num),
        title="",
        instructors=_file_instructors(names_raw),
        href=raw_url(repo_path),
        term=term,
        source=SOURCE_NAME,
    )


def _course_numbers(codes):
    return {re.search(r"\d{3}", c).group(0) for c in codes if re.search(r"\d{3}", c)}


def _bare_section_mismatch(filename, col_section):
    """True when filename is just a bare section like '010.pdf' that isn't in col_section."""
    stem = unquote(filename).rsplit(".", 1)[0]
    sec_match = re.fullmatch(r"(\d{3})(?:_.*)?", stem)
    if not sec_match:
        return False
    tok = sec_match.group(1)
    return tok not in SECTION_TOKEN.findall(col_section or "")


def parse_term_markdown(md_text, term):
    """Parses one `docs/Markdown/<Term>.md` table into [Row].

    Guards against off-by-one link shifts in upstream Markdown tables by comparing the linked
    file's course number (when present) against column 1; mismatched rows fall back to
    parse_archive_filename so files are never filed under the wrong course.
    """
    rows = []
    for line in (md_text or "").splitlines():
        match = MD_ROW.match(line.strip())
        if not match:
            continue
        col_num, rel_link, col_sec, col_name, col_instr = [clean(g) for g in match.groups()]
        repo_path = posixpath.normpath(posixpath.join("docs/Markdown", unquote(rel_link)))
        if not repo_path.startswith("docs/pdf_html/") or not repo_path.lower().endswith(FILE_TYPES):
            continue

        filename = repo_path.rsplit("/", 1)[-1]
        col_codes = parse_codes(col_num)
        file_row = parse_archive_filename(repo_path, term)

        if file_row and col_codes:
            if not (_course_numbers(col_codes) & _course_numbers(file_row.codes)):
                rows.append(file_row)
                continue
        elif file_row and not col_codes:
            rows.append(file_row)
            continue

        if not col_codes:
            continue
        if not file_row and _bare_section_mismatch(filename, col_sec):
            continue

        rows.append(
            Row(
                codes=col_codes,
                section=parse_sections(col_sec),
                title=col_name,
                instructors=parse_instructors(col_instr),
                href=raw_url(repo_path),
                term=term,
                source=SOURCE_NAME,
            )
        )
    return rows


def parse_tree(payload):
    """Parses GitHub git/trees JSON into ([(Term, md_path)], {Term: [file_path]})."""
    md_terms = []
    files_by_term = {}
    for entry in (payload or {}).get("tree", []):
        if entry.get("type") != "blob":
            continue
        path = entry.get("path", "")
        if path.startswith("docs/Markdown/") and path.endswith(".md"):
            stem = path.rsplit("/", 1)[-1][:-3]
            term = parse_folder_term(stem)
            if term:
                md_terms.append((term, path))
        elif path.startswith("docs/pdf_html/") and path.lower().endswith(FILE_TYPES):
            parts = path.split("/")
            if len(parts) >= 4:
                term = parse_folder_term(parts[2])
                if term:
                    files_by_term.setdefault(term, []).append(path)
    md_terms.sort(key=lambda pair: pair[0].key, reverse=True)
    return md_terms, files_by_term


def parse_index_md(md_text):
    """Fallback parser for `docs/index.md` -> [(Term, md_path)] sorted newest-first."""
    terms = {}
    for rel, stem in INDEX_LINK.findall(md_text or ""):
        term = parse_folder_term(stem)
        if term:
            terms[term] = f"docs/{rel}"
    return sorted(terms.items(), key=lambda pair: pair[0].key, reverse=True)


def _fresh(doc, now):
    fetched = doc.get("fetchedAt") if doc else None
    if fetched is not None and fetched.tzinfo is None:
        fetched = fetched.replace(tzinfo=timezone.utc)
    return bool(doc and fetched and now - fetched < timedelta(days=REFRESH_DAYS))


def _row_to_doc(row):
    return {
        "codes": row.codes,
        "section": row.section,
        "title": row.title,
        "instructors": row.instructors,
        "href": row.href,
        "season": row.term.season,
        "year": row.term.year,
    }


def _row_from_doc(doc):
    return Row(
        codes=doc["codes"],
        section=doc["section"],
        title=doc["title"],
        instructors=doc["instructors"],
        href=doc["href"],
        term=Term(doc["season"], doc["year"]),
        source=SOURCE_NAME,
    )


def _fetch_tree(fetcher, cache, now):
    """Returns ([(Term, md_path)], {Term: [file_path]}, from_cache)."""
    cache_key = "csarchive:tree"
    doc = cache.listing_page(cache_key) if cache is not None else None
    if _fresh(doc, now):
        md_terms = [(Term(m["season"], m["year"]), m["path"]) for m in doc.get("md", [])]
        files_by_term = {
            Term(f["season"], f["year"]): f["paths"] for f in doc.get("files", [])
        }
        return md_terms, files_by_term, True

    res = fetcher.get(TREE_URL)
    if res is not None:
        try:
            payload = res.json()
        except ValueError:
            payload = None
        if isinstance(payload, dict) and "tree" in payload:
            md_terms, files_by_term = parse_tree(payload)
            if cache is not None:
                cache.save_listing_page(
                    cache_key,
                    {
                        "fetchedAt": now,
                        "md": [{"season": t.season, "year": t.year, "path": p} for t, p in md_terms],
                        "files": [
                            {"season": t.season, "year": t.year, "paths": paths}
                            for t, paths in files_by_term.items()
                        ],
                    },
                )
            return md_terms, files_by_term, False

    if doc:
        log.warning("CS Archive: couldn't read GitHub tree; using cached index")
        md_terms = [(Term(m["season"], m["year"]), m["path"]) for m in doc.get("md", [])]
        files_by_term = {
            Term(f["season"], f["year"]): f["paths"] for f in doc.get("files", [])
        }
        return md_terms, files_by_term, True

    index_res = fetcher.get(INDEX_MD_URL)
    if index_res is not None:
        md_terms = parse_index_md(index_res.content.decode("utf-8", errors="replace"))
        return md_terms, {}, False

    log.warning("CS Archive: couldn't read GitHub tree or docs/index.md")
    return [], {}, False


def _fetch_term_rows(fetcher, term, md_path, extra_files, cache, now):
    url = raw_url(md_path)
    doc = cache.listing_page(url) if cache is not None else None
    if _fresh(doc, now):
        return [_row_from_doc(r) for r in doc.get("rows", [])], True

    res = fetcher.get(url)
    if res is not None:
        md_text = res.content.decode("utf-8", errors="replace")
        term_rows = parse_term_markdown(md_text, term)
        seen_hrefs = {r.href for r in term_rows}
        for path in extra_files:
            href = raw_url(path)
            if href in seen_hrefs:
                continue
            extra = parse_archive_filename(path, term)
            if extra:
                seen_hrefs.add(href)
                term_rows.append(extra)
        if cache is not None:
            cache.save_listing_page(url, {"fetchedAt": now, "rows": [_row_to_doc(r) for r in term_rows]})
        return term_rows, False

    if doc:
        log.warning("CS Archive: couldn't read %s; using cached rows", url)
        return [_row_from_doc(r) for r in doc.get("rows", [])], True

    return [], False


def rows(fetcher, since=None, cache=None, now=None):
    """Every syllabus from cs-gmu/cs-syllaby across all terms (newest first).

    `since` is accepted for LISTING_SOURCES compatibility; older terms are kept too so missing
    courses get archive coverage without replacing newer syllabi in listings.save_one.
    """
    now = now or datetime.now(timezone.utc)
    md_terms, files_by_term, _ = _fetch_tree(fetcher, cache, now)
    known = {}

    def in_catalog(code):
        if cache is None or not hasattr(cache, "course_title"):
            return True
        if code not in known:
            known[code] = bool(cache.course_title(code))
        return known[code]

    found, fetched, cached, dropped = 0, 0, 0, 0
    seen_hrefs = set()
    for term, md_path in md_terms:
        term_rows, from_cache = _fetch_term_rows(
            fetcher, term, md_path, files_by_term.get(term, ()), cache, now
        )
        cached += int(from_cache)
        fetched += int(not from_cache)
        for row in term_rows:
            if row.href in seen_hrefs:
                continue
            seen_hrefs.add(row.href)
            codes = [c for c in row.codes if in_catalog(c)]
            if not codes:
                dropped += 1
                continue
            row.codes = codes
            found += 1
            yield Listed(row, None)

    log.info(
        "CS Archive: %d syllabi across %d terms (%d fetched, %d from cache, %d dropped)",
        found,
        len(md_terms),
        fetched,
        cached,
        dropped,
    )
