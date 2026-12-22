"""Read-only size report for the cluster that holds the search text (scrape.py --text-sizes): what
each database and collection takes, how long the saved texts are, and what keeping only the first
N characters of each would save. Writes nothing, and prints only names and numbers: the workflow's
logs are public."""

import hashlib

from .pool import MB

CAPS = (6_000, 10_000, 12_000, 15_000, 20_000)
SYSTEM_DBS = ("admin", "local", "config")


def text_lengths(texts):
    """Counts and sizes of an iterable of texts, read one at a time."""
    result = {"count": 0, "bytes": 0, "duplicates": 0, "over": dict.fromkeys(CAPS, 0), "capped": dict.fromkeys(CAPS, 0)}
    seen = set()
    for text in texts:
        text = text or ""
        size = len(text.encode("utf-8"))
        result["count"] += 1
        result["bytes"] += size
        for cap in CAPS:
            over = len(text) > cap
            result["over"][cap] += over
            result["capped"][cap] += len(text[:cap].encode("utf-8")) if over else size
        if text:
            digest = hashlib.sha256(text.encode("utf-8")).digest()
            result["duplicates"] += digest in seen
            seen.add(digest)
    return result


def report(client):
    """The report's lines, for every database on the cluster."""
    lines = []
    for name in client.list_database_names():
        if name in SYSTEM_DBS:
            continue
        db = client[name]
        stats = db.command("dbStats")
        lines.append(f"{name}: {stats.get('dataSize', 0) / MB:.1f} MB data, {stats.get('indexSize', 0) / MB:.1f} MB indexes")
        collections = db.list_collection_names()
        for collection in sorted(collections):
            try:
                c = db.command("collStats", collection)
            except Exception as err:  # noqa: BLE001 - views and system collections may not allow it
                lines.append(f"  {collection}: can't be measured ({type(err).__name__})")
                continue
            lines.append(f"  {collection}: {c.get('count', 0)} documents, {c.get('size', 0) / MB:.1f} MB data, "
                         f"{c.get('totalIndexSize', 0) / MB:.1f} MB indexes")
        if "syllabus_text" not in collections:
            continue
        sizes = text_lengths(doc.get("text") for doc in db["syllabus_text"].find({}, {"text": 1}))
        count = sizes["count"] or 1
        lines.append(f"  saved texts: {sizes['count']}, {sizes['bytes'] / MB:.1f} MB, "
                     f"{sizes['duplicates']} exact duplicates")
        for cap in CAPS:
            lines.append(f"    cap {cap}: {sizes['over'][cap]} longer ({100 * sizes['over'][cap] / count:.0f}%), "
                         f"{sizes['capped'][cap] / MB:.1f} MB of text if every row were cut")
    return lines
