"""Text for scanned syllabi: PDFs whose pages are images, so text extraction found (almost) nothing.

Each run takes up to `limit` syllabi whose saved text (MongoDB "syllabus_text") is shorter than
MIN_CHARS and that haven't been tried yet, reads the PDF (a stored copy, else the linked file),
renders its first MAX_PAGES pages and reads them with Tesseract. The text replaces the empty one,
and a rule-based summary is saved unless the file already has a summary. Every attempt is marked
on the text record ("ocr": when and how many characters), so a file that OCR can't read either is
not tried again.

Needs the tesseract program (apt-get install tesseract-ocr) and pypdfium2. With preview=True
nothing is written: it only reports what it would do.
"""

import logging
import re
import shutil
import subprocess
from datetime import datetime, timedelta, timezone

from bson import ObjectId

from . import rules
from .pool import text_full
from .text import MAX_CHARS

log = logging.getLogger("scraper")

MIN_CHARS = 200  # less than this is a scan (or a cover page); a real syllabus has thousands
MAX_PAGES = 15  # grading, policies and the schedule are near the front
DPI = 200
MIN_OCR_CHARS = 500  # OCR text shorter than this isn't worth keeping
ROOM_CHECK_EVERY = 25  # files between checks that the search-text database has room
MISSING_DAYS = 30  # before trying a file again that didn't open, so that older ones get their turn


def available():
    """True when the tesseract program is installed."""
    return shutil.which("tesseract") is not None


def candidates(db, limit):
    """Text records too short to be a readable syllabus and not tried before, newest terms first."""
    query = {
        "ocr": {"$exists": False},
        "ocrMissingAt": {"$not": {"$gt": _now() - timedelta(days=MISSING_DAYS)}},
        "$expr": {"$lt": [{"$strLenCP": {"$ifNull": ["$text", ""]}}, MIN_CHARS]},
    }
    cursor = db["syllabus_text"].find(query, {"text": 0}).sort("termKey", -1)
    return list(cursor.limit(limit)) if limit else list(cursor)


def count_short(db):
    """(short text records, of which not tried yet)."""
    short = {"$expr": {"$lt": [{"$strLenCP": {"$ifNull": ["$text", ""]}}, MIN_CHARS]}}
    texts = db["syllabus_text"]
    return texts.count_documents(short), texts.count_documents({**short, "ocr": {"$exists": False}})


def file_bytes(pool, stored_files, fetcher, file_id):
    """(bytes, content type) of the file wherever it is: the storage pool, else its link."""
    stream = pool.open(file_id)
    if stream is not None:
        return stream.read(), (getattr(stream, "metadata", None) or {}).get("contentType", "")
    doc = stored_files.find_one({"_id": ObjectId(file_id)}, {"link": 1, "metadata": 1}) if stored_files is not None else None
    if not doc or not doc.get("link"):
        return None, ""
    res = fetcher.get(doc["link"])
    if res is None or not res.content:
        return None, ""
    return res.content, (doc.get("metadata") or {}).get("contentType", "")


def is_pdf(data):
    return data[:5] == b"%PDF-"


def page_images(data, max_pages=MAX_PAGES, dpi=DPI):
    """PNG bytes of the first pages."""
    import io

    import pypdfium2

    pdf = pypdfium2.PdfDocument(data)
    try:
        for index in range(min(len(pdf), max_pages)):
            image = pdf[index].render(scale=dpi / 72).to_pil()
            buffer = io.BytesIO()
            image.convert("L").save(buffer, format="PNG")
            yield buffer.getvalue()
    finally:
        pdf.close()


def tesseract(png, run=subprocess.run):
    """English text of one page image."""
    result = run(["tesseract", "stdin", "stdout", "-l", "eng", "--psm", "1"],
                 input=png, capture_output=True, timeout=120, check=False)
    return result.stdout.decode("utf-8", errors="replace")


def read_scan(data, ocr_page=tesseract, images=page_images):
    """Plain text of a scanned PDF, whitespace collapsed like text.extract_text."""
    pages = [ocr_page(png) for png in images(data)]
    return re.sub(r"\s+", " ", " ".join(pages)).strip()[:MAX_CHARS]


def run(store, fetcher, limit=50, preview=False, read=read_scan):
    """OCRs up to `limit` scanned syllabi. Returns counts: tried, filled, unreadable, not_pdf, missing."""
    counts = {"tried": 0, "filled": 0, "unreadable": 0, "not_pdf": 0, "missing": 0}
    db = getattr(store, "text_db", None)
    db = store.db if db is None else db
    short, untried = count_short(db)
    log.info("OCR: %d syllabi have under %d characters of text; %d not tried yet", short, MIN_CHARS, untried)
    texts = db["syllabus_text"]
    for doc in candidates(db, limit):
        no_room = text_full(store) if not preview and counts["tried"] % ROOM_CHECK_EVERY == 0 else ""
        if no_room:
            log.warning("OCR: stopped, %s", no_room)
            break
        file_id = doc["_id"]
        counts["tried"] += 1
        data, _ = file_bytes(store.pool, getattr(store.pool, "stored_files", None), fetcher, file_id)
        label = f"{','.join(doc.get('codes') or [])} {doc.get('termLabel', '')} {doc.get('section', '')}".strip()
        if data is None:
            counts["missing"] += 1
            log.info("OCR: %s %s: file not found", file_id, label)
            if not preview:
                texts.update_one({"_id": file_id}, {"$set": {"ocrMissingAt": _now()}})
            continue
        if not is_pdf(data):
            counts["not_pdf"] += 1
            if not preview:
                texts.update_one({"_id": file_id}, {"$set": {"ocr": {"at": _now(), "chars": 0, "note": "not a PDF"}}})
            continue
        try:
            text = read(data)
        except Exception as err:  # a broken PDF shouldn't stop the run
            log.warning("OCR: %s %s failed: %s", file_id, label, err)
            text = ""
        if len(text) < MIN_OCR_CHARS:
            counts["unreadable"] += 1
            log.info("OCR: %s %s: only %d characters", file_id, label, len(text))
            if not preview:
                texts.update_one({"_id": file_id}, {"$set": {"ocr": {"at": _now(), "chars": len(text)}}})
            continue
        counts["filled"] += 1
        log.info("OCR: %s %s: %d characters: %s", file_id, label, len(text), text[:160])
        if preview:
            continue
        topic = doc.get("topic")
        full = f"{topic}\n{text}" if topic and topic.lower() not in text.lower() else text
        texts.update_one({"_id": file_id}, {"$set": {"text": full, "ocr": {"at": _now(), "chars": len(text)}}})
        summary = rules.summarize(text)
        if summary and not store.has_summary(file_id):
            store.save_summary(file_id, summary, rules.PROVIDER)
    log.info("OCR: %d tried, %d filled, %d unreadable, %d not PDFs, %d files not found%s", counts["tried"],
             counts["filled"], counts["unreadable"], counts["not_pdf"], counts["missing"],
             " (preview: nothing written)" if preview else "")
    return counts


def _now():
    return datetime.now(timezone.utc)
