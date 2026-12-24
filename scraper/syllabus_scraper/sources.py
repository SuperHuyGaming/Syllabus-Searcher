"""Where syllabus listing pages and files come from.

1. The live GMU CS site (cs.gmu.edu/syllabi/ shows the current term).
2. Internet Archive captures of that page, which recover past terms.
   The live pages started returning 404 in late 2025, so this is the main source for now.
"""

import time
from email.utils import parsedate_to_datetime
from urllib.parse import unquote, urlsplit

import requests

SITE = "https://cs.gmu.edu"
INDEX_PATH = "/syllabi/"
CDX = "https://web.archive.org/cdx/search/cdx"
USER_AGENT = "GMU-Syllabus-Searcher/1.0 (student project; github.com/SuperHuyGaming)"


class SlowResponse(requests.RequestException):
    """The body did not arrive within the fetcher's deadline."""


class TooBig(requests.RequestException):
    """The body is larger than we would keep."""


# requests' timeout only limits each wait between bytes, so a server that trickles a response
# (the Internet Archive does when overloaded) can hold one request for hours. Every request
# also gets a deadline for the whole body.
DEADLINE = 180  # seconds
LIST_WAIT = 120  # seconds the archive may take to start sending a list of files
CHUNK = 64 * 1024
MAX_WAIT = 300  # seconds; the longest Retry-After we wait
MEMO_BYTES = 64 * 1024 * 1024  # files kept in memory between reading and saving them


def read_within(res, deadline, clock=time.monotonic, max_bytes=None):
    """Reads a streamed response's body into res._content, or raises SlowResponse past the deadline
    and TooBig past `max_bytes`."""
    start, chunks, size = clock(), [], 0
    try:
        for chunk in res.iter_content(CHUNK):
            chunks.append(chunk)
            size += len(chunk)
            if clock() - start > deadline:
                raise SlowResponse(f"no complete answer within {deadline}s")
            if max_bytes and size > max_bytes:
                raise TooBig(f"more than {max_bytes} bytes")
    finally:
        res.close()
    res._content = b"".join(chunks)
    res._content_consumed = True
    return res


def retry_after(res, now=time.time):
    """Seconds a busy site asks us to wait (a number or a date), at most MAX_WAIT; 0 when it doesn't say."""
    value = str((getattr(res, "headers", None) or {}).get("Retry-After") or "").strip()
    if value.isdigit():
        return min(int(value), MAX_WAIT)
    try:
        return min(max(parsedate_to_datetime(value).timestamp() - now(), 0), MAX_WAIT)
    except (TypeError, ValueError):
        return 0


class Fetcher:
    def __init__(self, delay=1.0, session=None, deadline=DEADLINE, robots=None):
        self.delay = delay
        self.robots = robots  # robots.Robots: what each site lets us read
        self.deadline = deadline
        self.session = session or requests.Session()
        self.session.headers["User-Agent"] = USER_AGENT
        # Responses a source already downloaded to read (discover.py), handed out once instead
        # of downloading the same file again when it is saved.
        self.memo = {}
        self.refused = False  # the last address had no answer, or "later": it may well exist
        self.archive_at = None  # when fetch_file last asked the archive for a file
        self.unanswered = 0  # archived files in a row that every pause didn't help

    def remember(self, url, res):
        self.memo[url] = res
        while len(self.memo) > 1 and sum(len(r.content or b"") for r in self.memo.values()) > MEMO_BYTES:
            del self.memo[next(iter(self.memo))]  # the oldest; it is downloaded again if it is needed

    def get(self, url, retries=3):
        """Returns a Response for a 200, None for anything else, or when robots.txt forbids it. Backs off on 429/5xx and slow answers."""
        self.refused = False
        if url in self.memo:
            return self.memo.pop(url)
        if self.robots and not self.robots.allowed(url):
            return None
        for attempt in range(retries):
            time.sleep(self.delay)
            if self.robots:
                self.robots.wait(url)
            try:
                res = self.session.get(url, timeout=(15, LIST_WAIT if url.startswith(CDX) else 30), stream=True)
                if res.status_code == 200 and not self._may_read(url, res):
                    res.close()
                    return None
                if res.status_code == 200:
                    read_within(res, self.deadline)
                else:
                    res.close()
            except requests.RequestException:
                res = None
            if res is not None and res.status_code == 200:
                return res
            if res is not None and res.status_code not in (429, 500, 502, 503, 504):
                return None
            if attempt + 1 < retries:
                time.sleep(max(self.delay * 5 * (attempt + 1), retry_after(res)))
        self.refused = True
        return None

    def _may_read(self, url, res):
        """False when the address led to one that its site's robots.txt forbids."""
        final = getattr(res, "url", None) or url
        return not self.robots or final == url or self.robots.allowed(final)


