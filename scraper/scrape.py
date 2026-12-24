"""Scrapes GMU syllabi into MongoDB (files) and DynamoDB (offerings), and course catalogs (GMU and the other schools in syllabus_scraper/schools.py) into MongoDB.

    python scrape.py --since "Fall 2022"            # live site + Internet Archive
    python scrape.py --dry-run                      # parse only, write nothing
    python scrape.py --html tests/fixtures/x.html   # parse saved pages instead of fetching the index
    python scrape.py --index-only                   # just make saved files searchable
    python scrape.py --catalog-only                 # just load every course from catalog.gmu.edu
    python scrape.py --catalog-only --departments CS,MATH   # just these departments
    python scrape.py --catalog-only --schools unc --dry-run # count one school's courses, write nothing
    python scrape.py --sources math --no-catalog --limit 50 # only Math syllabi, at most 50 new files
    python scrape.py --coverage --school gmu               # compute coverage report from MongoDB
    python scrape.py --sources search --search-budget 95 --no-catalog  # discover uncovered GMU syllabi via Google Search

CS syllabi (--sources cs), two passes:
  1. Listing pages (live or archived): course, section, title and instructor come from the table.
  2. Archived files no listing page mentions (e.g. all of 2023): details are guessed from the file name.
Other departments (--sources math) go through the shared path in syllabus_scraper/listings.py:
exact file URLs from their listings, a copy of each file, rule-based summaries.
"""

import argparse
import logging
import re
import sys
from datetime import date
from urllib.parse import unquote, urlsplit

from dotenv import load_dotenv

from syllabus_scraper import business, cehd, chss, cos, coscc, coverage, csarchive, discover, formreport, gatech, hapi, law, lawold, linkcheck, listings, math, ocr, oldsites, scharold, search, seor, sources, textsize, wayback
from syllabus_scraper.catalog import fetch_catalog, fetch_departments
from syllabus_scraper.pool import text_full
from syllabus_scraper.robots import Robots
from syllabus_scraper.schools import SCHOOLS
from syllabus_scraper.parse import current_term, parse_filename, parse_index, parse_term, terms_between
from syllabus_scraper.store import Store, catalog_table, cluster_db, detect_content_type, move_text, parse_text_cluster

from syllabus_scraper.listings import MAX_FILE_BYTES, mentions_course

# Departments with a listing source (syllabus_scraper/listings.py), by --sources name.
LISTING_SOURCES = {
    "math": math.rows,
    "science": cos.rows,
    "cehd": cehd.rows,
    "chss": chss.chss_rows,
    "masonkorea": chss.masonkorea_rows,
    "seor": seor.rows,
    "business": business.rows,
    "law": law.rows,
    "hapi": hapi.rows,
    "csarchive": csarchive.rows,
    # Old department folders found through the Internet Archive (syllabus_scraper/wayback.py).
    **{key: wayback.source(key) for key in wayback.HARVESTS},
    # Any *.gmu.edu file that reads like a syllabus of a catalog course (syllabus_scraper/discover.py).
    "discover": discover.rows,
    # Files named by course on old department sites and in course proposals (oldsites.py), and the College
    # of Science's current course proposals (coscc.py). Only read for courses without a syllabus.
    "oldsites": oldsites.rows,
    "coscc": coscc.rows,
    # The Law School's schedules of earlier years, in the Internet Archive.
    "lawold": lawold.rows,
    # The Schar School's syllabus pages of 2019-2024, in the Internet Archive.
    "scharold": scharold.rows,
    # Other schools' public syllabus libraries.
    "gatech": gatech.rows,
}
# Sources that get the store: to keep what they read from pages that no longer change, and to
# drop courses missing from the catalog (seor, law, the archive harvests and discover).
CACHED_SOURCES = {"business", "cehd", "chss", "masonkorea", "seor", "law", "hapi", "csarchive", "discover", "oldsites",
                  "coscc", "lawold", "scharold", "gatech", *wayback.HARVESTS}
