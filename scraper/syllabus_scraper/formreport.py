"""Read-only report of published entries that are only a course approval form (scrape.py --form-report).

Works from the saved text on the search-text cluster, so it downloads nothing, and then reads the
listings of the flagged courses only. It writes, hides and deletes nothing. The workflow's logs are
public: it prints courses, terms, sections and file addresses, never the text itself."""

import re
import time

from boto3.dynamodb.conditions import Key

from .coverage import display_code, natural_sort_key
from .forms import PARTS, is_bare_form, is_full_syllabus, looks_like_form
from .text import MAX_CHARS

READS_PER_SECOND = 3  # of the 10 the catalog table gives the whole site

WARNING = (
    "This is a guess from the saved text, not a list to delete from. Open each file before removing it:",
    f"- Only the first {MAX_CHARS:,} characters of a file are saved. A syllabus after that is not seen; such files say \"text cut short\".",
    "- A scanned syllabus attached to a typed form has no text, so the file is listed although it has a syllabus.",
    "- A brief syllabus attached to a form is not noticed, and the file is listed, when it has none of: " + ", ".join(PARTS) + ".",
    "- Files with no text at all (scans) and forms worded another way are not listed, so forms can be missing here.",
    "- To remove one, use Delete on the site's admin page. --remove-url (remove_url) doesn't stop the scraper from adding the file again.",
)


def _one_line(value):
    return re.sub(r"\s+", " ", str(value or "?")).strip()


def _offerings(table, code, sleep):
    """A course's listings, pausing after each page so the site keeps most of the table's reads."""
    kwargs = {"KeyConditionExpression": Key("PK").eq(f"COURSE#{code}") & Key("SK").begins_with("TERM#"),
              "ReturnConsumedCapacity": "TOTAL"}
    items = []
    while True:
        page = table.query(**kwargs)
        items.extend(page["Items"])
        sleep(max(1.0, page.get("ConsumedCapacity", {}).get("CapacityUnits", 1.0)) / READS_PER_SECOND)
        if "LastEvaluatedKey" not in page:
            return items
        kwargs["ExclusiveStartKey"] = page["LastEvaluatedKey"]


def report(texts, table, sleep=None):
    """The report's lines. `texts` is the syllabus_text collection, `table` the catalog table."""
    sleep = sleep or time.sleep
    readable, flagged = set(), {}  # flagged: file id -> (codes, note)
    total = empty = cut = forms = thin = 0
    for doc in texts.find({}, {"codes": 1, "text": 1}):
        file_id, text = str(doc["_id"]), doc.get("text") or ""
        total += 1
        if not text:
            empty += 1
            continue
        readable.add(file_id)
        is_cut = len(text) >= MAX_CHARS
        cut += is_cut
        if not looks_like_form(text):
            continue
        forms += 1
        if is_bare_form(text):
            flagged[file_id] = (doc.get("codes") or [], f"{len(text):,} characters" + (", text cut short" if is_cut else ""))
        elif not is_full_syllabus(text, parts=2):
            thin += 1

    entries, listed, alone, courses = [], set(), 0, 0
    for code in sorted({code for codes, _ in flagged.values() for code in codes}, key=natural_sort_key):
        offerings = _offerings(table, code, sleep)
        bare = [o for o in offerings if o["fileId"] in flagged]
        others = {o["fileId"] for o in offerings} - set(flagged)
        if not bare:
            continue
        courses += 1
        alone += not others
        only = "yes" if not others else "no" if others & readable else "no, but the others can't be read"
        for o in sorted(bare, key=lambda o: o["SK"]):
            listed.add(o["fileId"])
            fields = (display_code(code), o.get("termLabel"), o.get("section"), o.get("sourceUrl"),
                      f"only syllabus: {only}", flagged[o["fileId"]][1])
            entries.append(" | ".join(_one_line(field) for field in fields))

    return [
        f"{total:,} saved texts read, {empty:,} of them empty (scans, not checked), {cut:,} cut at {MAX_CHARS:,} characters",
        f"{forms:,} look like an approval form: {forms - len(flagged):,} with a syllabus attached "
        f"({thin:,} of them with only one part of a syllabus: not listed, but may be forms too), "
        f"{len(flagged):,} with no syllabus found",
        f"Published: {len(entries):,} listings of {courses:,} courses; the form is the only thing listed for "
        f"{alone:,} courses. {len(flagged) - len(listed):,} no longer listed on the site.",
        "",
        *WARNING,
        "",
        "course | term | section | file | only syllabus | saved text",
        *entries,
    ]
