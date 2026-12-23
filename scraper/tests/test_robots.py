import io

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
        res.status_code, body = 200, b"a file"
        if url.endswith("/robots.txt"):
            answer = self.robots.get(url.split("/")[2], 404)
            if isinstance(answer, Exception):
                raise answer
            if isinstance(answer, int):
                res.status_code = answer
            else:
                body = answer.encode()
        res.raw = io.BytesIO(body)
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


@pytest.mark.parametrize("answer", [404, requests.ConnectionError("down"), "<!DOCTYPE html><html>Disallow: /</html>"])
def test_a_site_without_readable_rules_is_allowed(answer):
    assert robots(answer).allowed("https://x.edu/a")


@pytest.mark.parametrize("busy", [429, 503])
def test_a_busy_site_is_left_alone_until_it_gives_its_rules(busy):
    now, slept = [0.0], []

    def sleep(seconds):
        slept.append(seconds)
        now[0] += seconds

    site = Site({"x.edu": busy})
    rules = Robots(site, sleep=sleep, clock=lambda: now[0])
    assert not rules.allowed("https://x.edu/a")
    assert not rules.allowed("https://x.edu/b")
    assert len(site.asked) == 3 and sum(slept) == 40  # asked a few times, once
    site.robots["x.edu"] = "User-agent: *\nDisallow: /b"
    now[0] += 300
    assert rules.allowed("https://x.edu/a") and not rules.allowed("https://x.edu/b")
    now[0] += 3000
    assert rules.allowed("https://x.edu/a") and len(site.asked) == 4


def test_a_redirect_to_a_forbidden_address_is_not_read():
    class Moved(Site):
        def get(self, url, **kwargs):
            res = super().get(url, **kwargs)
            res.url = url.replace("/open", "/files/secret")
            return res

    site = Moved({"x.edu": "User-agent: *\nDisallow: /files/"})
    fetcher = sources.Fetcher(delay=0, session=site, robots=Robots(site))
    assert fetcher.get("https://x.edu/open") is None
    assert fetcher.get("https://x.edu/page").content == b"a file"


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


FILE = "https://x.edu/a.pdf"
ARCHIVED = sources.wayback_url("20200101000000", FILE)


def test_a_file_its_site_forbids_is_not_read_from_the_archive_instead():
    site = Site({"x.edu": "User-agent: *\nDisallow: /"})
    fetcher = sources.Fetcher(delay=0, session=site, robots=Robots(site))
    assert sources.fetch_file(fetcher, FILE, timestamp="20200101000000") == (None, FILE)
    assert site.asked == ["https://x.edu/robots.txt"]


def test_a_file_whose_site_is_down_is_still_read_from_the_archive():
    class Down(Site):
        def get(self, url, **kwargs):
            if url.startswith("https://x.edu/"):
                raise requests.ConnectionError("down")
            return super().get(url, **kwargs)

    site = Down({})
    fetcher = sources.Fetcher(delay=0, session=site, robots=Robots(site))
    assert sources.fetch_file(fetcher, FILE, timestamp="20200101000000") == (b"a file", FILE)
    assert ARCHIVED in site.asked


def test_only_the_first_500_kib_of_a_robots_txt_are_read():
    rules = robots("User-agent: *\nDisallow: /early\n" + "# filler\n" * 60000 + "Disallow: /late\n")
    assert not rules.allowed("https://x.edu/early")
    assert rules.allowed("https://x.edu/late")


def test_a_robots_txt_that_takes_too_long_counts_as_missing():
    ticks = iter([0, 1, 20])
    assert robots("User-agent: *\nDisallow: /\n" + "#" * 40000, clock=lambda: next(ticks)).allowed("https://x.edu/a")


def test_a_byte_order_mark_does_not_hide_the_first_group():
    assert not robots("\ufeffUser-agent: *\nDisallow: /secret").allowed("https://x.edu/secret")
    assert robots("\ufeff<!DOCTYPE html>\nUser-agent: *\nDisallow: /").allowed("https://x.edu/a")


def test_repeated_wildcards_match_like_one_and_stay_fast():
    rules = robots("User-agent: *\nDisallow: /a" + "*" * 40 + "b$")
    assert not rules.allowed("https://x.edu/a123b")
    assert rules.allowed("https://x.edu/a" + "x" * 200 + "c")