# Sources whose files stay on their public host; only a link (plus text and summary) is stored.
LINK_ONLY_SOURCES = {"chss", "masonkorea", "gatech"}
# Sources of generic master syllabi, old files and course proposals: only saved when a course has no syllabus
# yet, never replacing existing ones.
FILL_ONLY_SOURCES = {"business", "csarchive", "oldsites", "coscc", "lawold"}
# Every file keeps its searchable text in MongoDB (on the cluster TEXT_CLUSTER points to), which the
# storage pool's caps don't count. No source starts or goes on once that cluster is past its 470 MB
# cap (512 MB free tier). Link-only sources also stop once the main cluster is past this, which
# leaves room there for uploads.
LINK_ONLY_GUARD_MB = 420

log = logging.getLogger("scraper")


def main_has_room(store):
    """False once the main cluster is past LINK_ONLY_GUARD_MB."""
    used_mb = main_cluster_mb(store)
    return used_mb is None or used_mb <= LINK_ONLY_GUARD_MB


def no_room(store, link_only=False):
    """Why a source can't save more syllabi, or ""."""
    if link_only and not main_has_room(store):
        return f"the main database is over {LINK_ONLY_GUARD_MB} MB"
    return text_full(store)


def main_cluster_mb(store):
    """MB used on the main MongoDB cluster, or None when it can't be measured."""
    main = getattr(getattr(store, "pool", None), "main", None)
    if main is None:
        return None
    return main.cluster_bytes() / (1024 * 1024)


def dept_of(code):
    return re.match(r"[A-Z]+", code).group(0)


def path_of(href):
    """Listing pages and the archive spell the same file differently; compare decoded paths."""
    return unquote(urlsplit(href).path)


def display(code):
    return re.sub(r"^([A-Z]+)", r"\1 ", code)


def listing_rows(fetcher, args, since):
    """Yields (archive timestamp or None, Row) from every listing page."""
    if args.html:
        for path in args.html:
            with open(path, encoding="utf-8", errors="replace") as f:
                _, rows = parse_index(f.read())
            yield from ((None, row) for row in rows)
        return

    pages = []
    live = sources.live_index_page(fetcher)
    if live:
        pages.append((None, live))
    else:
        log.info("Live syllabus page unavailable, using Internet Archive captures")
    pages.extend(sources.archived_index_pages(fetcher, since.year))

    for timestamp, html in pages:
        term, rows = parse_index(html)
        log.info("Capture %s: %s, %d rows", timestamp or "live", term.label if term else "unknown term", len(rows))
        yield from ((timestamp, row) for row in rows)


def filename_rows(fetcher, since, seen, titles, store):
    """Yields (timestamp, Row) for archived files that no listing page covered."""
    for term in terms_between(since, current_term(date.today())):
        found = 0
        for timestamp, path in sources.archived_files(fetcher, term):
            if path in seen:
                continue
            row = parse_filename(path, term)
            if not row:
                continue
            code = row.codes[0]
            row.title = titles.get(code) or (store and store.course_title(code)) or display(code)
            found += 1
            yield timestamp, row
        log.info("Archive files for %s: %d not on any listing page", term.label, found)


