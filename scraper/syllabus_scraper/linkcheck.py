"""Checks link-only syllabi for broken URLs without deleting anything automatically.

Records results in MongoDB (`link_checks`: {_id: url, status, checkedAt, failures}) and,
after 2 consecutive failures, marks the corresponding DynamoDB offering(s) with
`brokenLink = True` so the admin page can review them.
"""

import logging
import time
from collections import defaultdict
from datetime import datetime, timezone

import requests
from boto3.dynamodb.conditions import Attr, Key

log = logging.getLogger("scraper")

FAILURE_THRESHOLD = 2
_HEAD_RETRY_STATUSES = {400, 403, 405, 501}


def is_broken_status(status):
    """True when an HTTP status represents an unreachable or error response."""
    # 403/429/503 mostly mean the server blocks bots, rate-limits us or is busy, not that the page is gone.
    return status is None or status == 0 or (status >= 400 and status not in (401, 403, 429, 503))


def check_url(session, url, timeout=(10, 15)):
    """HEAD-checks `url` and falls back to a streamed GET if HEAD is rejected or fails.

    Returns the integer HTTP status code, or 0 if the request failed at the network level.
    """
    try:
        res = session.head(url, allow_redirects=True, timeout=timeout)
        status = int(res.status_code)
        res.close()
        if status not in _HEAD_RETRY_STATUSES and (status < 500 or status == 503):
            return status
    except requests.RequestException:
        pass

    try:
        res = session.get(url, allow_redirects=True, timeout=timeout, stream=True)
        status = int(res.status_code)
        res.close()
        return status
    except requests.RequestException:
        return 0


def select_links(db, limit):
    """Picks up to `limit` link-only URLs, prioritizing never-checked and oldest-checked first."""
    if limit <= 0:
        return []
    by_url = defaultdict(list)
    for doc in db["stored_files"].find(
        {"link": {"$exists": True}, "storage": {"$exists": False}},
        {"_id": 1, "link": 1},
    ):
        url = doc.get("link")
        if url:
            by_url[url].append(str(doc["_id"]))
    if not by_url:
        return []

    checked_at = {}
    for doc in db["link_checks"].find({"_id": {"$in": list(by_url)}}, {"checkedAt": 1}):
        checked_at[doc["_id"]] = doc.get("checkedAt") or ""

    ordered = sorted(by_url.items(), key=lambda item: (checked_at.get(item[0], ""), item[0]))
    return ordered[:limit]


def _offerings_for_file(table, text_db, file_id):
    codes = []
    if text_db is not None:
        doc = text_db["syllabus_text"].find_one({"_id": file_id}, {"codes": 1})
        codes = list((doc or {}).get("codes") or [])

    found = []
    if codes:
        for code in codes:
            kwargs = {"KeyConditionExpression": Key("PK").eq(f"COURSE#{code}") & Key("SK").begins_with("TERM#")}
            while True:
                page = table.query(**kwargs)
                found.extend(item for item in page.get("Items", []) if item.get("fileId") == file_id)
                if "LastEvaluatedKey" not in page:
                    break
                kwargs["ExclusiveStartKey"] = page["LastEvaluatedKey"]
    # No full-table scan fallback: a file without known course codes is just not flagged.
    return found


def mark_offerings(table, text_db, file_ids, *, broken, status, checked_at):
    """Marks or clears `brokenLink` on DynamoDB offerings for `file_ids`."""
    if table is None:
        return 0
    updated = 0
    for file_id in file_ids:
        for item in _offerings_for_file(table, text_db, file_id):
            key = {"PK": item["PK"], "SK": item["SK"]}
            if broken:
                table.update_item(
                    Key=key,
                    UpdateExpression="SET brokenLink = :t, brokenLinkStatus = :s, brokenLinkCheckedAt = :c",
                    ExpressionAttributeValues={":t": True, ":s": int(status), ":c": checked_at},
                )
                updated += 1
            elif item.get("brokenLink"):
                table.update_item(
                    Key=key,
                    UpdateExpression="REMOVE brokenLink, brokenLinkStatus, brokenLinkCheckedAt",
                )
                updated += 1
    return updated


def run(store, fetcher, limit, *, now=None, sleep=time.sleep):
    """Checks up to `limit` link-only syllabi with polite delays."""
    limit = int(limit or 0)
    if limit <= 0:
        return {"checked": 0, "ok": 0, "broken": 0, "marked": 0}

    links = select_links(store.db, limit)
    delay = max(0.0, float(getattr(fetcher, "delay", 1.0) or 0.0))
    now_fn = now or (lambda: datetime.now(timezone.utc))

    stats = {"checked": 0, "ok": 0, "broken": 0, "marked": 0}
    for i, (url, file_ids) in enumerate(links):
        if i > 0 and delay > 0:
            sleep(delay)
        robots = getattr(fetcher, "robots", None)
        if robots and not robots.allowed(url):
            status = 403  # not ours to ask; recorded, so that the other links get their turn
        else:
            if robots:
                robots.wait(url)
            status = check_url(fetcher.session, url)
        broken = is_broken_status(status)
        prev = store.db["link_checks"].find_one({"_id": url}) or {}
        prev_failures = int(prev.get("failures", 0) or 0)
        failures = prev_failures + 1 if broken else 0
        checked_at = now_fn().isoformat()

        store.db["link_checks"].replace_one(
            {"_id": url},
            {"_id": url, "status": int(status), "checkedAt": checked_at, "failures": failures},
            upsert=True,
        )

        stats["checked"] += 1
        if broken:
            stats["broken"] += 1
            if failures >= FAILURE_THRESHOLD:
                stats["marked"] += mark_offerings(
                    store.table,
                    getattr(store, "text_db", store.db),
                    file_ids,
                    broken=True,
                    status=status,
                    checked_at=checked_at,
                )
        else:
            stats["ok"] += 1
            if prev_failures >= FAILURE_THRESHOLD:
                mark_offerings(
                    store.table,
                    getattr(store, "text_db", store.db),
                    file_ids,
                    broken=False,
                    status=status,
                    checked_at=checked_at,
                )

    log.info(
        "Link check: %d checked, %d ok, %d broken, %d offering(s) marked",
        stats["checked"],
        stats["ok"],
        stats["broken"],
        stats["marked"],
    )
    return stats
