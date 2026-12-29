"""Writes scraped syllabi to the same stores the API reads:
files -> the storage pool (syllabus_scraper/pool.py: Supabase Storage, then GridFS bucket "syllabi" on Atlas clusters), courses with syllabi and their offerings -> DynamoDB
(layout in api/src/repos/catalog.js), searchable text -> MongoDB collection "syllabus_text"
(read by api/src/repos/search.js), course catalogs -> MongoDB collections "schools", "departments"
and "courses" (read by api/src/repos/departments.js).
"""

import logging
import os
import re
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from urllib.parse import urlsplit

import boto3
from botocore.config import Config as BotoConfig
from boto3.dynamodb.conditions import Attr, Key
from pymongo import MongoClient, ReplaceOne, UpdateOne

from . import doc
from .names import full_name, instructor_in, needs_full_name
from .pdf import PdfMaker
from .pool import Pool, pool_uris, text_full
from .schools import DEFAULT_SCHOOL, school_code
from .text import extract_text
from .topics import is_special_topics_course

# Listings that never name instructors (every row says "Staff"); the name comes from the syllabus itself.
NAMELESS_SOURCES = {"gatech-library"}
NAME_HEAD = 6000  # syllabi name their instructor near the top
ROOM_CHECK_EVERY = 25  # texts written between checks that the search-text database has room


def named_instructors(offering, listed, text):
    """The instructors to show for an offering: full names where the listing gave a short form,
    and for a source that only says "Staff", the "Instructor: Becky James" line of the syllabus
    ("James, Becky"). Keeps the listed names when the syllabus doesn't say."""
    if listed == ["Staff"] and offering.get("source") in NAMELESS_SOURCES:
        name = instructor_in((text or "")[:NAME_HEAD])
        return [name] if name else listed
    return [(full_name(n, text) if needs_full_name(n) else None) or n for n in listed]


def may_name(offering):
    """True when named_instructors could change the offering, so its text is worth reading."""
    listed = offering.get("listedInstructors") or offering["instructors"]
    return (listed == ["Staff"] and offering.get("source") in NAMELESS_SOURCES) or any(map(needs_full_name, listed))


COPY_PAGES_PER_RUN = 300  # link-only web pages copied per scrape run
COPY_AGAIN_DAYS = 30
# Links the site can't send a visitor to (isAllowedLink in api/src/repos/files.js): not https, or a file name with a
# "#" in it, where the browser cuts the address.
UNOPENABLE = re.compile(r"^http://|#[^/]*\.(?:pdf|docx?|html?)$", re.I)
MAX_DROPPED = 20  # saved files without a course deleted per run

log = logging.getLogger("scraper")

_text_db_cache = {}
_warned_text_clusters = set()


def parse_text_cluster(env=None):
    """Parses TEXT_CLUSTER (default 1). Returns (cluster_int_or_None, raw_value)."""
    env = os.environ if env is None else env
    raw = (env.get("TEXT_CLUSTER") or "").strip()
    if not raw:
        return 1, None
    try:
        cluster = int(raw)
    except ValueError:
        return None, raw
    if cluster < 1:
        return None, raw
    return cluster, raw


def cluster_db(cluster, env=None, client_factory=MongoClient):
    """Returns the MongoDB database for cluster `cluster` (1 = MONGODB_URI, N >= 2 = MONGODB_URI_N),
    or None if a numbered cluster URI is missing. Reuses cached client connections."""
    env = os.environ if env is None else env
    db_name = env.get("MONGODB_DB", "syllabus_searcher")
    if cluster == 1:
        uri = pool_uris(env)[0]
    else:
        uri = (env.get(f"MONGODB_URI_{cluster}") or "").strip()
        if not uri:
            return None
    key = (uri, db_name)
    if key not in _text_db_cache:
        _text_db_cache[key] = client_factory(uri)[db_name]
    return _text_db_cache[key]


