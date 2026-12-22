"""Pulls plain text out of syllabus files so they can be searched."""

import io
import logging
import re

from bs4 import BeautifulSoup
from pypdf import PdfReader

from . import doc

# Read from each file: enough for any real syllabus. Summaries, text hashes and checks use all of it.
MAX_CHARS = 60_000
# Kept in MongoDB for search ("syllabus_text"): the free cluster fills up otherwise. Never under
# 6,000, which names.py and store.py read to find the instructor.
STORED_CHARS = 12_000

log = logging.getLogger("scraper")


def stored_text(text, topic=""):
    """The part of a syllabus's text to keep for search: its first STORED_CHARS characters, cut
    between words, with the special-topics `topic` on a line of its own in front when that part
    doesn't name it."""
    kept = _clip((text or "").strip())
    if topic and topic.lower() not in kept.lower():
        kept = _clip(f"{topic}\n{text or ''}".strip())
    return kept


def _clip(text):
    if len(text) <= STORED_CHARS:
        return text
    kept = text[:STORED_CHARS]
    if not text[STORED_CHARS].isspace():
        kept = kept.rsplit(" ", 1)[0]
    return kept.rstrip()


def extract_text(data, content_type):
    try:
        ct = content_type or ""
        if ct.startswith("application/pdf"):
            reader = PdfReader(io.BytesIO(data))
            text = "\n".join(page.extract_text() or "" for page in reader.pages)
        elif ct.startswith(doc.DOC_CONTENT_TYPE):
            text = doc.extract_text(data)
        else:
            soup = BeautifulSoup(data, "html.parser")
            for tag in soup(["script", "style"]):
                tag.decompose()
            text = soup.get_text(" ")
    except Exception as err:  # broken or encrypted files shouldn't stop the scrape
        log.warning("Couldn't read text: %s", err)
        return ""
    return re.sub(r"\s+", " ", text).strip()[:MAX_CHARS]
