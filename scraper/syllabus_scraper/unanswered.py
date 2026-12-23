"""Files that didn't answer: tried again in later runs, unless their whole site was down (fullcheck.py, discover.py)."""

import time

FAILURES_IN_A_ROW = 5  # then the site may be down (outage)
OUTAGE_WAITS = (60, 180, 300)  # seconds before asking a site again; after that, the rest waits for the next run
GIVE_UP_AFTER = 3  # runs in which a file didn't answer; then it counts as gone


def outage(fetcher, href, waits):
    """Asks for a file that was read before: "" when it answers, "over" when it does after a wait, "on" when it
    never does. Uses up `waits`, so all the waiting in one run has an end."""
    # The fragment isn't sent, but keeps the request from being answered by, or using up, the copy in fetcher.memo.
    again = f"{href}#again"
    if fetcher.get(again, retries=1) is not None:
        return ""
    while waits:
        time.sleep(waits.pop(0))
        if fetcher.get(again, retries=1) is not None:
            return "over"
    return "on"


class Unanswered:
    """Counts the runs in which a file didn't answer, but only once its site is known to be up, so that an outage
    never counts against the files. `save(key, times)` keeps the count."""

    def __init__(self, fetcher, save):
        self.fetcher, self.save = fetcher, save
        self.failed = {}  # files that didn't answer since one last did
        self.works = None  # the last file that did
        self.waits = list(OUTAGE_WAITS)
        self.down = False  # nothing answers any more: stop reading

    def missed(self, key, times):
        self.failed[key] = times
        if len(self.failed) < FAILURES_IN_A_ROW:
            return
        # Without a file that ever answered there is nothing to ask for. Then they do count, or the same five
        # would stop every run.
        trouble = outage(self.fetcher, self.works, self.waits) if self.works else "on"
        self.down = trouble == "on"
        if trouble and self.works:
            self.failed.clear()
        else:
            self._count()

    def answered(self, href):
        self.works = href
        self._count()

    def finish(self):
        if self.failed and not self.down and (not self.works or not outage(self.fetcher, self.works, [])):
            self._count()

    def _count(self):
        for key, times in self.failed.items():
            self.save(key, times)
        self.failed.clear()