def save_row(store, fetcher, timestamp, row, codes):
    """Downloads the file if it's new and writes the offering. Returns True if a new file was saved,
    False if it already existed, None if it was skipped."""
    source_url = f"{sources.SITE}{path_of(row.href)}"
    if store.is_curated(source_url):
        log.info("Kept admin's version of %s", source_url)
        return False
    existing = store.file_for(source_url)
    if existing:
        file_id, content_type = existing
    else:
        data, _ = sources.fetch_file(fetcher, source_url, timestamp)
        content_type = detect_content_type(data, source_url) if data else None
        if not content_type or len(data) > MAX_FILE_BYTES:
            log.warning("Skipped %s (%s)", source_url, "not found" if not data else "unsupported type or over 4 MB")
            return None
        if not mentions_course(data, content_type, codes):
            log.warning("Skipped %s (a web page that never mentions %s, likely a redirect)", source_url, ",".join(codes))
            return None
        file_id = store.save_file(data, source_url, content_type)
        if not file_id:
            log.warning("Skipped %s (storage is full; add a cluster: MONGODB_URI_2, ...)", source_url)
            return None

    for code in codes:
        store.save_offering(dept_of(code), code, row, file_id, content_type, source_url)
    log.info("Saved %s %s %s", row.term.label, ",".join(codes), row.section)
    return existing is None


