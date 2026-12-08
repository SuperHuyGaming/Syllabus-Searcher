"""Old Word 97-2003 (.doc) detection and text extraction.

Legacy binary .doc files use Microsoft's OLE2 Compound Binary Format (magic bytes
D0 CF 11 E0 A1 B1 1A E1). Text is extracted with the `catdoc` CLI when installed,
falling back to a lightweight pure-Python reader for the `WordDocument` stream.
Unlike .docx, .doc files are stored as their original bytes (application/msword)
so "View syllabus" downloads them directly.
"""

import logging
import os
import re
import shutil
import struct
import subprocess
import tempfile
from urllib.parse import urlsplit

log = logging.getLogger("scraper")

DOC_MAGIC = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"
DOC_CONTENT_TYPE = "application/msword"
CATDOC_TIMEOUT = 30
MIN_TEXT_CHARS = 15

_NON_WORD_EXTS = (".xls", ".xlsx", ".xlt", ".xlsm", ".ppt", ".pptx", ".pps", ".msg")
_NON_WORD_TYPES = {
    "application/vnd.ms-excel",
    "application/vnd.ms-powerpoint",
}


def is_doc(data, url="", header_content_type=None):
    """True if `data` has OLE2 magic bytes and does not look like Excel/PowerPoint."""
    if not data or not data.startswith(DOC_MAGIC):
        return False
    path = urlsplit(url or "").path.lower()
    hdr = (header_content_type or "").split(";", 1)[0].strip().lower()
    if path.endswith(_NON_WORD_EXTS) or hdr in _NON_WORD_TYPES:
        return False
    return True


def _read_chain(table, sector_size, start, get_slice):
    out = bytearray()
    seen = set()
    sec = start
    while 0 <= sec < len(table) and sec not in seen:
        seen.add(sec)
        chunk = get_slice(sec, sector_size)
        if not chunk:
            break
        out.extend(chunk)
        sec = table[sec]
    return bytes(out)


