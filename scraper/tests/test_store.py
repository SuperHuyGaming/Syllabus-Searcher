from syllabus_scraper.store import Store, detect_content_type


def test_web_pages_that_start_with_something_else_are_web_pages():
    page = b"<html><body>CS 310 Syllabus</body></html>"
    url = "https://cs.gmu.edu/course/cs310/syllabus/"
    for start in (b"\xef\xbb\xbf", b"<!-- saved from url -->\n", b'<?xml version="1.0"?>\n'):
        assert detect_content_type(start + page, url, "text/html; charset=utf-8") == "text/html; charset=utf-8"
    assert detect_content_type(b"<head><title>x</title></head>", url, "text/html") == "text/html; charset=utf-8"
    # The address or a header alone doesn't make something else a web page.
    assert detect_content_type(b"PK\x03\x04 a docx", url, "text/html") is None
    assert detect_content_type(b"<!-- a comment --> plain", url, "text/html") is None


class Table:
    """The catalog table, as far as remove_offering and resolve_names use it."""

    def __init__(self, *items):
        self.items = {(item["PK"], item["SK"]): dict(item) for item in items}

    def query(self, KeyConditionExpression):
        pk = KeyConditionExpression.get_expression()["values"][0].get_expression()["values"][1]
        return {"Items": [item for (key, sk), item in self.items.items() if key == pk and sk.startswith("TERM#")]}

    def scan(self, FilterExpression):
        return {"Items": [item for (_, sk), item in self.items.items() if sk.startswith("TERM#")]}

    def get_item(self, Key):
        item = self.items.get((Key["PK"], Key["SK"]))
        return {"Item": item} if item else {}

    def delete_item(self, Key):
        self.items.pop((Key["PK"], Key["SK"]), None)

    def update_item(self, Key, UpdateExpression, ExpressionAttributeValues):
        item = self.items[(Key["PK"], Key["SK"])]
        for part in UpdateExpression.removeprefix("SET ").split(", "):
            name, value = part.split(" = ")
            item[name] = ExpressionAttributeValues[value]


class Texts:
    def __init__(self, docs):
        self.docs, self.reads, self.writes = docs, [], []

    def find_one(self, query, projection=None):
        self.reads.append(query["_id"])
        return self.docs.get(query["_id"])

    def update_one(self, query, update):
        self.writes.append(query["_id"])
        self.docs[query["_id"]].update(update["$set"])

    def delete_one(self, query):
        self.docs.pop(query["_id"], None)


class Files:
    def __init__(self):
        self.deleted = []

    def delete(self, file_id):
        self.deleted.append(file_id)


def offering(code, file_id, section="001", names=("Smith, Jane",)):
    return {"PK": f"COURSE#{code}", "SK": f"TERM#2024-3#SEC#{section}#{file_id}", "code": code, "fileId": file_id,
            "termKey": "2024-3", "instructors": list(names), "source": "gmu-cos"}


def make_store(*items, texts=None):
    store = Store.__new__(Store)
    store.pool, store.table = Files(), Table(*items)
    store.text_db = {"syllabus_text": Texts(texts or {})}
    store._curated = set()
    return store


def test_a_file_stays_while_another_offering_has_it():
    first, second, other = offering("ME151", "f1"), offering("ME151", "f1", "002"), offering("CE151", "f1")
    store = make_store(first, second, other, {"PK": "COURSE#ME151", "SK": "META", "inCatalog": True},
                       {"PK": "DEPT#ME", "SK": "COURSE#ME151", "hasSyllabi": True},
                       {"PK": "COURSE#CE151", "SK": "META"}, {"PK": "DEPT#CE", "SK": "COURSE#CE151", "hasSyllabi": True})
    store.remove_offering(first)
    store.remove_offering(second)  # the file has no text yet, so nothing says CE151 has it too
    assert store.pool.deleted == []
    assert store.table.items[("DEPT#ME", "COURSE#ME151")]["hasSyllabi"] is False
    store.remove_offering(other)
    assert store.pool.deleted == ["f1"]
    assert ("DEPT#CE", "COURSE#CE151") not in store.table.items  # not in the catalog, so it goes with its last syllabus


def test_only_a_file_no_course_lists_is_dropped():
    store = make_store(offering("ME151", "f1"), texts={"f2": {"codes": ["ME200"]}})
    assert not store.drop_if_unlisted("f1") and store.drop_if_unlisted("f2")
    assert store.pool.deleted == ["f2"] and store.text_db["syllabus_text"].docs == {}
    assert sum(store.drop_if_unlisted(f"x{n}") for n in range(100)) == 19  # 20 per run
    assert not make_store().drop_if_unlisted("f1")  # no offerings at all: something else is wrong


def test_names_are_only_looked_up_and_written_when_they_can_change():
    texts = {"f1": {"text": "Professor Jane Smith"}, "f2": {"text": "Instructor: Ziwei Zhu, office hours"},
             "f3": {"text": "Nobody is named here"}}
    store = make_store(offering("ME151", "f1"), offering("CS310", "f2", names=["Zhu, Z"]),
                       offering("CS321", "f3", names=["Jones"]), texts=texts)
    assert store.resolve_names() == 1
    collection = store.text_db["syllabus_text"]
    assert collection.reads == ["f2", "f3"] and collection.writes == ["f2"]
    assert collection.docs["f2"]["instructors"] == ["Zhu, Ziwei"]
