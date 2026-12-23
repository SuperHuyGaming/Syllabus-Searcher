"""Pulls plain text out of syllabus files so they can be searched."""

import io
import logging
import re

from bs4 import BeautifulSoup
from pypdf import PdfReader

from . import doc

# Enough for any real syllabus; keeps each search document small.
MAX_CHARS = 60_000

log = logging.getLogger("scraper")

# PDFs often have "fi" and the like as one character, which no search or rule would find.
LIGATURES = str.maketrans({"\ufb00": "ff", "\ufb01": "fi", "\ufb02": "fl", "\ufb03": "ffi", "\ufb04": "ffl",
                           "\ufb05": "st", "\ufb06": "st"})


def _page_text(page):
    try:
        return page.extract_text() or ""
    except Exception as err:  # noqa: BLE001 - the other pages are still worth having
        log.info("Couldn't read one page: %s", err)
        return ""


def _decoded(data):
    """A page's text when it is UTF-8, whatever its header says (many old pages were saved again since);
    else its bytes, for BeautifulSoup to work out."""
    try:
        return data.decode("utf-8-sig")
    except (UnicodeDecodeError, AttributeError):
        return data


def extract_text(data, content_type):
    try:
        ct = content_type or ""
        if ct.startswith("application/pdf"):
            reader = PdfReader(io.BytesIO(data))
            text = "\n".join(_page_text(page) for page in reader.pages)
        elif ct.startswith(doc.DOC_CONTENT_TYPE):
            text = doc.extract_text(data)
        else:
            soup = BeautifulSoup(_decoded(data), "html.parser")
            for tag in soup(["script", "style"]):
                tag.decompose()
            text = soup.get_text(" ")
    except Exception as err:  # broken or encrypted files shouldn't stop the scrape
        log.warning("Couldn't read text: %s", err)
        return ""
    return re.sub(r"\s+", " ", text.translate(LIGATURES)).strip()[:MAX_CHARS]
