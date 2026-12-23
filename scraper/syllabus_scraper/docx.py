"""Word (.docx) syllabi turned into a plain web page, so the site can show them like any other syllabus.

Browsers can't display .docx, so these files used to be skipped. A .docx is a zip with the text in
word/document.xml; this keeps paragraphs, headings, line breaks and tables, and drops images and
styling. Old binary .doc files are handled in doc.py instead.
"""

import html
import io
import zipfile
import xml.etree.ElementTree as ET

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
FALLBACK = "{http://schemas.openxmlformats.org/markup-compatibility/2006}Fallback"  # a second copy of a text box


def is_docx(data):
    if not data or not data.startswith(b"PK\x03\x04"):
        return False
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            return "word/document.xml" in zf.namelist()
    except zipfile.BadZipFile:
        return False


def _nodes(node):
    for child in node:
        if child.tag != FALLBACK:
            yield child
            yield from _nodes(child)


def _blocks(parent, tag):
    """The `tag` children of `parent`, and those inside its content controls (form fields of templates)."""
    for child in parent:
        if child.tag == f"{W}sdt":
            content = child.find(f"{W}sdtContent")
            yield from _blocks(content, tag) if content is not None else ()
        elif child.tag in tag:
            yield child


def _paragraph(p):
    parts = []
    for node in _nodes(p):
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
    for tr in _blocks(tbl, {f"{W}tr"}):
        cells = []
        for tc in _blocks(tr, {f"{W}tc"}):
            text = "<br>".join(t for t in (_paragraph(p) for p in tc.iter(f"{W}p")) if t)
            cells.append(f"<td>{text}</td>")
        rows.append(f"<tr>{''.join(cells)}</tr>")
    return f"<table>{''.join(rows)}</table>"


def to_html(data, title="Syllabus"):
    """The document as a small standalone HTML page (bytes), or None if it can't be read."""
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            root = ET.fromstring(zf.read("word/document.xml"))
            headers = [ET.fromstring(zf.read(name)) for name in sorted(zf.namelist())
                       if name.startswith("word/header") and name.endswith(".xml")]
    except (zipfile.BadZipFile, KeyError, ET.ParseError):
        return None
    body = root.find(f"{W}body")
    if body is None:
        return None
    # The page header often names the course and the term. Pages can have several alike.
    top = dict.fromkeys(_paragraph(p) for header in headers for p in header.iter(f"{W}p"))
    out = [f"<p>{text}</p>" for text in top if text]
    for child in _blocks(body, {f"{W}p", f"{W}tbl"}):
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
