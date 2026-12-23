import io

from datetime import datetime, timezone
from bson import ObjectId

from syllabus_scraper import ocr

SCAN_TEXT = ("CS 101 Introduction Syllabus Fall 2024. Grading: exams 50%, projects 50%. Office hours: Mon 2-4. "
             "Attendance is expected. Late work loses 10% a day. ") * 6


class Collection:
    """Just enough of a pymongo collection for ocr.run."""

    def __init__(self, docs):
        self.docs = {d["_id"]: d for d in docs}

    def _short(self, doc):
        return len(doc.get("text") or "") < ocr.MIN_CHARS

    def find(self, query, projection=None):
        docs = [d for d in self.docs.values() if self._short(d) and "ocr" not in d
                and not d.get("ocrMissingAt", datetime.min.replace(tzinfo=timezone.utc)) > query["ocrMissingAt"]["$not"]["$gt"]]
        return Cursor(docs)

    def count_documents(self, query):
        docs = [d for d in self.docs.values() if self._short(d)]
        if "ocr" in query:
            docs = [d for d in docs if "ocr" not in d]
        return len(docs)

    def update_one(self, flt, update):
        self.docs[flt["_id"]].update(update["$set"])

    def find_one(self, flt, projection=None):
        return self.docs.get(flt["_id"])


class Cursor(list):
    def sort(self, key, direction):
        return Cursor(sorted(self, key=lambda d: d.get(key, ""), reverse=direction < 0))

    def limit(self, n):
        return Cursor(self[:n])


class Pool:
    def __init__(self, files, links=None):
        self.files = files
        self.stored_files = Collection(links or [])

    def open(self, file_id):
        if file_id not in self.files:
            return None
        stream = io.BytesIO(self.files[file_id])
        stream.metadata = {"contentType": "application/pdf"}
        return stream


class Store:
    def __init__(self, docs, files, links=None, summarized=()):
        self.db = {"syllabus_text": Collection(docs)}
        self.pool = Pool(files, links)
        self.summarized = set(summarized)
        self.saved = {}

    def has_summary(self, file_id):
        return file_id in self.summarized

    def save_summary(self, file_id, summary, provider):
        self.saved[file_id] = provider


class Res:
    def __init__(self, content):
        self.content = content


class Fetcher:
    def __init__(self, pages):
        self.pages = pages

    def get(self, url, retries=3):
        return Res(self.pages[url]) if url in self.pages else None


def test_fills_scanned_text_marks_every_attempt_and_keeps_existing_summaries():
    scan, blank, done, ai, linked = (str(ObjectId()) for _ in range(5))
    docs = [
        {"_id": scan, "codes": ["CS101"], "termKey": "2024-3", "text": ""},
        {"_id": blank, "codes": ["CS102"], "termKey": "2024-1", "text": "Page 1"},
        {"_id": done, "codes": ["CS103"], "termKey": "2024-3", "text": "x" * 5000},
        {"_id": ai, "codes": ["CS104"], "termKey": "2023-3", "text": ""},
        {"_id": linked, "codes": ["CS105"], "termKey": "2023-1", "text": "", "topic": "Robotics"},
    ]
    files = {scan: b"%PDF-scan", blank: b"%PDF-blank", ai: b"%PDF-ai"}
    links = [{"_id": ObjectId(linked), "link": "https://x.gmu.edu/a.pdf"}]
    store = Store(docs, files, links, summarized={ai})
    fetcher = Fetcher({"https://x.gmu.edu/a.pdf": b"%PDF-link"})
    read = lambda data: "" if data == b"%PDF-blank" else SCAN_TEXT.strip()

    counts = ocr.run(store, fetcher, limit=10, read=read)
    texts = store.db["syllabus_text"].docs
    assert counts == {"tried": 4, "filled": 3, "unreadable": 1, "not_pdf": 0, "missing": 0}
    assert texts[scan]["text"].startswith("CS 101") and texts[scan]["ocr"]["chars"] > 500
    assert texts[blank]["text"] == "Page 1" and texts[blank]["ocr"]["chars"] == 0  # not tried again
    assert texts[linked]["text"].startswith("Robotics\nCS 101")  # the topic stays searchable
    assert "ocr" not in texts[done]
    assert set(store.saved) == {scan, linked}  # the AI summary of `ai` is kept
    assert ocr.run(store, fetcher, limit=10, read=read)["tried"] == 0


def test_preview_writes_nothing_and_missing_files_are_retried():
    scan, gone, html = (str(ObjectId()) for _ in range(3))
    docs = [{"_id": scan, "text": ""}, {"_id": gone, "text": ""}, {"_id": html, "text": ""}]
    store = Store(docs, {scan: b"%PDF-scan", html: b"<html>"})
    counts = ocr.run(store, Fetcher({}), limit=10, preview=True, read=lambda data: SCAN_TEXT)
    assert counts == {"tried": 3, "filled": 1, "unreadable": 0, "not_pdf": 1, "missing": 1}
    assert all("ocr" not in d and d["text"] == "" for d in store.db["syllabus_text"].docs.values())
    assert store.saved == {}


def test_read_scan_joins_pages_and_collapses_whitespace():
    pages = iter([" Grading:\n\n exams ", "50%\tfinal "])
    text = ocr.read_scan(b"%PDF", ocr_page=lambda png: next(pages), images=lambda data: [b"1", b"2"])
    assert text == "Grading: exams 50% final"


def test_page_images_renders_a_real_pdf():
    import pypdfium2

    pdf = pypdfium2.PdfDocument.new()
    pdf.new_page(612, 792)
    pdf.new_page(612, 792)
    buffer = io.BytesIO()
    pdf.save(buffer)
    images = list(ocr.page_images(buffer.getvalue(), max_pages=1, dpi=50))
    assert len(images) == 1 and images[0][:8] == b"\x89PNG\r\n\x1a\n"


def test_a_file_that_does_not_open_gives_the_next_one_its_turn():
    gone, scan = str(ObjectId()), str(ObjectId())
    store = Store([{"_id": gone, "termKey": "2025-1", "text": ""}, {"_id": scan, "termKey": "2005-1", "text": ""}],
                  {scan: b"%PDF-scan"})
    read = lambda data: SCAN_TEXT.strip()
    assert ocr.run(store, Fetcher({}), limit=1, read=read)["missing"] == 1
    assert ocr.run(store, Fetcher({}), limit=1, read=read)["filled"] == 1
