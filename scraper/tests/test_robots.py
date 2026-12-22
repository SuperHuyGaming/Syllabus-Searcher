import pytest
import requests

from syllabus_scraper import search, sources
from syllabus_scraper.robots import Robots

GMU = """
User-agent: *
Allow: /core/*.css$
Disallow: /core/
Disallow: /*?page=
Disallow: /*?term=
Disallow: /*&term=
"""


class Site:
    """A session whose robots.txt answers come from {host: text or status or an error}."""

    def __init__(self, robots):
        self.robots = robots
        self.asked = []
        self.headers = {}

    def get(self, url, **kwargs):
        self.asked.append(url)
        res = requests.Response()
        res.status_code, res._content = 200, b"a file"
        if url.endswith("/robots.txt"):
            answer = self.robots.get(url.split("/")[2], 404)
            if isinstance(answer, Exception):
                raise answer
            if isinstance(answer, int):
                res.status_code = answer
            else:
                res._content = answer.encode()
        return res


def robots(text, **kwargs):
    return Robots(Site({"x.edu": text}), **kwargs)


@pytest.mark.parametrize("path, allowed", [
    ("/course_sections?code=HIST&term=202670", False),
    ("/course_sections?term=202670", False),
    ("/course_sections?code=HIST", True),
    ("/terms.html", True),
    ("/core/a.js", False),
    ("/core/a.css", True),  # the longer rule wins
    ("/core/a.css?v=2", False),  # "$" is the end of the address
    ("/syllabi/HIST%20100.pdf", True),
])
def test_rules_with_wildcards(path, allowed):
    assert robots(GMU).allowed("https://x.edu" + path) is allowed


def test_a_group_with_our_name_replaces_the_general_one():
    text = "User-agent: Googlebot\nDisallow: /a\n\nUser-agent: gmu-syllabus-searcher\nUser-agent: Other\nDisallow: /b\n\nUser-agent: *\nDisallow: /"
    rules = robots(text)
    assert [rules.allowed(f"https://x.edu/{p}") for p in "abc"] == [True, False, True]


def test_an_empty_rule_forbids_nothing_and_rules_for_other_robots_do_not_count():
    assert robots("User-agent: *\nDisallow:").allowed("https://x.edu/a")
    assert robots("User-agent: GPTBot\nDisallow: /").allowed("https://x.edu/a")


@pytest.mark.parametrize("answer", [404, 503, requests.ConnectionError("down"), "<!DOCTYPE html><html>Disallow: /</html>"])
def test_a_site_without_readable_rules_is_allowed(answer):
    assert robots(answer).allowed("https://x.edu/a")


def test_each_site_is_asked_once():
    site = Site({"x.edu": GMU})
    rules = Robots(site)
    for path in ("a", "b?page=2", "robots.txt"):
        rules.allowed(f"https://x.edu/{path}")
    assert site.asked == ["https://x.edu/robots.txt"]


def test_waits_the_time_a_site_asks_for_between_requests():
    now, slept = [100.0], []

    def sleep(seconds):
        slept.append(seconds)
        now[0] += seconds

    rules = Robots(Site({"x.edu": "User-agent: *\nCrawl-delay: 10", "slow.edu": "User-agent: *\nCrawl-delay: 9999"}),
                   sleep=sleep, clock=lambda: now[0])
    rules.wait("https://x.edu/a")
    now[0] += 4
    rules.wait("https://x.edu/b")
    rules.wait("https://free.edu/a")
    rules.wait("https://free.edu/b")
    assert slept == [6]
    rules.wait("https://slow.edu/a")
    rules.wait("https://slow.edu/b")
    assert slept == [6, 30]  # no single site may hold up the run


def test_the_fetcher_does_not_ask_for_a_forbidden_page():
    site = Site({"english.gmu.edu": GMU})
    fetcher = sources.Fetcher(delay=0, session=site, robots=Robots(site))
    assert fetcher.get("https://english.gmu.edu/course_sections?code=ENGH&term=202670") is None
    site.get = lambda url, **kw: pytest.fail(f"asked for {url}")
    assert fetcher.get("https://english.gmu.edu/courses?page=2") is None


def test_search_skips_a_forbidden_file_without_rejecting_it():
    site = Site({"english.gmu.edu": "User-agent: *\nDisallow: /files/"})

    class Store:
        db = {"search_rejects": type("Rejects", (), {"find_one": lambda self, q: None})()}

        def is_curated(self, url):
            return False

        def file_for(self, url):
            return None

    reasons = {}
    outcome = search._process_result(
        Store(), site, {"link": "https://english.gmu.edu/files/engh101.pdf"}, school="gmu", display_code="ENGH 101",
        compact_code="ENGH101", delay=0, sleep=lambda _: None, now=None, seen_urls=set(), seen_hashes=set(),
        reasons=reasons, robots=Robots(site))
    assert outcome == "skipped"
    assert list(reasons) == ["robots.txt"]
    assert site.asked == ["https://english.gmu.edu/robots.txt"]