def wayback_url(timestamp, url):
    # "id_" returns the original bytes without the archive's toolbar.
    return f"https://web.archive.org/web/{timestamp}id_/{url}"


def archived_index_pages(fetcher, since_year):
    """Yields (timestamp, html) for one capture per month of the syllabus index."""
    params = {
        "url": f"cs.gmu.edu{INDEX_PATH}",
        "from": str(since_year),
        "output": "json",
        "fl": "timestamp",
        "filter": "statuscode:200",
        "collapse": "timestamp:6",
    }
    res = fetcher.get(requests.Request("GET", CDX, params=params).prepare().url)
    if not res:
        return
    rows = res.json()[1:]  # first row is the header
    for (timestamp,) in rows:
        page = fetcher.get(wayback_url(timestamp, f"{SITE}{INDEX_PATH}"))
        if page:
            yield timestamp, page.text


def archived_files(fetcher, term, retries=3):
    """Lists (timestamp, path) for every archived file in /media/syllabi/<Term>/.
    Used for terms whose listing page was never captured."""
    params = {
        "url": f"cs.gmu.edu/media/syllabi/{term.season}{term.year}/*",
        "output": "json",
        "fl": "timestamp,original",
        "filter": "statuscode:200",
        "collapse": "urlkey",
    }
    url = requests.Request("GET", CDX, params=params).prepare().url
    for attempt in range(retries):
        res = fetcher.get(url)
        try:
            rows = res.json()[1:] if res else []
            break
        except ValueError:
            # The archive sometimes answers with an HTML "try again later" page.
            time.sleep(fetcher.delay * 10 * (attempt + 1))
    else:
        return []
    return [(timestamp, unquote(urlsplit(original).path)) for timestamp, original in rows]


def live_index_page(fetcher, url=f"{SITE}{INDEX_PATH}"):
    res = fetcher.get(url)
    return res.text if res else None


# Seconds from one archived file to the next: a file can take three requests (its nearest copy, then where that
# leads), and the archive refuses from about 15 a minute on.
ARCHIVE_PACE = 15
ARCHIVE_PAUSES = (60, 120, 240)  # seconds; the archive refuses for a few minutes when it is asked too much
ARCHIVE_DOWN = 3  # files in a row without an answer: then it is down, and waiting for each would take hours


def fetch_file(fetcher, href, timestamp=None, sleep=time.sleep):
    """Downloads a syllabus file from the live site, falling back to the archive.
    Returns (bytes, source_url) or (None, source_url). Doesn't fall back to the archive
    when the live site's robots.txt forbids the address."""
    url = href if href.startswith("http") else f"{SITE}{href}"
    robots = getattr(fetcher, "robots", None)
    if robots and not robots.allowed(url):
        return None, url
    archived = url.startswith("https://web.archive.org/web/")
    if archived and url not in getattr(fetcher, "memo", ()):
        last = getattr(fetcher, "archive_at", None)
        if last is not None and time.monotonic() - last < ARCHIVE_PACE:
            sleep(ARCHIVE_PACE - (time.monotonic() - last))
        fetcher.archive_at = time.monotonic()
    res = fetcher.get(url, retries=1)
    if archived:
        for pause in ARCHIVE_PAUSES:
            if res is not None or not getattr(fetcher, "refused", False) or fetcher.unanswered >= ARCHIVE_DOWN:
                break
            sleep(pause)
            res = fetcher.get(url, retries=1)
        fetcher.unanswered = fetcher.unanswered + 1 if getattr(fetcher, "refused", False) else 0
    elif res is None:
        res = fetcher.get(wayback_url(timestamp or "2", url))
    return (res.content if res else None), url
