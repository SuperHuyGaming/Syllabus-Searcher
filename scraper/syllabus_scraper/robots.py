"""Follows each site's robots.txt: which addresses robots may read, and how long to wait between them.

Python's own urllib.robotparser doesn't know the "*" and "$" that GMU's sites use ("Disallow: /*?term="),
so the rules are read here, as RFC 9309 says: the group with our name, else "*"; the longest matching
rule wins, and Allow wins a tie. A site without a robots.txt is allowed. One that answers it with "busy" or
an error of its own (429, 5xx) is left alone, and asked again after RECHECK seconds.
"""

import logging
import re
import time
from urllib.parse import unquote, urlsplit

import requests

log = logging.getLogger("scraper")

AGENT = "gmu-syllabus-searcher"  # the name in sources.USER_AGENT
MAX_DELAY = 30  # seconds; the longest Crawl-delay we wait
MAX_BYTES = 500 * 1024  # RFC 9309: read at most 500 KiB of a robots.txt
DEADLINE = 15  # seconds in total to fetch and read one robots.txt
CHUNK = 16 * 1024
RECHECK = 300  # seconds
BUSY_WAITS = (10, 30)  # seconds before asking a busy site for its robots.txt again
EVERYTHING = [(False, 1, re.compile("/"))]
LINE = re.compile(r"\s*(user-agent|allow|disallow|crawl-delay)\s*:\s*([^#]*)", re.I)


def _pattern(rule):
    # "**" means the same as "*", but as a pattern it gets very slow.
    collapsed = re.sub(r"\*+", "*", unquote(rule).removesuffix("$"))
    body = "".join(".*" if c == "*" else re.escape(c) for c in collapsed)
    return re.compile(body + ("$" if rule.endswith("$") else ""), re.S)


def parse(text, agent=AGENT):
    """([(allowed, rule length, pattern)], delay in seconds) for our agent."""
    groups, names, in_rules = {}, [], False
    for line in text.lstrip("\ufeff").splitlines():
        m = LINE.match(line)
        if not m:
            continue
        key, value = m.group(1).lower(), m.group(2).strip()
        if key == "user-agent":
            if in_rules:
                names, in_rules = [], False
            names.append(value.lower())
            groups.setdefault(value.lower(), [])
            continue
        in_rules = True
        for name in names:
            groups[name].append((key, value))
    rules, delay = [], 0
    for key, value in groups.get(agent, groups.get("*", [])):
        if key == "crawl-delay":
            if re.fullmatch(r"\d+(\.\d+)?", value):
                delay = min(float(value), MAX_DELAY)
        elif value:
            rules.append((key == "allow", len(value), _pattern(value)))
    return rules, delay


class Robots:
    def __init__(self, session=None, sleep=time.sleep, clock=time.monotonic):
        self.session = session or requests.Session()
        self.sleep = sleep
        self.clock = clock
        self.sites = {}  # "https://host" -> parse()
        self.last = {}  # "https://host" -> when we last asked it for something
        self.again = {}  # "https://host" -> when to ask for its robots.txt again, for a site that was busy

    def _site(self, url):
        parts = urlsplit(url)
        site = f"{parts.scheme}://{parts.netloc}".lower()
        if site not in self.sites or self.clock() >= self.again.get(site, float("inf")):
            text = self._read(site)
            for pause in BUSY_WAITS if site not in self.again else ():
                if text is not None:
                    break
                self.sleep(pause)
                text = self._read(site)
            self.again.pop(site, None)
            if text is None:
                log.warning("%s didn't give its robots.txt; not reading that site for %d minutes", site, RECHECK // 60)
                self.again[site] = self.clock() + RECHECK
            self.sites[site] = (EVERYTHING, 0) if text is None else parse(text)
        return site, self.sites[site]

    def _read(self, site):
        """The rules, "" for none, or None when the site is up but can't say now. A site that doesn't answer at
        all has none: nothing can be read there either, and the archive's copies of dead sites stay readable."""
        start, body = self.clock(), b""
        try:
            with self.session.get(f"{site}/robots.txt", timeout=(5, 10), stream=True) as res:
                if res.status_code == 429 or res.status_code >= 500:
                    return None
                if res.status_code != 200:
                    return ""
                for chunk in res.iter_content(CHUNK):
                    if self.clock() - start > DEADLINE:
                        return ""
                    body += chunk
                    if len(body) >= MAX_BYTES:
                        break
        except requests.RequestException:
            return ""
        text = body[:MAX_BYTES].decode("utf-8-sig", errors="replace")
        return "" if text.lstrip().startswith("<") else text  # a web page, not rules

    def allowed(self, url):
        parts = urlsplit(url)
        path = unquote(parts.path or "/") + (f"?{unquote(parts.query)}" if parts.query else "")
        if path == "/robots.txt":
            return True
        site, (rules, _) = self._site(url)
        matching = [(length, allow) for allow, length, pattern in rules if pattern.match(path)]
        if not matching or max(matching)[1]:
            return True
        log.info("robots.txt of %s doesn't allow %s", site, path)
        return False

    def wait(self, url):
        """Waits until the site's Crawl-delay since our last request there has passed."""
        site, (_, delay) = self._site(url)
        if delay:
            left = self.last.get(site, float("-inf")) + delay - self.clock()
            if left > 0:
                self.sleep(left)
            self.last[site] = self.clock()
