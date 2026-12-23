import struct
import subprocess

from bson import ObjectId

from syllabus_scraper import discover, doc, listings, pool as pool_module, search, topics
from syllabus_scraper.parse import Row, Term
from syllabus_scraper.pool import Pool, R2Member
from syllabus_scraper.store import Store, detect_content_type
from syllabus_scraper.text import extract_text
from tests.test_pool import FakeMember
from tests.test_r2_pool import FakeCollection, FakeS3Client


def make_ole_doc(text, *, encoding="cp1252", use_fib=True, stream_name="WordDocument"):
    """Builds a minimal valid OLE2 Compound Binary File (.doc) for tests."""
    encoded = text.encode(encoding)
    if use_fib:
        fib = bytearray(512)
        struct.pack_into("<II", fib, 0x18, 512, 512 + len(encoded))
        ws = bytes(fib) + encoded
    else:
        ws = encoded
    # Pad stream to >= 4096 bytes so it sits in regular FAT sectors.
    padded_len = max(4096, ((len(ws) + 511) // 512) * 512)
    stream_bytes = ws.ljust(padded_len, b"\x00")
    n_secs = padded_len // 512

    header = bytearray(512)
    header[0:8] = doc.DOC_MAGIC
    struct.pack_into("<HHH", header, 0x18, 0x003E, 0x0003, 0xFFFE)
    struct.pack_into("<HH", header, 0x1E, 9, 6)
    struct.pack_into("<Ii", header, 0x2C, 1, 1)  # 1 FAT sector, dir at sector 1
    struct.pack_into("<Ii", header, 0x38, 4096, -2)  # mini cutoff, no miniFAT
    struct.pack_into("<iI", header, 0x44, -2, 0)  # no DIFAT sectors
    struct.pack_into("<109i", header, 0x4C, 0, *([-1] * 108))

    fat = [-1] * 128
    fat[0] = -3  # FATSECT
    fat[1] = -2  # directory sector
    for i in range(n_secs):
        fat[2 + i] = (2 + i + 1) if i + 1 < n_secs else -2
    fat_sec = struct.pack("<128i", *fat)

    dirs = bytearray(512)

    def put_dir(idx, name, obj_type, start_sec, size, child=-1):
        off = idx * 128
        raw_name = (name + "\x00").encode("utf-16-le")
        dirs[off:off + len(raw_name)] = raw_name
        struct.pack_into("<H", dirs, off + 64, len(raw_name))
        dirs[off + 66] = obj_type
        dirs[off + 67] = 1  # black node
        struct.pack_into("<iii", dirs, off + 68, -1, -1, child)
        struct.pack_into("<iI", dirs, off + 116, start_sec, size)

    put_dir(0, "Root Entry", 5, -2, 0, child=1)
    put_dir(1, stream_name, 2, 2, len(ws))

    return bytes(header) + fat_sec + bytes(dirs) + stream_bytes


SAMPLE_TEXT = (
    "GGS 650: Introduction to GIS Programming\r"
    "Fall 2025 · Section 001\r"
    "Instructor: Dr. Chaowei Yang\r"
    "Grading: Homework 40%, Exams 60%. Office hours: Tue 2-4pm. Attendance required."
)


def test_detect_content_type_identifies_ole_doc_and_msword_header():
    ole = make_ole_doc(SAMPLE_TEXT)
    assert doc.is_doc(ole)
    assert detect_content_type(ole, "https://science.gmu.edu/media/ggs-650cyangfa25doc") == "application/msword"
    assert detect_content_type(b"{\\rtf1 GGS 650 syllabus}", "https://x.edu/s.doc", header_content_type="application/msword") == "application/msword"

    # HTML error page or Excel OLE2 must not be misdetected as Word.
    assert detect_content_type(b"<html><body>Not found</body></html>", "https://x.edu/s.doc", header_content_type="application/msword") == "text/html; charset=utf-8"
    assert not doc.is_doc(ole, "https://x.edu/grades.xls")
    assert detect_content_type(ole, "https://x.edu/grades.xls") is None
    assert not doc.is_doc(b"%PDF-1.4")


def test_catdoc_used_when_installed_and_falls_back_on_failure(monkeypatch):
    ole = make_ole_doc(SAMPLE_TEXT)
    calls = []

    def fake_run(cmd, **kwargs):
        calls.append((cmd, kwargs))
        with open(cmd[-1], "rb") as f:
            assert f.read() == ole
        return subprocess.CompletedProcess(cmd, 0, stdout=b"GGS 650 Syllabus from catdoc. Grading 50%.")

    extracted = doc.extract_text(ole, run=fake_run, which=lambda _: "/usr/bin/catdoc")
    assert extracted == "GGS 650 Syllabus from catdoc. Grading 50%."
    assert calls[0][0][0] == "/usr/bin/catdoc"
    assert calls[0][1]["timeout"] == doc.CATDOC_TIMEOUT

    # Timeout or non-zero exit falls back to pure-Python WordDocument extractor.
    def timeout_run(cmd, **kwargs):
        raise subprocess.TimeoutExpired(cmd, 30)

    fallback = doc.extract_text(ole, run=timeout_run, which=lambda _: "/usr/bin/catdoc")
    assert "GGS 650: Introduction to GIS Programming" in fallback
    assert "Grading: Homework 40%" in fallback


def test_pure_python_fallback_handles_cp1252_utf16_and_unreadable():
    cp1252_doc = make_ole_doc(SAMPLE_TEXT, encoding="cp1252")
    text = extract_text(cp1252_doc, "application/msword")
    assert "GGS 650" in text and "Attendance required" in text

    utf16_doc = make_ole_doc(SAMPLE_TEXT, encoding="utf-16-le")
    text_u16 = doc.extract_text(utf16_doc, which=lambda _: None)
    assert "GGS 650" in text_u16 and "Chaowei Yang" in text_u16

    # Preserves line breaks for topic heading detection.
    raw = topics.extract_raw_text(cp1252_doc, "application/msword")
    assert "\n" in raw

    # Non-Word OLE2 stream (e.g. Excel Workbook) or corrupt bytes -> "".
    xls_ole = make_ole_doc("Sheet1 Budget Numbers 12345", stream_name="Workbook")
    assert doc.extract_text(xls_ole, which=lambda _: None) == ""
    assert extract_text(doc.DOC_MAGIC + b"\x00" * 64, "application/msword") == ""


def test_listings_saves_original_doc_bytes_with_msword_content_type(monkeypatch):
    ole = make_ole_doc(SAMPLE_TEXT)

    class FakeStore:
        def __init__(self):
            self.saved = {}
            self.offerings = []
            self.texts = {}
            self.summaries = {}

        def is_curated(self, url):
            return False

        def file_for(self, url):
            return None

        def course_offerings(self, code):
            return []

        def content_type(self, data, url):
            return detect_content_type(data, url)

        def save_file(self, data, url, content_type):
            self.saved[url] = (data, content_type)
            return "f" * 24

        def course_title(self, code):
            return "Intro to GIS Programming"

        def save_offering(self, dept, code, row, file_id, content_type, url):
            self.offerings.append((dept, code, file_id, content_type, url))

        def save_text(self, file_id, text_doc):
            self.texts[file_id] = text_doc

        def save_summary(self, file_id, summary, provider):
            self.summaries[file_id] = (provider, summary)

    url = "https://science.gmu.edu/media/ggs-650cyangfa25doc"
    monkeypatch.setattr(listings.sources, "fetch_file", lambda f, href, ts=None: (ole, href))
    monkeypatch.setattr(doc, "catdoc_available", lambda: False, raising=False)

    store = FakeStore()
    row = Row(codes=["GGS650"], section="001", title="", instructors=["Yang, Chaowei"],
              href=url, term=Term("Fall", 2025), source="gmu-cos")
    assert listings.save_one(store, None, listings.Listed(row)) == "saved"

    saved_bytes, saved_ct = store.saved[url]
    assert saved_bytes == ole
    assert saved_ct == "application/msword"
    assert store.offerings[0][3] == "application/msword"
    assert "GGS 650" in store.texts["f" * 24]["text"]


def test_store_appends_doc_extension_for_media_urls_and_r2_keys():
    s3 = FakeS3Client()
    index, usage = FakeCollection(), FakeCollection()
    r2 = R2Member(
        endpoint="https://acct.r2.cloudflarestorage.com",
        access_key="ak",
        secret_key="sk",
        bucket="syllabi-r2",
        public_url="https://files.bentruong.dev/",
        index=index,
        usage=usage,
        client=s3,
    )
    store = Store.__new__(Store)
    store.pool = Pool([r2, FakeMember("1", 100, 50)], stored_files=index)

    ole = make_ole_doc(SAMPLE_TEXT)
    fid = store.save_file(ole, "https://science.gmu.edu/media/bmed-603-syllabus", "application/msword")
    record = index.docs[ObjectId(fid)]
    assert record["filename"] == "bmed-603-syllabus.doc"
    assert record["link"] == f"https://files.bentruong.dev/{fid}.doc"
    assert s3.objects[("syllabi-r2", f"{fid}.doc")] == (ole, "application/msword")
    assert pool_module._r2_extension("bmed-603-syllabus", {"contentType": "application/msword"}) == "doc"


def test_search_and_discover_accept_doc():
    ole = make_ole_doc(SAMPLE_TEXT)
    assert search.detect_file_type(ole, "https://cs.gmu.edu/ggs650.doc") == "application/msword"
    verified = search.verify_syllabus(ole, "https://cs.gmu.edu/ggs650.doc", "GGS650")
    assert verified is not None
    ct, text, _ = verified
    assert ct == "application/msword"
    assert "GGS 650" in text

    assert discover.wanted("https://mason.gmu.edu/~prof/ggs650_syllabus.doc")

    class Fetcher:
        def get(self, url, retries=3):
            return type("Res", (), {"content": ole, "url": url, "headers": {"Content-Type": "application/msword"}})()

    _, row = discover.classify(Fetcher(), "https://mason.gmu.edu/~prof/ggs650_syllabus.doc", None, lambda c: c == "GGS650")
    assert row is not None and row.codes == ["GGS650"] and row.term == Term("Fall", 2025)