def _read_word_stream(data):
    """Extracts the raw `WordDocument` stream from an OLE2 compound file, or b'' on failure."""
    if not data or len(data) < 512 or not data.startswith(DOC_MAGIC):
        return b""
    try:
        sec_shift, mini_shift = struct.unpack_from("<HH", data, 0x1E)
        if not (9 <= sec_shift <= 16 and 1 <= mini_shift <= sec_shift):
            return b""
        sec_size = 1 << sec_shift
        mini_size = 1 << mini_shift
        dir_sec = struct.unpack_from("<i", data, 0x30)[0]
        mini_cutoff = struct.unpack_from("<I", data, 0x38)[0]
        first_mini_fat = struct.unpack_from("<i", data, 0x3C)[0]
        first_difat = struct.unpack_from("<i", data, 0x44)[0]
        num_difat = struct.unpack_from("<I", data, 0x48)[0]

        difat = [s for s in struct.unpack_from("<109i", data, 0x4C) if s >= 0]
        difat_sec = first_difat
        seen_difat = set()
        per_difat = (sec_size // 4) - 1
        for _ in range(min(num_difat, 1024)):
            if difat_sec < 0 or difat_sec in seen_difat:
                break
            seen_difat.add(difat_sec)
            off = (difat_sec + 1) * sec_size
            if off + sec_size > len(data):
                break
            entries = struct.unpack_from(f"<{sec_size // 4}i", data, off)
            difat.extend(s for s in entries[:per_difat] if s >= 0)
            difat_sec = entries[per_difat]

        fat = []
        for s in difat:
            off = (s + 1) * sec_size
            if 0 <= off and off + sec_size <= len(data):
                fat.extend(struct.unpack_from(f"<{sec_size // 4}i", data, off))

        def fat_slice(sec, sz):
            off = (sec + 1) * sz
            return data[off:off + sz] if 0 <= off < len(data) else b""

        dirs = _read_chain(fat, sec_size, dir_sec, fat_slice)
        if len(dirs) < 128:
            return b""
        mini_start = struct.unpack_from("<i", dirs, 116)[0]
        mini_len = struct.unpack_from("<I", dirs, 120)[0]

        for offset in range(0, len(dirs), 128):
            entry = dirs[offset:offset + 128]
            if len(entry) < 128:
                break
            if entry[66] != 2:  # 2 = stream
                continue
            nlen = struct.unpack_from("<H", entry, 64)[0]
            name = entry[:min(64, max(0, nlen - 2))].decode("utf-16-le", errors="ignore")
            if name != "WordDocument":
                continue
            start_sec = struct.unpack_from("<i", entry, 116)[0]
            size = struct.unpack_from("<I", entry, 120)[0]
            if size == 0:
                return b""
            if size < mini_cutoff and first_mini_fat >= 0 and mini_start >= 0:
                mini_stream = _read_chain(fat, sec_size, mini_start, fat_slice)[:mini_len]
                mini_fat_bytes = _read_chain(fat, sec_size, first_mini_fat, fat_slice)
                mini_fat = list(struct.unpack_from(f"<{len(mini_fat_bytes) // 4}i", mini_fat_bytes, 0))
                return _read_chain(
                    mini_fat, mini_size, start_sec, lambda s, sz: mini_stream[s * sz:(s + 1) * sz]
                )[:size]
            return _read_chain(fat, sec_size, start_sec, fat_slice)[:size]
    except (struct.error, ValueError):
        return b""
    return b""


def _clean_word_text(text):
    # Word field codes wrap instructions/values: \x13HYPERLINK "url"\x14visible\x15
    text = re.sub(r"\x13[^\x14\x15]*\x14", " ", text)
    text = re.sub(r"\x13[^\x15]*\x15", " ", text)
    text = re.sub(r"\r\n?|\x07|\x0b|\x0c", "\n", text)
    return re.sub(r"[\x00-\x08\x0e-\x1f\x7f]", " ", text)


def _decode_stream_slice(raw):
    if not raw:
        return ""
    if len(raw) >= 4 and raw[1::2].count(0) > len(raw) // 4:
        text = raw[:len(raw) - (len(raw) % 2)].decode("utf-16-le", errors="ignore")
    else:
        text = raw.decode("cp1252", errors="ignore")
    return _clean_word_text(text)


def _printable_runs(raw):
    """Best-effort ASCII and UTF-16LE printable text runs from a binary stream."""
    ascii_runs = [m.decode("cp1252", errors="ignore") for m in re.findall(rb"[ -~\r\n\t]{4,}", raw)]
    utf16_runs = [
        m.decode("utf-16-le", errors="ignore")
        for m in re.findall(rb"(?:[ -~\r\n\t]\x00){4,}", raw)
    ]
    return _clean_word_text("\n".join(ascii_runs + utf16_runs))


def _has_enough_text(text):
    collapsed = re.sub(r"\s+", " ", text or "").strip()
    return len(collapsed) >= MIN_TEXT_CHARS and bool(re.search(r"[A-Za-z]{2,}", collapsed))


def _extract_fallback(data):
    """Pure-Python best-effort text extraction from the OLE2 WordDocument stream."""
    ws = _read_word_stream(data)
    if not ws:
        return ""
    if len(ws) >= 0x20:
        fc_min, fc_mac = struct.unpack_from("<II", ws, 0x18)
        if 0 < fc_min < fc_mac <= len(ws):
            text = _decode_stream_slice(ws[fc_min:fc_mac])
            if _has_enough_text(text):
                return text
    text = _printable_runs(ws)
    return text if _has_enough_text(text) else ""


def _extract_with_catdoc(data, run=subprocess.run, which=shutil.which):
    """Runs `catdoc` against a temp file with a timeout; returns text or None if unavailable/failed."""
    cmd = which("catdoc")
    if not cmd:
        return None
    tmp_path = None
    try:
        with tempfile.NamedTemporaryFile(suffix=".doc", delete=False) as tmp:
            tmp.write(data)
            tmp_path = tmp.name
        res = run([cmd, "-w", tmp_path], capture_output=True, timeout=CATDOC_TIMEOUT, check=False)
        if res.returncode != 0:
            return None
        return res.stdout.decode("utf-8", errors="replace")
    except (OSError, subprocess.SubprocessError) as err:
        log.warning("catdoc failed: %s", err)
        return None
    finally:
        if tmp_path:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass


def extract_text(data, *, preserve_lines=False, run=subprocess.run, which=shutil.which):
    """Extracts text from a .doc file via `catdoc`, falling back to pure Python; '' if unreadable."""
    if not data:
        return ""
    text = _extract_with_catdoc(data, run=run, which=which)
    if not _has_enough_text(text):
        text = _extract_fallback(data)
    if not _has_enough_text(text):
        return ""
    if preserve_lines:
        lines = [
            re.sub(r"[^\S\n]+", " ", ln).strip()
            for ln in text.replace("\r\n", "\n").replace("\r", "\n").splitlines()
        ]
        return "\n".join(ln for ln in lines if ln)
    return re.sub(r"\s+", " ", text).strip()