def get_text_db(env=None, main_db=None, pool=None, client_factory=MongoClient):
    """Returns the MongoDB database holding `syllabus_text` according to TEXT_CLUSTER.
    Reuses pool connections or cached clients; falls back to main_db with one warning when missing."""
    env = os.environ if env is None else env

    def fallback_main():
        if main_db is not None:
            return main_db
        if pool is not None and getattr(pool, "main", None) is not None:
            return pool.main.db
        return cluster_db(1, env=env, client_factory=client_factory)

    cluster, raw = parse_text_cluster(env)
    if cluster is None:
        if ("invalid", raw) not in _warned_text_clusters:
            _warned_text_clusters.add(("invalid", raw))
            log.warning("Invalid TEXT_CLUSTER=%r; falling back to main cluster", raw)
        return fallback_main()

    if cluster == 1:
        return fallback_main()

    target_uri = (env.get(f"MONGODB_URI_{cluster}") or "").strip()
    if not target_uri:
        if ("missing", cluster) not in _warned_text_clusters:
            _warned_text_clusters.add(("missing", cluster))
            log.warning("TEXT_CLUSTER=%s has no MONGODB_URI_%s configured; falling back to main cluster", cluster, cluster)
        return fallback_main()

    if pool is not None:
        uris = pool_uris(env)
        if target_uri in uris:
            idx = uris.index(target_uri)
            clusters = getattr(pool, "clusters", None) or []
            if idx < len(clusters):
                return clusters[idx].db

    return cluster_db(cluster, env=env, client_factory=client_factory)


def _copy_indexes(src_col, dst_col):
    """Copies non-_id indexes (including text indexes with weights/options) from src_col to dst_col."""
    existing = {idx["name"] for idx in dst_col.list_indexes()}
    for idx in src_col.list_indexes():
        name = idx.get("name")
        if not name or name == "_id_" or name in existing:
            continue
        key_spec = idx.get("key") or {}
        if "_fts" in key_spec:
            keys = [(k, v) for k, v in key_spec.items() if k not in ("_fts", "_ftsx")]
            weights = idx.get("weights") or {}
            keys.extend((field, "text") for field in weights)
            if not keys:
                continue
        else:
            keys = list(key_spec.items())
        opts = {"name": name}
        for opt in ("weights", "default_language", "language_override", "unique", "sparse",
                    "expireAfterSeconds", "partialFilterExpression", "collation", "hidden"):
            if opt in idx:
                val = idx[opt]
                opts[opt] = dict(val) if opt == "weights" else val
        dst_col.create_index(keys, **opts)


def move_text(src_db, dst_db, target_cluster, *, drop_old=False, current_text_cluster=1, batch_size=500):
    """Copies `syllabus_text` documents (batched upsert by _id) and indexes from cluster 1 to
    cluster `target_cluster`. Prints counts on both sides. Drops cluster 1's collection only when
    `drop_old` is True, `current_text_cluster == target_cluster`, and every _id is verified on
    the target cluster."""
    src_col = src_db["syllabus_text"]
    dst_col = dst_db["syllabus_text"]

    copied = 0
    batch = []
    for doc in src_col.find({}):
        batch.append(ReplaceOne({"_id": doc["_id"]}, doc, upsert=True))
        if len(batch) >= batch_size:
            dst_col.bulk_write(batch, ordered=False)
            copied += len(batch)
            batch = []
    if batch:
        dst_col.bulk_write(batch, ordered=False)
        copied += len(batch)

    _copy_indexes(src_col, dst_col)

    src_count = src_col.count_documents({})
    dst_count = dst_col.count_documents({})
    print(f"syllabus_text: copied {copied} doc(s); cluster 1 = {src_count}, cluster {target_cluster} = {dst_count}")

    dropped = False
    missing_count = 0
    if drop_old:
        src_ids = {d["_id"] for d in src_col.find({}, {"_id": 1})}
        dst_ids = {d["_id"] for d in dst_col.find({}, {"_id": 1})}
        missing = src_ids - dst_ids
        missing_count = len(missing)
        if current_text_cluster != target_cluster:
            log.warning("Refusing --drop-old-text: TEXT_CLUSTER is %s, expected %s",
                        current_text_cluster, target_cluster)
        elif dst_count < src_count or missing:
            log.warning("Refusing --drop-old-text: cluster %s is missing %d document(s) (cluster 1=%d, cluster %s=%d)",
                        target_cluster, missing_count, src_count, target_cluster, dst_count)
        else:
            src_col.drop()
            dropped = True
            print(f"Dropped cluster 1 syllabus_text ({len(src_ids)} id(s) verified on cluster {target_cluster})")

    return {
        "copied": copied,
        "src_count": src_count,
        "dst_count": dst_count,
        "missing": missing_count,
        "dropped": dropped,
    }


