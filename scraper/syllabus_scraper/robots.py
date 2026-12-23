"""Follows each site's robots.txt: which addresses robots may read, and how long to wait between them.

Python's own urllib.robotparser doesn't know the "*" and "$" that GMU's sites use ("Disallow: /*?term="),
so the rules are read here, as RFC 9309 says: the group with our name, else "*"; the longest matching
rule wins, and Allow wins a tie. A site whose robots.txt is missing or can't be read is allowed.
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

    def _site(self, url):
        parts = urlsplit(url)
        site = f"{parts.scheme}://{parts.netloc}".lower()
        if site not in self.sites:
            self.sites[site] = parse(self._read(site))
        return site, self.sites[site]

    def _read(self, site):
        start, body = self.clock(), b""
        try:
            with self.session.get(f"{site}/robots.txt", timeout=(5, 10), stream=True) as res:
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
