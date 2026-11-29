"""Word (.docx) syllabi turned into a plain web page, so the site can show them like any other syllabus.

Browsers can't display .docx, so these files used to be skipped. A .docx is a zip with the text in
word/document.xml; this keeps paragraphs, headings, line breaks and tables, and drops images and
styling. Old binary .doc files aren't handled (no reader without extra tools) and stay skipped.
"""

import html
import io
import zipfile
import xml.etree.ElementTree as ET

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


def is_docx(data):
    if not data or not data.startswith(b"PK\x03\x04"):
        return False
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            return "word/document.xml" in zf.namelist()
    except zipfile.BadZipFile:
        return False


def _paragraph(p):
    parts = []
    for node in p.iter():
        if node.tag == f"{W}t" and node.text:
            parts.append(html.escape(node.text))
        elif node.tag == f"{W}tab":
            parts.append(" ")
        elif node.tag in (f"{W}br", f"{W}cr"):
            parts.append("<br>")
    return "".join(parts).strip()


def _style(p):
    style = p.find(f"{W}pPr/{W}pStyle")
    return (style.get(f"{W}val") or "").lower() if style is not None else ""


def _table(tbl):
    rows = []
    for tr in tbl.findall(f"{W}tr"):
        cells = []
        for tc in tr.findall(f"{W}tc"):
            text = "<br>".join(t for t in (_paragraph(p) for p in tc.iter(f"{W}p")) if t)
            cells.append(f"<td>{text}</td>")
        rows.append(f"<tr>{''.join(cells)}</tr>")
    return f"<table>{''.join(rows)}</table>"


def to_html(data, title="Syllabus"):
    """The document as a small standalone HTML page (bytes), or None if it can't be read."""
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            root = ET.fromstring(zf.read("word/document.xml"))
    except (zipfile.BadZipFile, KeyError, ET.ParseError):
        return None
    body = root.find(f"{W}body")
    if body is None:
        return None
    out = []
    for child in body:
        if child.tag == f"{W}p":
            text = _paragraph(child)
            if not text:
                continue
            style = _style(child)
            if style.startswith("title") or style in ("heading1", "heading 1"):
                out.append(f"<h1>{text}</h1>")
            elif style.startswith("heading"):
                out.append(f"<h2>{text}</h2>")
            else:
                out.append(f"<p>{text}</p>")
        elif child.tag == f"{W}tbl":
            out.append(_table(child))
    if not out:
        return None
    page = (
        "<!doctype html><html><head><meta charset=\"utf-8\">"
        f"<title>{html.escape(title)}</title>"
        "<style>body{font-family:system-ui,sans-serif;max-width:52rem;margin:2rem auto;padding:0 1rem;line-height:1.5}"
        "table{border-collapse:collapse;margin:1rem 0}td{border:1px solid #bbb;padding:.3rem .5rem;vertical-align:top}"
        "</style></head><body>" + "\n".join(out) + "</body></html>"
    )
    return page.encode("utf-8")