HTML_TAG = re.compile(rb"<(?:!doctype html|html|head|body)\b", re.I)


def detect_content_type(data, url, header_content_type=None):
    if not data:
        return None
    if data.startswith(b"%PDF-"):
        return "application/pdf"
    if doc.is_doc(data, url, header_content_type):
        return doc.DOC_CONTENT_TYPE
    head = data[:512].lstrip().lower()
    path = urlsplit(url or "").path.lower()
    if head.startswith((b"<!doctype html", b"<html")) or path.endswith((".html", ".htm")):
        return "text/html; charset=utf-8"
    hdr = (header_content_type or "").split(";", 1)[0].strip().lower()
    # Pages may start with a byte order mark, a comment or an <?xml> line instead.
    if hdr in ("text/html", "application/xhtml+xml") and HTML_TAG.search(data[:4096]):
        return "text/html; charset=utf-8"
    if hdr == doc.DOC_CONTENT_TYPE and not head.startswith((b"pk\x03\x04", b"<")):
        return doc.DOC_CONTENT_TYPE
    return None  # .docx and others can't be shown in a browser, so they're skipped


def _stored_filename(source_url, content_type):
    filename = source_url.rsplit("/", 1)[-1]
    if content_type == doc.DOC_CONTENT_TYPE and not filename.lower().endswith(".doc"):
        filename = f"{filename}.doc" if filename else "syllabus.doc"
    return filename


def catalog_table():
    dynamo = boto3.resource(
        "dynamodb",
        region_name=os.environ.get("AWS_REGION", "us-east-1"),
        endpoint_url=os.environ.get("DYNAMODB_ENDPOINT") or None,
        # The table is provisioned (it slows down instead of costing money); back off and retry
        # when it's busy instead of failing the run.
        config=BotoConfig(retries={"max_attempts": 10, "mode": "adaptive"}),
    )
    return dynamo.Table(os.environ.get("TABLE_NAME", "SyllabusSearcher"))


