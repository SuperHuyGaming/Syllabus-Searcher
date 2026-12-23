from datetime import datetime, timezone
from unittest.mock import MagicMock

import requests

from syllabus_scraper import linkcheck


class FakeCursor(list):
    pass


class FakeCollection:
    def __init__(self, docs=None):
        self.docs = list(docs or [])

    def _match(self, doc, query):
        for k, v in query.items():
            if isinstance(v, dict):
                if "$exists" in v:
                    exists = k in doc
                    if exists != v["$exists"]:
                        return False
                if "$in" in v:
                    if doc.get(k) not in v["$in"]:
                        return False
            elif doc.get(k) != v:
                return False
        return True

    def find(self, query=None, projection=None):
        query = query or {}
        return FakeCursor(d for d in self.docs if self._match(d, query))

    def find_one(self, query, projection=None):
        for d in self.docs:
            if self._match(d, query):
                return d
        return None

    def replace_one(self, filt, doc, upsert=False):
        for i, d in enumerate(self.docs):
            if self._match(d, filt):
                self.docs[i] = dict(doc)
                return
        if upsert:
            self.docs.append(dict(doc))


class FakeDb:
    def __init__(self, stored_files=None, link_checks=None, syllabus_text=None):
        self.cols = {
            "stored_files": FakeCollection(stored_files),
            "link_checks": FakeCollection(link_checks),
            "syllabus_text": FakeCollection(syllabus_text),
        }

    def __getitem__(self, name):
        return self.cols.setdefault(name, FakeCollection())


class FakeTable:
    def __init__(self, items):
        self.items = list(items)
        self.updates = []

    def query(self, **kwargs):
        return {"Items": list(self.items)}

    def scan(self, **kwargs):
        return {"Items": list(self.items)}

    def update_item(self, Key, UpdateExpression, ExpressionAttributeValues=None):
        self.updates.append((Key, UpdateExpression, ExpressionAttributeValues))
        for item in self.items:
            if item["PK"] == Key["PK"] and item["SK"] == Key["SK"]:
                if UpdateExpression.startswith("SET"):
                    item["brokenLink"] = True
                    item["brokenLinkStatus"] = ExpressionAttributeValues[":s"]
                elif UpdateExpression.startswith("REMOVE"):
                    item.pop("brokenLink", None)
                    item.pop("brokenLinkStatus", None)


class FakeStore:
    def __init__(self, db, table):
        self.db = db
        self.text_db = db
        self.table = table


def test_check_url_head_then_get_fallback():
    session = MagicMock()
    head_res = MagicMock(status_code=405)
    get_res = MagicMock(status_code=200)
    session.head.return_value = head_res
    session.get.return_value = get_res

    assert linkcheck.check_url(session, "https://gmu.edu/s.pdf") == 200
    session.head.assert_called_once()
    session.get.assert_called_once()

    session.reset_mock()
    session.head.side_effect = requests.Timeout("timed out")
    session.get.side_effect = requests.ConnectionError("refused")
    assert linkcheck.check_url(session, "https://gmu.edu/down.pdf") == 0


def test_run_marks_offering_only_after_two_consecutive_failures_and_clears_on_recovery():
    db = FakeDb(
        stored_files=[
            {"_id": "f1", "link": "https://gmu.edu/broken.pdf"},
            {"_id": "f2", "link": "https://r2.example/copy.pdf", "storage": "r2"},
        ],
        syllabus_text=[{"_id": "f1", "codes": ["CS310"]}],
    )
    table = FakeTable([{"PK": "COURSE#CS310", "SK": "TERM#2026-3#SEC#001#f1", "fileId": "f1"}])
    store = FakeStore(db, table)

    session = MagicMock()
    session.head.return_value = MagicMock(status_code=404)
    fetcher = MagicMock(session=session, delay=0.5)
    sleeps = []
    ts = lambda: datetime(2026, 12, 9, 12, 0, tzinfo=timezone.utc)

    # First failure: recorded in link_checks, offering NOT marked yet
    res1 = linkcheck.run(store, fetcher, limit=10, now=ts, sleep=sleeps.append)
    assert res1 == {"checked": 1, "ok": 0, "broken": 1, "marked": 0}
    check_doc = db["link_checks"].find_one({"_id": "https://gmu.edu/broken.pdf"})
    assert check_doc["status"] == 404
    assert check_doc["failures"] == 1
    assert "brokenLink" not in table.items[0]

    # Second consecutive failure: offering IS marked
    res2 = linkcheck.run(store, fetcher, limit=10, now=ts, sleep=sleeps.append)
    assert res2 == {"checked": 1, "ok": 0, "broken": 1, "marked": 1}
    check_doc = db["link_checks"].find_one({"_id": "https://gmu.edu/broken.pdf"})
    assert check_doc["failures"] == 2
    assert table.items[0]["brokenLink"] is True
    assert table.items[0]["brokenLinkStatus"] == 404

    # Recovery: status 200 resets failures and removes brokenLink
    session.head.return_value = MagicMock(status_code=200)
    res3 = linkcheck.run(store, fetcher, limit=10, now=ts, sleep=sleeps.append)
    assert res3 == {"checked": 1, "ok": 1, "broken": 0, "marked": 0}
    check_doc = db["link_checks"].find_one({"_id": "https://gmu.edu/broken.pdf"})
    assert check_doc["failures"] == 0
    assert "brokenLink" not in table.items[0]


def test_a_busy_site_is_not_a_broken_link_and_is_asked_once():
    class Session:
        asked = []

        def head(self, url, **kwargs):
            self.asked.append("HEAD")
            return type("Res", (), {"status_code": 503, "close": lambda self: None})()

    assert linkcheck.check_url(Session(), "https://x.edu/a.pdf") == 503
    assert Session.asked == ["HEAD"]
    assert not linkcheck.is_broken_status(503) and linkcheck.is_broken_status(500)