def remove_by_url(store, course, prefix):
    """Deletes one course's offerings whose sourceUrl starts with prefix (bad records found in review)."""
    if not prefix.startswith(("http://", "https://")) or len(prefix) < 20:
        log.error("--remove-url needs a full URL prefix, got %r", prefix)
        return 1
    code = re.sub(r"\s+", "", course).upper()
    removed = 0
    for offering in store.course_offerings(code):
        if str(offering.get("sourceUrl", "")).startswith(prefix):
            store.remove_offering(offering)
            # Discovery would save it again from its earlier verdict: rules 1 makes it judge the file again.
            page = "discover:file:" + re.sub(r"^https://web\.archive\.org/web/\d+id_/", "", offering["sourceUrl"])
            if store.listing_page(page):
                store.save_listing_page(page, {"syllabus": False, "rules": 1})
            removed += 1
            log.info("removed %s %s %s", code, offering.get("SK"), offering.get("sourceUrl"))
    log.info("removed %d offering(s) of %s from %s", removed, code, prefix)
    return 0


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--since", default="Fall 2022", help='Oldest term to keep, e.g. "Fall 2022"')
    parser.add_argument("--dry-run", action="store_true", help="Parse and list rows without downloading or writing")
    parser.add_argument("--move-files", type=float, default=None, metavar="MB",
                        help="First move up to MB of files from the Atlas clusters to Supabase Storage (0 = all)")
    parser.add_argument("--move-text", type=int, default=None, metavar="N",
                        help="Copy syllabus_text documents and indexes from cluster 1 to cluster N and print counts")
    parser.add_argument("--remove-url", nargs=2, metavar=("COURSE", "URL_PREFIX"),
                        help="Delete COURSE's syllabi whose source URL starts with URL_PREFIX (e.g. HIST102 https://cehd.gmu.edu/courses/)")
    parser.add_argument("--clear-text-cluster", action="store_true",
                        help="Staging only: delete its file copies on the search-text cluster, leaving links to the originals (--dry-run counts them)")
    parser.add_argument("--drop-old-text", action="store_true",
                        help="With --move-text N, drop cluster 1's syllabus_text after verifying all docs on cluster N and TEXT_CLUSTER=N")
    parser.add_argument("--limit", type=int, default=0, help="Stop after this many new files (per source)")
    parser.add_argument("--sources", default="cs," + ",".join(LISTING_SOURCES),
                        help='Syllabus sources to scrape, e.g. "math" (default: cs and every listing source)')
    parser.add_argument("--host", default="", help='Only scrape this CHSS host, e.g. "historyarthistory.gmu.edu"')
    parser.add_argument("--term", default="", help='Only scrape this CHSS/Mason Korea term, e.g. "Fall 2025" or "202570"')
    parser.add_argument("--html", nargs="*", help="Parse saved listing pages instead of fetching the index")
    parser.add_argument("--no-filenames", action="store_true", help="Skip the pass that guesses details from file names")
    parser.add_argument("--delay", type=float, default=1.0, help="Seconds between requests")
    parser.add_argument("--index-only", action="store_true", help="Skip scraping; only make saved files searchable")
    parser.add_argument("--catalog-only", action="store_true", help="Only load the course list from catalog.gmu.edu")
    parser.add_argument("--no-catalog", action="store_true", help="Skip loading the course list from catalog.gmu.edu")
    parser.add_argument("--departments", default="", help='Only load these catalog departments, e.g. "CS,MATH"')
    parser.add_argument("--schools", default="", help='Only load these catalogs, e.g. "gmu,unc" (syllabus_scraper/schools.py)')
    parser.add_argument("--school", default="gmu", help='School slug for --coverage and --sources search (default: "gmu")')
    parser.add_argument("--coverage", action="store_true", help="Compute syllabus coverage from MongoDB and print summary")
    parser.add_argument(
        "--search-budget",
        type=int,
        default=search.DEFAULT_DAILY_BUDGET,
        help=f"Daily Google Custom Search query budget (default: {search.DEFAULT_DAILY_BUDGET}, max: {search.MAX_DAILY_BUDGET})",
    )
    parser.add_argument("--ocr", type=int, default=0, metavar="N",
                        help="After the run, read up to N scanned PDFs with OCR (needs tesseract)")
    parser.add_argument("--ocr-preview", type=int, default=0, metavar="N",
                        help="Only OCR up to N scanned PDFs and log the text; writes nothing")
    parser.add_argument("--check-links", type=int, default=0, metavar="N",
                        help="Check up to N link-only syllabi for broken URLs")
    parser.add_argument("--text-sizes", action="store_true",
                        help="Only print the sizes on the search-text cluster (TEXT_CLUSTER); writes nothing")
    parser.add_argument("--form-report", action="store_true",
                        help="Only list published entries that are just a course approval form; writes nothing")
    parser.add_argument("--reindex", action="store_true", help="Re-extract text for every file, not just new ones")
    args = parser.parse_args(argv)

    logging.basicConfig(level=logging.INFO, format="%(message)s")
    logging.getLogger("pypdf").setLevel(logging.ERROR)  # it warns about every slightly malformed PDF
    load_dotenv()
    try:
        search.validate_budget(args.search_budget)
    except ValueError as err:
        parser.error(f"--search-budget: {err}")

    if args.remove_url:
        return remove_by_url(Store(), *args.remove_url)

    if args.clear_text_cluster:
        try:
            cleared, size, kept = Store().pool.clear_text_cluster(dry_run=args.dry_run)
        except ValueError as err:
            log.error("Nothing cleared: %s", err)
            return 1
        log.info("%s %d file copies (%.1f MB) from the search-text cluster, kept %d without a public original",
                 "Would delete" if args.dry_run else "Deleted", cleared, size / (1024 * 1024), kept)
        return 0

    if args.drop_old_text and args.move_text is None:
        parser.error("--drop-old-text requires --move-text N")
    if args.move_text is not None:
        if args.move_text < 2:
            parser.error("--move-text requires a cluster number >= 2")
        src_db = cluster_db(1)
        dst_db = cluster_db(args.move_text)
        if dst_db is None:
            log.error("MONGODB_URI_%d is not set; cannot move syllabus_text", args.move_text)
            return 1
        current_cluster, _ = parse_text_cluster()
        res = move_text(
            src_db,
            dst_db,
            args.move_text,
            drop_old=args.drop_old_text,
            current_text_cluster=current_cluster,
        )
        return 1 if (args.drop_old_text and not res["dropped"]) else 0

    if args.text_sizes or args.form_report:
        logging.getLogger("pymongo").setLevel(logging.CRITICAL)  # its messages can name the server
        try:
            text_db = cluster_db(parse_text_cluster()[0] or 1)
            if text_db is None:
                log.error("TEXT_CLUSTER's MONGODB_URI_N is not set")
                return 1
            if args.form_report:
                lines = formreport.report(text_db["syllabus_text"], catalog_table())
            else:
                lines = textsize.report(text_db.client)
        except Exception as err:  # noqa: BLE001 - only its kind: the message can name the server, and the log is public
            log.error("Couldn't finish the report (%s)", type(err).__name__)
            return 1
        print("\n".join(lines))
        return 0

    if args.coverage:
        cov_store = Store()
        doc = coverage.run_coverage(
            cov_store.db,
            school=args.school,
            write=not args.dry_run,
            text_db=getattr(cov_store, "text_db", None),
        )
        print(coverage.format_summary(doc))
        return 0

    if args.ocr_preview:
        if not ocr.available():
            parser.error("--ocr-preview needs the tesseract program")
        ocr.run(Store(), sources.Fetcher(delay=args.delay), limit=args.ocr_preview, preview=True)
        return 0

    since = parse_term(args.since)
    if not since:
        parser.error('--since should look like "Fall 2022"')

    robots = Robots()
    robots.session.headers["User-Agent"] = sources.USER_AGENT
    fetcher = sources.Fetcher(delay=args.delay, robots=robots)
    store = None if args.dry_run else Store()
    seen, titles = set(), {}
    counts = {"rows": 0, "saved": 0, "skipped": 0}

    def handle(timestamp, row):
        """Returns False once --limit is reached."""
        counts["rows"] += 1
        # The CS listing also has cross-listed SWE and ISA courses; every GMU department is kept.
        codes = row.codes
        if args.dry_run:
            log.info("%s  %-14s %-12s %-16s %s", row.term.label, ",".join(codes), row.section, row.source, "; ".join(row.instructors))
            return True
        result = save_row(store, fetcher, timestamp, row, codes)
        if result is None:
            counts["skipped"] += 1
        elif result:
            counts["saved"] += 1
        return not (args.limit and counts["saved"] >= args.limit)

    def run():
        for timestamp, row in listing_rows(fetcher, args, since):
            for code in row.codes:
                titles.setdefault(code, row.title)
            path = path_of(row.href)
            if not row.term or row.term.key < since.key or path in seen:
                continue
            seen.add(path)
            if not handle(timestamp, row):
                return
        if args.html or args.no_filenames:
            return
        for timestamp, row in filename_rows(fetcher, since, seen, titles, store):
            seen.add(path_of(row.href))
            if not handle(timestamp, row):
                return

    def run_listings():
        """Departments with a listing source: Math (math.py), College of Science (cos.py), CEHD (cehd.py), CHSS and Mason Korea (chss.py)."""
        for name in wanted_sources:
            if name not in LISTING_SOURCES:
                continue

            def room_left(name=name, link_only=name in LINK_ONLY_SOURCES):
                full = no_room(store, link_only)
                if full:
                    log.warning("%s: not saving more syllabi, %s", name, full)
                return not full

            kwargs = {"cache": store} if name in CACHED_SOURCES else {}
            if name == "chss" and args.host:
                kwargs["hosts"] = args.host
            if name in ("chss", "masonkorea") and args.term:
                kwargs["term"] = args.term
            fetcher.memo.clear()  # files the source before this one read and didn't save
            # Before the crawl, so a full database doesn't cost a long walk of the listing.
            if not args.dry_run and not room_left():
                continue
            items = list(LISTING_SOURCES[name](fetcher, listings.SINCE, **kwargs))
            chosen = listings.choose(items)
            log.info("%s: %d syllabi listed, %d to keep", name, len(items), len(chosen))
            if args.dry_run:
                for item in chosen:
                    row = item.row
                    log.info("%s  %-10s %-8s %-28s %s", row.term.label, ",".join(row.codes), row.section,
                             "; ".join(row.instructors), row.href)
                continue
            # All of them, not just the chosen ones: older files stand in when the newest can't be used.
            result = listings.save_all(
                store,
                fetcher,
                items,
                limit=args.limit,
                link_only=name in LINK_ONLY_SOURCES,
                room_left=room_left,
                fill_only=name in FILL_ONLY_SOURCES,
            )
            log.info("%s: %d new files, %d already saved, %d skipped%s", name, result["saved"], result["exists"],
                     result["skipped"], " (storage full)" if result.get("full") else "")

    def load_catalog():
        """Every department and course of each school's catalog. With --dry-run, only counts them."""
        wanted_schools = {k.strip().lower() for k in args.schools.split(",") if k.strip()}
        wanted = {d.strip().upper() for d in args.departments.split(",") if d.strip()}
        for school in SCHOOLS:
            key = school["key"]
            if wanted_schools and key not in wanted_schools:
                continue
            departments = fetch_departments(fetcher, school["catalog"])
            if not departments:
                log.warning("Couldn't read %s's list of departments; keeping its current course lists", key)
                continue
            total = loaded = 0
            for department in departments:
                dept = department["code"]
                if wanted and dept not in wanted:
                    continue
                courses = fetch_catalog(fetcher, dept, department["slug"], school["catalog"])
                if not courses:
                    log.warning("Couldn't read the %s %s course catalog; keeping its current course list", key, dept)
                    continue
                total += store.save_department(key, department, courses) if store else len(courses)
                loaded += 1
            if store and not wanted:
                store.save_school(school, loaded, total)
            log.info("%s: loaded %d courses in %d departments from the catalog", key, total, loaded)

    if args.catalog_only:
        load_catalog()
        if store:
            store.count_syllabi()
        return 0

    wanted_sources = [s.strip().lower() for s in args.sources.split(",") if s.strip()]
    unknown = set(wanted_sources) - {"cs", "search", *LISTING_SOURCES}
    if unknown:
        parser.error(f"unknown --sources {', '.join(sorted(unknown))}; choose from cs, search, {', '.join(LISTING_SOURCES)}")
    if store and args.move_files is not None:
        moved, size = store.pool.move_to_supabase(args.move_files or None)
        log.info("Moved %d files (%.1f MB) from Atlas to Supabase Storage", moved, size / (1024 * 1024))
    if store:
        for line in store.pool.report():
            log.info(line)
    if not args.index_only:
        full = no_room(store) if store and "cs" in wanted_sources else ""
        if full:
            log.warning("cs: not saving more syllabi, %s", full)
        elif "cs" in wanted_sources:
            run()
            log.info("Done: %d rows, %d new files, %d skipped", counts["rows"], counts["saved"], counts["skipped"])
        run_listings()
        if "search" in wanted_sources:
            result = search.run_search(
                store,
                school=args.school,
                budget=args.search_budget,
                limit=args.limit,
                delay=args.delay,
                dry_run=args.dry_run,
                robots=robots,
            )
            log.info(
                "search: %d courses searched, %d queries (%d failed), %d saved (%d linked, %d copied), %d hints, %d skipped%s",
                result["searched"],
                result["queries"],
                result.get("errors", 0),
                result["saved"],
                result["linked"],
                result["copied"],
                result["hints"],
                result["skipped"],
                " (storage full)" if result.get("full") else "",
            )
    if store and not args.no_catalog:
        load_catalog()
    if store:
        log.info("Made %d syllabi searchable", store.index_text(reindex=args.reindex))
        log.info("Filled in full professor names on %d syllabi", store.resolve_names())
        log.info("Saved copies of %d linked syllabus pages", store.copy_linked_pages(fetcher))
        log.info("Made PDF copies of %d HTML syllabi", store.make_pdfs())
        if args.ocr:
            if ocr.available():
                ocr.run(store, fetcher, limit=args.ocr)
            else:
                log.warning("OCR skipped: the tesseract program isn't installed")
        if args.check_links:
            linkcheck.run(store, fetcher, limit=args.check_links)
        log.info("%d departments have syllabi", store.count_syllabi())
    if store and not args.index_only:
        store.mark_scraped()
    return 0


if __name__ == "__main__":
    sys.exit(main())