class Store:
    _listed = None  # ids of the files some course lists (drop_if_unlisted)
    _dropped = 0

    def __init__(self):
        self.pool = Pool.from_env()
        # Catalogs and uploads stay on the main cluster; syllabus_text follows TEXT_CLUSTER.
        self.db = self.pool.main.db
        self.text_db = get_text_db(os.environ, main_db=self.db, pool=self.pool)
        self.pool.text_db = self.text_db
        self.table = catalog_table()
        self._curated = None
        self._special_topics = None

    @property
    def text_db(self):
        return self._text_db if getattr(self, "_text_db", None) is not None else self.db

    @text_db.setter
    def text_db(self, value):
        self._text_db = value

    def is_curated(self, source_url):
        """True if an admin edited or deleted this file on the site; the scraper must not undo that."""
        if self._curated is None:
            self._curated = set()
            kwargs = {"KeyConditionExpression": Key("PK").eq("CURATED"), "ProjectionExpression": "SK"}
            while True:
                page = self.table.query(**kwargs)
                self._curated.update(item["SK"] for item in page["Items"])
                if "LastEvaluatedKey" not in page:
                    break
                kwargs["ExclusiveStartKey"] = page["LastEvaluatedKey"]
        return source_url in self._curated

    def file_for(self, source_url):
        """Returns (file_id, content_type) if this file was already saved, else None."""
        doc = self.pool.find({"metadata.sourceUrl": source_url}, {"metadata": 1})
        return (str(doc["_id"]), doc["metadata"]["contentType"]) if doc else None

    def drop_if_unlisted(self, file_id):
        """Deletes a saved file that no course lists, left by a run that stopped halfway, so it can be saved
        again. True if it did."""
        if self._listed is None:
            self._listed = set(self.offerings_by_file())
        # A stopped run leaves one or two. More would mean that the list of offerings is wrong, not the files.
        if file_id in self._listed or not self._listed or self._dropped >= MAX_DROPPED:
            return False
        self._dropped += 1
        log.info("Saving %s again: no course lists it", file_id)
        self.pool.delete(file_id)
        self.text_db["syllabus_text"].delete_one({"_id": file_id})
        return True

    def listing_page(self, url):
        """Rows read earlier from an archived listing page that never changes (syllabus_scraper/cehd.py)."""
        return self.db["listing_pages"].find_one({"_id": url})

    def listing_pages(self, prefix):
        """Every page saved under a key that starts with `prefix`."""
        return self.db["listing_pages"].find({"_id": {"$gte": prefix, "$lt": prefix + "\U0010ffff"}})

    def save_listing_page(self, url, doc):
        self.db["listing_pages"].replace_one({"_id": url}, {"_id": url, **doc}, upsert=True)

    def faculty_page(self, key):
        """Cached state for a GMU faculty directory or personal page (syllabus_scraper/discover.py)."""
        return self.db["faculty_pages"].find_one({"_id": key})

    def save_faculty_page(self, key, doc):
        self.db["faculty_pages"].replace_one({"_id": key}, {"_id": key, **doc}, upsert=True)

    def instructor_names(self, now=None, refresh_days=30):
        """Unique instructor names from DynamoDB offerings, cached in MongoDB 'faculty_pages'."""
        now = now or datetime.now(timezone.utc)
        cached = self.faculty_page("discover:instructors")
        if cached:
            when = cached.get("fetchedAt")
            if when is not None:
                if when.tzinfo is None:
                    when = when.replace(tzinfo=timezone.utc)
                if now - when < timedelta(days=refresh_days):
                    return list(cached.get("names") or [])
        names = set()
        kwargs = {"FilterExpression": Attr("SK").begins_with("TERM#"), "ProjectionExpression": "instructors"}
        while True:
            page = self.table.scan(**kwargs)
            for item in page.get("Items", []):
                for name in item.get("instructors") or []:
                    cleaned = (name or "").strip()
                    if cleaned and cleaned.lower() != "staff":
                        names.add(cleaned)
            if "LastEvaluatedKey" not in page:
                break
            kwargs["ExclusiveStartKey"] = page["LastEvaluatedKey"]
        result = sorted(names)
        self.save_faculty_page("discover:instructors", {"names": result, "fetchedAt": now})
        return result

    def missing_courses(self, school="gmu"):
        """Catalog courses ("ME 151") without a syllabus, from the last coverage report."""
        doc = self.db["coverage"].find_one({"_id": school}) or {}
        return {code for dept in doc.get("departments") or [] for code in dept.get("missingCourses") or []}

    def known_syllabus_urls(self, limit=5000):
        """[(course, url)] of syllabi found before by discover and search."""
        pairs = []
        for doc in self.db["listing_pages"].find({"_id": {"$regex": "^discover:file:"}, "syllabus": True},
                                                 {"codes": 1, "href": 1}).limit(limit):
            for code in doc.get("codes") or []:
                pairs.append((code, doc.get("href") or doc["_id"].removeprefix("discover:file:")))
        for doc in self.db["search_log"].find({"saved_urls.0": {"$exists": True}}, {"course": 1, "saved_urls": 1}):
            pairs.extend((doc.get("course") or "", url) for url in doc.get("saved_urls") or [])
        return pairs

    def search_leads(self, limit=300):
        """Newest gmu.edu pages from search results that link to syllabi (search.py _save_lead)."""
        return [doc["_id"] for doc in self.db["search_leads"].find({}, {"_id": 1}).sort("at", -1).limit(limit)]

    def course_title(self, code):
        item = self.table.get_item(Key={"PK": f"COURSE#{code}", "SK": "META"}).get("Item")
        if item:
            return item["title"]
        course = self.db["courses"].find_one({"_id": code}, {"title": 1})
        return course["title"] if course else None

    def is_special_topics(self, code):
        """True if the catalog flags this course as a special-topics course."""
        if self._special_topics is None:
            self._special_topics = set()
            for doc in self.db["courses"].find(
                {},
                {"title": 1, "description": 1, "notes": 1, "specialTopics": 1},
            ):
                if doc.get("specialTopics") or is_special_topics_course(
                    doc.get("title", ""), doc.get("description", ""), doc.get("notes", "")
                ):
                    self._special_topics.add(doc["_id"])
        return code in self._special_topics

    def save_file(self, data, source_url, content_type):
        """Returns the new file's id, or None when every storage cluster is full."""
        filename = _stored_filename(source_url, content_type)
        return self.pool.save(data, filename, {"contentType": content_type, "sourceUrl": source_url})

    def link_file(self, source_url, content_type, length=0, filename=None):
        """Records a link-only file (no bytes saved) and returns its new file id."""
        filename = filename or _stored_filename(source_url, content_type)
        return self.pool.link(
            source_url,
            filename,
            {"contentType": content_type, "sourceUrl": source_url},
            length=length,
        )

    def content_type(self, data, url, header_content_type=None):
        return detect_content_type(data, url, header_content_type=header_content_type)

    def course_offerings(self, code):
        """A course's offerings (every syllabus listed for it)."""
        items, kwargs = [], {"KeyConditionExpression": Key("PK").eq(f"COURSE#{code}") & Key("SK").begins_with("TERM#")}
        while True:
            page = self.table.query(**kwargs)
            items.extend(page["Items"])
            if "LastEvaluatedKey" not in page:
                return items
            kwargs["ExclusiveStartKey"] = page["LastEvaluatedKey"]

    def remove_offering(self, offering):
        """Deletes one offering; its file, text and summary go too unless another course still lists it."""
        self.table.delete_item(Key={"PK": offering["PK"], "SK": offering["SK"]})
        file_id = offering["fileId"]
        left = self.course_offerings(offering["code"])
        if not left:
            self._without_syllabi(offering["code"])
        if any(o["fileId"] == file_id for o in left):
            return  # another section of the course has the same file
        text = self.text_db["syllabus_text"].find_one({"_id": file_id}, {"codes": 1})
        # Without its text the file doesn't say which courses list it, so all offerings are asked.
        codes = text.get("codes", []) if text else [o["code"] for o in self.offerings_by_file().get(file_id, [])]
        others = [c for c in codes if c != offering["code"]]
        if others:
            if text:
                self.text_db["syllabus_text"].update_one({"_id": file_id}, {"$set": {"codes": others}})
            return
        self.pool.delete(file_id)
        if offering.get("pdfFileId"):
            self.pool.delete(offering["pdfFileId"])
        self.text_db["syllabus_text"].delete_one({"_id": file_id})
        self.table.delete_item(Key={"PK": "SUMMARY", "SK": file_id})

    def _without_syllabi(self, code):
        """After a course's last syllabus is gone: a catalog course stays listed without one, any other goes.
        The API does the same when an admin deletes one (deleteOffering)."""
        from .listings import dept_key  # listings imports this module's helpers

        course = {"PK": f"COURSE#{code}", "SK": "META"}
        entry = {"PK": f"DEPT#{dept_key(code)}", "SK": f"COURSE#{code}"}
        if (self.table.get_item(Key=course).get("Item") or {}).get("inCatalog"):
            self.table.update_item(Key=entry, UpdateExpression="SET hasSyllabi = :no",
                                   ExpressionAttributeValues={":no": False})
        else:
            self.table.delete_item(Key=course)
            self.table.delete_item(Key=entry)

    def save_text(self, file_id, doc):
        self.text_db["syllabus_text"].replace_one({"_id": file_id}, doc, upsert=True)

    def add_text_codes(self, file_id, codes):
        """Adds newly linked course codes to an existing syllabus_text document."""
        doc = self.text_db["syllabus_text"].find_one({"_id": file_id}, {"codes": 1})
        if not doc:
            return
        merged = sorted({*(doc.get("codes") or []), *codes})
        if merged != doc.get("codes"):
            self.text_db["syllabus_text"].update_one({"_id": file_id}, {"$set": {"codes": merged}})

    def has_summary(self, file_id):
        return "Item" in self.table.get_item(Key={"PK": "SUMMARY", "SK": file_id}, ProjectionExpression="SK")

    def save_summary(self, file_id, summary, provider):
        """Same record the API's summaries use (PK=SUMMARY, api/src/lib/summary.js), so the
        Summarize syllabi workflow skips this file."""
        self.table.put_item(
            Item={
                "PK": "SUMMARY",
                "SK": file_id,
                "summary": summary,
                "provider": provider,
                "model": provider,
                "generatedAt": datetime.now(timezone.utc).isoformat(),
            }
        )

    def _touch_course(self, dept, code, title, now):
        """Course list entry + course record. Updates rather than replaces, so catalog details
        (description, credits) survive, and an existing title (the catalog's) is kept."""
        self.table.update_item(
            Key={"PK": f"DEPT#{dept}", "SK": f"COURSE#{code}"},
            UpdateExpression="SET code = :code, title = if_not_exists(title, :title), hasSyllabi = :yes, updatedAt = :now",
            ExpressionAttributeValues={":code": code, ":title": title, ":yes": True, ":now": now},
        )
        self.table.update_item(
            Key={"PK": f"COURSE#{code}", "SK": "META"},
            UpdateExpression="SET code = :code, title = if_not_exists(title, :title), updatedAt = :now",
            ExpressionAttributeValues={":code": code, ":title": title, ":now": now},
        )

    def save_offering(self, dept, code, row, file_id, content_type, source_url, topic=None):
        now = datetime.now(timezone.utc).isoformat()
        self._touch_course(dept, code, row.title, now)
        topic = (topic if topic is not None else getattr(row, "topic", None)) or ""
        item = {
            "PK": f"COURSE#{code}",
            "SK": f"TERM#{row.term.key}#SEC#{row.section}#{file_id}",
            "code": code,
            "title": row.title,
            "termKey": row.term.key,
            "termLabel": row.term.label,
            "section": row.section,
            "instructors": row.instructors,
            "fileId": file_id,
            "contentType": content_type,
            "source": row.source,
            "sourceUrl": source_url,
            "createdAt": now,
        }
        if topic:
            item["topic"] = topic
        self.table.put_item(Item=item)
        if self._listed is not None:
            self._listed.add(file_id)

    def mark_scraped(self):
        """Records when a full scrape finished, for "Last updated" on the site.
        Only scrapedAt is set; the API sets uploadedAt on the same item when an upload is approved."""
        self.table.update_item(
            Key={"PK": "STATUS", "SK": "UPDATED"},
            UpdateExpression="SET scrapedAt = :now",
            ExpressionAttributeValues={":now": datetime.now(timezone.utc).isoformat()},
        )

    def save_school(self, school, departments, courses):
        """Lists a school on the site with how many departments and courses its catalog has."""
        self.db["schools"].update_one(
            {"_id": school["key"]},
            {"$set": {"name": school["name"], "short": school["short"], "city": school.get("city", ""),
                      "departments": departments,
                      "courses": courses, "updatedAt": datetime.now(timezone.utc).isoformat()}},
            upsert=True,
        )

    def save_department(self, school, department, courses):
        """Writes one department and every course the catalog lists for it, with or without
        a syllabus. Courses the catalog dropped are removed. The site shows the catalog's
        title, credits, description and prerequisites over the listings' (the API merges them).
        Keys carry the school ("unc:COMP", "unc:COMP110"; GMU's stay bare: schools.school_code).
        Kept in MongoDB, not DynamoDB: a school has thousands of courses, and the DynamoDB
        table's small provisioned capacity is meant for the syllabi."""
        dept, now = school_code(school, department["code"]), datetime.now(timezone.utc).isoformat()
        catalog = self.db["courses"]
        catalog.create_index("dept")
        catalog.create_index("school")
        codes = [school_code(school, c["code"]) for c in courses]
        writes = [
            UpdateOne(
                {"_id": code},
                {"$set": {
                    "school": school,
                    "dept": dept,
                    "title": c["title"],
                    "credits": c["credits"],
                    "description": c["description"],
                    "prereqs": c["prereqs"],
                    "specialTopics": bool(c.get(
                        "specialTopics",
                        is_special_topics_course(c["title"], c.get("description", ""), c.get("notes", "")),
                    )),
                    "updatedAt": now,
                }},
                upsert=True,
            )
            for code, c in zip(codes, courses)
        ]
        if writes:
            catalog.bulk_write(writes, ordered=False)
        catalog.delete_many({"dept": dept, "_id": {"$nin": codes}})
        self._special_topics = None
        self.db["departments"].update_one(
            {"_id": dept},
            {"$set": {"school": school, "name": department["name"], "courses": len(courses), "updatedAt": now}},
            upsert=True,
        )
        return len(courses)

    def count_syllabi(self):
        """Sets withSyllabi on every department: how many of its courses have a syllabus.
        The API adds one when an approved upload gives a course its first syllabus;
        this weekly count corrects any drift (e.g. after an admin deletes one)."""
        codes = {o["code"] for offerings in self.offerings_by_file().values() for o in offerings}
        counts = defaultdict(int)
        for code in codes:
            counts[re.match(r"(?:[a-z]+:)?[A-Z]+", code).group(0)] += 1
        departments = self.db["departments"]
        departments.update_many({"_id": {"$nin": sorted(counts)}}, {"$set": {"withSyllabi": 0}})
        for dept, count in counts.items():
            # A department missing from the catalog still shows up, named by its code.
            school, _, bare = dept.rpartition(":")
            departments.update_one(
                {"_id": dept},
                {"$set": {"withSyllabi": count},
                 "$setOnInsert": {"school": school or DEFAULT_SCHOOL, "name": bare, "courses": 0}},
                upsert=True,
            )
        return len(counts)

    def offerings_by_file(self):
        """Every offering in DynamoDB, grouped by the file it points to."""
        by_file = defaultdict(list)
        kwargs = {"FilterExpression": Attr("SK").begins_with("TERM#")}
        while True:
            page = self.table.scan(**kwargs)
            for item in page["Items"]:
                by_file[item["fileId"]].append(item)
            if "LastEvaluatedKey" not in page:
                return by_file
            kwargs["ExclusiveStartKey"] = page["LastEvaluatedKey"]

    def index_text(self, reindex=False):
        """Extracts text from every syllabus file that isn't searchable yet.
        Also picks up uploads approved since the last run. Returns how many were indexed."""
        collection = self.text_db["syllabus_text"]
        collection.create_index([("codes", "text"), ("title", "text"), ("text", "text")],
                                weights={"codes": 10, "title": 5, "text": 1}, name="search")
        # One course's newest texts, for questions about it (api/src/repos/search.js: courseTexts).
        collection.create_index([("codes", 1), ("termKey", -1)], name="course")
        done = set() if reindex else {doc["_id"] for doc in collection.find({}, {"_id": 1})}

        count = 0
        for file_id, offerings in self.offerings_by_file().items():
            if file_id in done:
                continue
            stream = self.pool.open(file_id)
            if stream is None:
                continue
            full = text_full(self) if count % ROOM_CHECK_EVERY == 0 else ""
            if full:
                log.warning("Not making more syllabi searchable: %s", full)
                break
            text = extract_text(stream.read(), stream.metadata.get("contentType", ""))
            first = offerings[0]
            topic = next((o.get("topic") for o in offerings if o.get("topic")), "")
            doc = {
                "codes": sorted({o["code"] for o in offerings}),
                "title": first["title"],
                "termKey": first["termKey"],
                "termLabel": first["termLabel"],
                "section": first["section"],
                "instructors": list(dict.fromkeys(n for o in offerings for n in o["instructors"])),
                "source": first["source"],
                "text": text,
            }
            if topic:
                doc["topic"] = topic
                if topic.lower() not in (text or "").lower():
                    doc["text"] = f"{topic}\n{text}".strip() if text else topic
            collection.replace_one({"_id": file_id}, doc, upsert=True)
            count += 1
            if not text:
                log.warning("No text in %s (likely a scanned PDF)", file_id)
        return count

    def resolve_names(self):
        """Replaces listed names like "Zhu, Z" or "Gonzalez" with the full name from the syllabus
        ("Zhu, Ziwei"), so students can search by first name. Keeps the listed form in
        listedInstructors. Skips student uploads and anything an admin fixed by hand.
        Returns how many offerings changed."""
        texts = self.text_db["syllabus_text"]
        count = 0
        for file_id, offerings in self.offerings_by_file().items():
            if not any(may_name(o) for o in offerings):
                continue
            changed = False
            doc = texts.find_one({"_id": file_id}, {"text": 1})
            text = (doc or {}).get("text") or ""
            if not text:
                continue
            for offering in offerings:
                if offering.get("source") == "upload" or self.is_curated(offering.get("sourceUrl", "")):
                    continue
                listed = offering.get("listedInstructors") or offering["instructors"]
                resolved = named_instructors(offering, listed, text)
                if resolved == offering["instructors"]:
                    continue
                self.table.update_item(
                    Key={"PK": offering["PK"], "SK": offering["SK"]},
                    UpdateExpression="SET instructors = :names, listedInstructors = :listed",
                    ExpressionAttributeValues={":names": resolved, ":listed": listed},
                )
                offering["instructors"] = resolved
                count += 1
                changed = True
            if changed:
                texts.update_one(
                    {"_id": file_id},
                    {"$set": {"instructors": list(dict.fromkeys(n for o in offerings for n in o["instructors"]))}},
                )
        return count

    def copy_linked_pages(self, fetcher, limit=COPY_PAGES_PER_RUN):
        """Saves a copy of syllabi that are only links the site can't open, and of linked web pages before they
        go away: from the live page, or the Internet Archive's copy once it's gone. A page must still name its
        course, so a dead link that redirects to a department home page isn't kept. Same storage
        caps as every other save. Returns how many were copied."""
        from . import docx, listings, sources  # listings and sources import this module's helpers

        links = self.pool.stored_files
        if links is None:
            return 0
        # The archive keeps its copies. A page that couldn't be copied waits a month, so that others get a turn.
        now = datetime.now(timezone.utc)
        waiting = {"storage": {"$exists": False}, "copyTriedAt": {"$not": {"$gt": now - timedelta(days=COPY_AGAIN_DAYS)}}}
        unopenable = {**waiting, "link": {"$type": "string", "$regex": UNOPENABLE}}
        pages = {**waiting, "link": {"$type": "string", "$not": re.compile(r"web\.archive\.org")},
                 "metadata.contentType": {"$regex": "^text/html"}}
        docs = {doc["_id"]: doc for query in (unopenable, pages)
                for doc in links.find(query, {"filename": 1, "metadata": 1, "link": 1}).limit(limit)}
        texts = self.text_db["syllabus_text"]
        copied, by_file = 0, None
        for doc in list(docs.values())[:limit]:
            url = doc["link"].replace("#", "%23") if UNOPENABLE.search(doc["link"]) else doc["link"]
            links.update_one({"_id": doc["_id"]}, {"$set": {"copyTriedAt": now}})
            data, _ = sources.fetch_file(fetcher, url)
            if data and docx.is_docx(data):
                data = docx.to_html(data, title=doc.get("filename") or "Syllabus")
            if not data or len(data) > listings.MAX_FILE_BYTES:
                continue
            content_type = self.content_type(data, url)
            codes = (texts.find_one({"_id": str(doc["_id"])}, {"codes": 1}) or {}).get("codes")
            if not codes:
                by_file = by_file if by_file is not None else self.offerings_by_file()
                codes = [o["code"] for o in by_file.get(str(doc["_id"]), [])]
            was = ((doc.get("metadata") or {}).get("contentType") or "").split(";")[0]
            if not codes or not content_type or content_type.split(";")[0] != was \
                    or not listings.mentions_course(data, content_type, codes):
                continue
            metadata = {**(doc.get("metadata") or {}), "contentType": content_type, "sourceUrl": doc["link"]}
            if not self.pool.copy_linked(str(doc["_id"]), data, doc.get("filename") or "syllabus.html", metadata):
                links.update_one({"_id": doc["_id"]}, {"$unset": {"copyTriedAt": ""}})
                log.warning("Storage is full; %s stays a link", url)
                break
            copied += 1
        return copied

    def make_pdfs(self):
        """Gives every HTML syllabus a PDF copy (pdfFileId on its offerings), so students can
        always download a PDF. Copies are made once; later runs only re-link them, since a
        re-scrape rewrites offerings without pdfFileId. Returns how many copies were made."""
        html_files = self.pool.find_all({"metadata.contentType": {"$regex": "^text/html"}}, {"filename": 1})
        if not html_files:
            return 0
        by_file = self.offerings_by_file()
        copies = {f["metadata"]["pdfOf"]: str(f["_id"])
                  for f in self.pool.find_all({"metadata.pdfOf": {"$exists": True}}, {"metadata.pdfOf": 1})}
        made = 0
        with PdfMaker() as maker:
            for html_file in html_files:
                html_id = str(html_file["_id"])
                pdf_id = copies.get(html_id)
                if not pdf_id:
                    stream = self.pool.open(html_id)
                    if stream is None:
                        continue
                    pdf = maker.html_to_pdf(stream.read())
                    if not pdf:
                        continue
                    name = html_file["filename"].rsplit(".", 1)[0] + ".pdf"
                    pdf_id = self.pool.save(pdf, name, {"contentType": "application/pdf", "pdfOf": html_id})
                    if not pdf_id:
                        log.warning("Storage is full; no PDF copy of %s", html_id)
                        continue
                    made += 1
                for offering in by_file.get(html_id, []):
                    if offering.get("pdfFileId") != pdf_id:
                        self.table.update_item(
                            Key={"PK": offering["PK"], "SK": offering["SK"]},
                            UpdateExpression="SET pdfFileId = :pdf",
                            ExpressionAttributeValues={":pdf": pdf_id},
                        )
        return made
