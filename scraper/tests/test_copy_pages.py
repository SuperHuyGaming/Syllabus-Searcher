from bson import ObjectId

from syllabus_scraper import sources
from syllabus_scraper.store import Store


class Cursor(list):
    def limit(self, n):
        return Cursor(self[:n])


class Links:
    def __init__(self, docs):
        self.docs = docs

    def find(self, query, projection=None):
        tried_after = query["copyTriedAt"]["$not"]["$gt"]
        link, html_only = query["link"], "metadata.contentType" in query
        return Cursor(d for d in self.docs if "storage" not in d
                      and (not html_only or d["metadata"]["contentType"].startswith("text/html"))
                      and ("$not" not in link or not link["$not"].search(d["link"]))
                      and ("$regex" not in link or link["$regex"].search(d["link"]))
                      and not (d.get("copyTriedAt") and d["copyTriedAt"] > tried_after))

    def update_one(self, query, update):
        doc = next(d for d in self.docs if d["_id"] == query["_id"])
        doc.update(update.get("$set", {}))


class Texts:
    def __init__(self, codes):
        self.codes = codes

    def find_one(self, query, projection=None):
        return {"codes": self.codes[query["_id"]]} if query["_id"] in self.codes else None


class FakePool:
    def __init__(self, docs):
        self.stored_files, self.copies = Links(docs), {}

    def copy_linked(self, file_id, data, filename, metadata):
        self.copies[file_id] = data
        return True


def test_copies_live_pages_that_still_name_their_course(monkeypatch):
    live, moved, pdf = ObjectId(), ObjectId(), ObjectId()
    docs = [
        {"_id": live, "link": "https://cs.gmu.edu/~p/cs310.html", "filename": "cs310.html", "metadata": {"contentType": "text/html"}},
        {"_id": moved, "link": "https://cs.gmu.edu/~q/cs321.html", "filename": "cs321.html", "metadata": {"contentType": "text/html"}},
        {"_id": pdf, "link": "https://x.net/a.pdf", "filename": "a.pdf", "metadata": {"contentType": "application/pdf"}},
    ]
    pages = {
        "https://cs.gmu.edu/~p/cs310.html": b"<html><body>CS 310 Data Structures syllabus</body></html>",
        "https://cs.gmu.edu/~q/cs321.html": b"<html><body>Welcome to the department</body></html>",
    }
    monkeypatch.setattr(sources, "fetch_file", lambda fetcher, url, timestamp=None: (pages.get(url), url))
    store = Store.__new__(Store)
    store.pool = FakePool(docs)
    store.db = {"syllabus_text": Texts({str(live): ["CS310"], str(moved): ["CS321"]})}

    assert store.copy_linked_pages(fetcher=None) == 1
    assert list(store.pool.copies) == [str(live)]


def test_pages_that_cannot_be_copied_do_not_keep_others_waiting(monkeypatch):
    archived, gone, live = ObjectId(), ObjectId(), ObjectId()
    urls = {archived: "https://web.archive.org/web/2010id_/https://x.edu/cs100.html",
            gone: "https://x.edu/cs200.html", live: "https://x.edu/cs310.html"}
    docs = [{"_id": key, "link": url, "filename": "a.html", "metadata": {"contentType": "text/html"}}
            for key, url in urls.items()]
    page = b"<html><body>CS 310 Data Structures syllabus</body></html>"
    asked = []

    def fetch_file(fetcher, url, timestamp=None):
        asked.append(url)
        return (page if url == urls[live] else None), url

    monkeypatch.setattr(sources, "fetch_file", fetch_file)
    store = Store.__new__(Store)
    store.pool = FakePool(docs)
    store.db = {"syllabus_text": Texts({str(key): ["CS310"] for key in urls})}

    assert store.copy_linked_pages(fetcher=None, limit=1) == 0
    assert store.copy_linked_pages(fetcher=None, limit=1) == 1
    assert asked == [urls[gone], urls[live]]


def test_files_the_site_cannot_link_to_are_copied(monkeypatch):
    plain, sharp, fine, page = ObjectId(), ObjectId(), ObjectId(), ObjectId()
    pdf = {"contentType": "application/pdf"}
    docs = [
        {"_id": plain, "link": "http://binf.gmu.edu/Syllabi/BINF402.pdf", "filename": "BINF402.pdf", "metadata": pdf},
        {"_id": sharp, "link": "https://mason.gmu.edu/~p/Syllabus #1.pdf", "filename": "s.pdf", "metadata": pdf},
        {"_id": fine, "link": "https://mason.gmu.edu/~p/cs310.pdf", "filename": "cs310.pdf", "metadata": pdf},
        {"_id": page, "link": "http://x.gmu.edu/gone.pdf", "filename": "gone.pdf", "metadata": pdf},
    ]
    files = {"http://binf.gmu.edu/Syllabi/BINF402.pdf": b"%PDF-1.4 a", "https://mason.gmu.edu/~p/Syllabus %231.pdf": b"%PDF-1.4 b",
             "http://x.gmu.edu/gone.pdf": b"<html><body>CS 310 has moved</body></html>"}
    monkeypatch.setattr(sources, "fetch_file", lambda fetcher, url, timestamp=None: (files.get(url), url))
    store = Store.__new__(Store)
    store.pool = FakePool(docs)
    store.db = {"syllabus_text": Texts({str(d["_id"]): ["CS310"] for d in docs})}

    assert store.copy_linked_pages(fetcher=None) == 2
    assert list(store.pool.copies) == [str(plain), str(sharp)]
