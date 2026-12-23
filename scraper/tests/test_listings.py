from dataclasses import replace

from syllabus_scraper import listings
from syllabus_scraper.listings import Listed
from syllabus_scraper.parse import Row, Term

PDF = b"%PDF-1.4 Grading: Homework 20% Quizzes 30% Final Exam 50%. Attendance is expected at every class meeting. " + b"x" * 200


def listed(code, term, section="001", href=None, names=("Smith",)):
    href = href or f"https://example.edu/{code}-{section}-{term.season}{term.year}.pdf"
    return Listed(Row(codes=[code], section=section, title="", instructors=list(names), href=href, term=term,
                      source="test"))


SPRING, FALL = Term("Spring", 2020), Term("Fall", 2021)


def test_choose_drops_repeats_and_keeps_every_math_syllabus():
    items = [
        listed("MATH113", SPRING, "001"),
        listed("MATH113", SPRING, "001"),  # same URL
        listed("MATH113", SPRING, "001", href="https://example.edu/other-name.pdf"),  # same section, other file
        listed("MATH113", FALL, "002"),
        listed("MATH113", SPRING, "N/A", href="https://example.edu/a.pdf"),
        listed("MATH113", SPRING, "N/A", href="https://example.edu/b.pdf"),  # no section: can't tell, keep both
    ]
    chosen = listings.choose(items)
    assert [(i.row.term.label, i.row.section) for i in chosen] == [
        ("Spring 2020", "001"), ("Fall 2021", "002"), ("Spring 2020", "N/A"), ("Spring 2020", "N/A")]


def test_choose_keeps_only_the_newest_syllabus_of_other_subjects():
    items = [listed("HEAL325", SPRING), listed("HEAL325", FALL, "002"), listed("HEAL325", FALL, "003"),
             listed("EDUC500", SPRING)]
    chosen = listings.choose(items)
    assert [(i.row.codes[0], i.row.term.label, i.row.section) for i in chosen] == [
        ("HEAL325", "Fall 2021", "002"), ("EDUC500", "Spring 2020", "001")]


def test_the_biggest_courses_keep_the_newest_syllabus_of_five_professors():
    term = lambda year: Term("Fall", year)  # noqa: E731
    items = [listed("IT104", term(2024 - n), f"00{n}", names=(name,)) for n, name in enumerate(
        ["Ada, A", "Bo, B", "Ada, A", "Cy, C", "Di, D", "Ed, E"])]
    items += [listed("IT104", term(2015), "009", names=("Old, O",)), listed("IT105", term(2024)), listed("IT105", term(2023), "002", names=("Bo, B",))]
    assert [(i.row.codes[0], i.row.term.year, i.row.instructors[0]) for i in listings.choose(items)] == [
        ("IT104", 2024, "Ada, A"), ("IT104", 2023, "Bo, B"), ("IT104", 2021, "Cy, C"), ("IT104", 2020, "Di, D"),
        ("IT104", 2019, "Ed, E"), ("IT105", 2024, "Smith")]
    # A course with nothing recent still keeps its newest one, and only that.
    old = [listed("IT104", term(2015), names=("Old, O",)), listed("IT104", term(2014), names=("Older, O",))]
    assert [i.row.term.year for i in listings.choose(old)] == [2015]


def test_one_professor_spelled_three_ways_takes_one_place_and_staff_none():
    names = ["Zhu, Ziwei", "Zhu, Z", "Zhu", "Staff", "Bo, B", "Cy, C", "Di, D", "Ed, E", "Flo, F"]
    items = [listed("IT104", Term("Fall", 2026 - n), f"00{n}", names=(name,)) for n, name in enumerate(names)]
    kept = lambda items: [i.row.instructors[0] for i in listings.choose(items)]  # noqa: E731
    assert kept(items) == ["Zhu, Ziwei", "Bo, B", "Cy, C", "Di, D", "Ed, E"]
    # The newest syllabus always stays, whoever it is by.
    assert kept(items[3:6]) == ["Staff", "Bo, B", "Cy, C"]


def test_a_big_course_with_nothing_yet_gets_the_newest_file_from_a_fill_only_source():
    items = [listed("ACCT203", Term("Fall", 2019), names=("Ada, A",)), listed("ACCT203", Term("Fall", 2024), names=("Bo, B",))]
    assert [i.row.term.year for i in listings.choose(items, share=True)] == [2024]


def test_a_dead_file_of_a_big_course_is_replaced_by_the_same_professors_older_one(monkeypatch):
    dead = listed("IT104", Term("Fall", 2024), names=("Ada, A",))
    bo = listed("IT104", Term("Fall", 2023), names=("Bo, B",))
    older = listed("IT104", Term("Fall", 2022), names=("Ada, A",))
    fake_fetch(monkeypatch)
    monkeypatch.setattr(listings.sources, "fetch_file",
                        lambda fetcher, href, timestamp=None: (None if href == dead.row.href else PDF, href))
    store = FakeStore()
    store.files[bo.row.href] = ("bo", "application/pdf")
    counts = listings.save_all(store, None, [dead, bo, older])
    assert (counts["saved"], counts["exists"]) == (1, 1)
    assert older.row.href in store.files


def test_saving_for_a_big_course_replaces_only_the_same_professors_older_syllabus(monkeypatch):
    fake_fetch(monkeypatch)
    have = lambda year, who, **more: {"termKey": f"{year}-3", "termLabel": f"Fall {year}", "instructors": [who],  # noqa: E731
                                      "sourceUrl": f"https://example.edu/{who}{year}.pdf", **more}
    offerings = [have(2022, "Ada, A"), have(2021, "Bo, B")]
    store = FakeStore(offerings={"IT104": offerings})
    # Another professor's older syllabus joins them; an older one of the same professor doesn't.
    assert listings.save_one(store, None, listed("IT104", Term("Fall", 2020), names=("Cy, C",))) == "saved"
    assert listings.save_one(store, None, listed("IT104", Term("Fall", 2019), names=("Ada, A",))) == "skipped"
    assert store.removed == []
    # A newer one of the same professor takes the place of the older one.
    store.offerings["IT104"] = [have(2024, "Ada, A"), *offerings]
    listings.remove_older(store, "IT104", Term("Fall", 2024))
    assert store.removed == [offerings[0]]


class FakeStore:
    def __init__(self, offerings=None, full=False):
        self.offerings = offerings or {}
        self.full = full
        self.files, self.linked, self.saved_files = {}, {}, {}
        self.saved, self.texts, self.summaries, self.removed = [], {}, {}, []
        self.unlisted = set()

    def is_curated(self, url):
        return url.endswith("curated.pdf")

    def file_for(self, url):
        return self.files.get(url)

    def drop_if_unlisted(self, file_id):
        if file_id not in self.unlisted:
            return False
        self.files = {url: saved for url, saved in self.files.items() if saved[0] != file_id}
        return True

    def course_offerings(self, code):
        return self.offerings.get(code, [])

    def remove_offering(self, offering):
        self.removed.append(offering)

    def content_type(self, data, url):
        if data.startswith(b"%PDF-"):
            return "application/pdf"
        if data.lstrip().lower().startswith((b"<!doctype html", b"<html")):
            return "text/html; charset=utf-8"
        return None

    def save_file(self, data, url, content_type):
        if self.full:
            return None
        file_id = f"{len(self.files):024x}"
        self.files[url] = (file_id, content_type)
        self.saved_files[url] = (file_id, len(data))
        return file_id

    def link_file(self, url, content_type, length=0, filename=None):
        file_id = f"{len(self.files):024x}"
        self.files[url] = (file_id, content_type)
        self.linked[url] = (file_id, content_type, length)
        return file_id

    def course_title(self, code):
        return "Calculus" if code == "MATH113" else None

    def save_offering(self, dept, code, row, file_id, content_type, url):
        self.saved.append((dept, code, row.title, file_id, url))

    def save_text(self, file_id, doc):
        self.texts[file_id] = doc

    def add_text_codes(self, file_id, codes):
        if file_id in self.texts:
            self.texts[file_id]["codes"] = sorted({*self.texts[file_id].get("codes", []), *codes})

    def save_summary(self, file_id, summary, provider):
        self.summaries[file_id] = (provider, summary)


def fake_fetch(monkeypatch, data=PDF):
    calls = []

    def fetch_file(fetcher, href, timestamp=None):
        calls.append((href, timestamp))
        return data, href

    monkeypatch.setattr(listings.sources, "fetch_file", fetch_file)
    monkeypatch.setattr(listings, "extract_text", lambda data, ct: data.decode("latin-1"))
    return calls


def test_save_one_keeps_a_copy_text_and_rule_summary(monkeypatch):
    calls = fake_fetch(monkeypatch)
    store = FakeStore()
    item = listed("MATH113", SPRING, href="https://math.gmu.edu/syllabi/S18/113-001%20-%20Smith.pdf")
    item.timestamp = "20200101000000"
    assert listings.save_one(store, None, item) == "saved"
    assert calls == [("https://math.gmu.edu/syllabi/S18/113-001%20-%20Smith.pdf", "20200101000000")]
    (dept, code, title, file_id, url), = store.saved
    assert (dept, code, title) == ("MATH", "MATH113", "Calculus")
    assert url == "https://math.gmu.edu/syllabi/S18/113-001 - Smith.pdf"  # decoded, like the CS source
    assert store.texts[file_id]["codes"] == ["MATH113"] and store.texts[file_id]["termKey"] == SPRING.key
    provider, summary = store.summaries[file_id]
    assert provider == "rules" and summary["grading"][0] == {"item": "Homework", "weight": "20%"}
    # A second run finds the file and does nothing.
    assert listings.save_one(store, None, item) == "exists"
    assert len(calls) == 1


def test_save_one_skips_curated_and_non_files(monkeypatch):
    fake_fetch(monkeypatch, data=b"PK\x03\x04 a docx")
    store = FakeStore()
    assert listings.save_one(store, None, listed("MATH113", SPRING, href="https://x.edu/curated.pdf")) == "exists"
    assert listings.save_one(store, None, listed("MATH113", SPRING)) == "unusable"
    assert store.saved == []


def test_newer_syllabus_replaces_older_scraped_ones_outside_keep_all(monkeypatch):
    fake_fetch(monkeypatch)
    older = {"PK": "COURSE#HEAL325", "SK": "TERM#2020-1#SEC#001#a", "termKey": SPRING.key, "termLabel": "Spring 2020",
             "source": "gmu-cehd", "sourceUrl": "https://x.edu/old.pdf", "code": "HEAL325", "fileId": "a"}
    upload = {**older, "SK": "TERM#2019-3#SEC#001#b", "termKey": "2019-3", "source": "upload"}
    store = FakeStore({"HEAL325": [older, upload]})
    assert listings.save_one(store, None, listed("HEAL325", FALL)) == "saved"
    assert store.removed == [older]  # the student upload stays

    store = FakeStore({"HEAL325": [{**older, "termKey": FALL.key}]})
    assert listings.save_one(store, None, listed("HEAL325", SPRING)) == "skipped"
    assert store.saved == []


def test_save_all_stops_at_the_limit_and_when_storage_is_full(monkeypatch):
    fake_fetch(monkeypatch)
    items = [listed("MATH113", SPRING, s) for s in ("001", "002", "003")]
    counts = listings.save_all(FakeStore(), None, items, limit=2)
    assert counts == {"saved": 2, "exists": 0, "skipped": 0}

    counts = listings.save_all(FakeStore(full=True), None, items)
    assert counts["saved"] == 0 and counts["full"] is True


def test_unusable_newer_file_keeps_the_older_copy(monkeypatch):
    fake_fetch(monkeypatch, data=b"PK a docx")
    older = {"PK": "COURSE#GGS300", "SK": "TERM#2020-1#SEC#001#a", "termKey": SPRING.key, "termLabel": "Spring 2020",
             "source": "gmu-cos", "sourceUrl": "https://x.edu/old.pdf", "code": "GGS300", "fileId": "a"}
    store = FakeStore({"GGS300": [older]})
    assert listings.save_one(store, None, listed("GGS300", FALL)) == "unusable"
    assert store.removed == []


def test_save_all_falls_back_to_the_next_newest_file(monkeypatch):
    calls = []

    def fetch(fetcher, href, timestamp=None):
        calls.append(href)
        return (b"PK a docx" if href.endswith(".docx") else PDF), None

    monkeypatch.setattr(listings.sources, "fetch_file", fetch)
    newest = listed("GGS300", FALL, href="https://x.edu/ggs300-fall.docx")
    middle = listed("GGS300", Term("Spring", 2021), href="https://x.edu/ggs300-spring.pdf")
    oldest = listed("GGS300", SPRING, href="https://x.edu/ggs300-old.pdf")
    store = FakeStore()
    counts = listings.save_all(store, None, [oldest, newest, middle])
    assert counts == {"saved": 1, "exists": 0, "skipped": 0}
    assert calls == ["https://x.edu/ggs300-fall.docx", "https://x.edu/ggs300-spring.pdf"]
    assert [code for _, code, *_ in store.saved] == ["GGS300"]

    # Every file unusable: counted once as skipped.
    calls.clear()
    bad = [listed("GGS301", FALL, href="https://x.edu/a.docx"), listed("GGS301", SPRING, href="https://x.edu/b.docx")]
    assert listings.save_all(FakeStore(), None, bad) == {"saved": 0, "exists": 0, "skipped": 1}


def test_save_one_link_only_links_without_saving_bytes_and_ignores_full_storage(monkeypatch):
    calls = fake_fetch(monkeypatch)
    url = "https://d101vc9winf8ln.cloudfront.net/syllabuses/115992/original/HIST121.pdf"
    older = {"PK": "COURSE#HIST121", "SK": "TERM#2020-1#SEC#001#a", "termKey": SPRING.key, "termLabel": "Spring 2020",
             "source": "gmu-chss", "sourceUrl": "https://d101vc9winf8ln.cloudfront.net/syllabuses/1/original/old.pdf",
             "code": "HIST121", "fileId": "a"}
    store = FakeStore({"HIST121": [older]}, full=True)
    item = listed("HIST121", FALL, href=url)

    assert listings.save_one(store, None, item, link_only=True) == "saved"
    assert calls == [(url, None)]
    assert store.saved_files == {}
    assert url in store.linked
    file_id, content_type, length = store.linked[url]
    assert content_type == "application/pdf" and length == len(PDF)
    assert store.removed == [older]
    assert store.saved == [("HIST", "HIST121", "HIST 121", file_id, url)]
    assert store.texts[file_id]["codes"] == ["HIST121"]
    assert store.summaries[file_id][0] == "rules"

    # Re-run finds the linked file via file_for and does not re-download.
    assert listings.save_one(store, None, item, link_only=True) == "exists"
    assert len(calls) == 1


def test_save_one_link_only_still_validates_type_size_and_mentions_course(monkeypatch):
    store = FakeStore(full=True)
    fake_fetch(monkeypatch, data=b"PK\x03\x04 a docx")
    assert listings.save_one(store, None, listed("HIST121", FALL), link_only=True) == "unusable"

    fake_fetch(monkeypatch, data=b"%PDF-" + b"x" * listings.MAX_FILE_BYTES)
    assert listings.save_one(store, None, listed("HIST121", FALL), link_only=True) == "unusable"

    fake_fetch(monkeypatch, data=b"<html><body>Department home page</body></html>")
    assert listings.save_one(store, None, listed("HIST121", FALL), link_only=True) == "unusable"
    assert store.linked == {} and store.saved == []


def test_a_page_whose_course_was_checked_by_hand_need_not_name_it(monkeypatch):
    fake_fetch(monkeypatch, data=b"<html><body>Letterpress Printing. Grading: projects.</body></html>")
    item = listed("AVT347", FALL)
    assert listings.save_one(FakeStore(), None, item) == "unusable"
    assert listings.save_one(FakeStore(), None, replace(item, checked=True)) == "saved"
    again = listed("AVT348", FALL, href=item.row.href)
    # Still true after the same file is listed for a second course.
    assert [i.checked for i in listings.dedupe([replace(item, checked=True), again])] == [True]


def test_save_all_link_only_passes_flag_to_primary_and_backup(monkeypatch):
    def fetch(fetcher, href, timestamp=None):
        return (b"PK   a docx" if href.endswith(".docx") else PDF), None

    monkeypatch.setattr(listings.sources, "fetch_file", fetch)
    monkeypatch.setattr(listings, "extract_text", lambda data, ct: data.decode("latin-1"))
    newest = listed("HIST121", FALL, href="https://d101vc9winf8ln.cloudfront.net/syllabuses/2/original/a.docx")
    backup = listed("HIST121", SPRING, href="https://d101vc9winf8ln.cloudfront.net/syllabuses/1/original/b.pdf")
    store = FakeStore(full=True)

    counts = listings.save_all(store, None, [backup, newest], link_only=True)
    assert counts == {"saved": 1, "exists": 0, "skipped": 0}
    assert store.saved_files == {}
    assert "https://d101vc9winf8ln.cloudfront.net/syllabuses/1/original/b.pdf" in store.linked



def test_save_all_stops_when_room_runs_out(monkeypatch):
    from syllabus_scraper import listings as L
    from syllabus_scraper.parse import Row, Term

    items = [L.Listed(Row(codes=[f"gatech:CS{1000 + n}"], section="A", title="", instructors=["Staff"],
                          href=f"https://syllabus.gatech.edu/{n}.pdf", term=Term("Fall", 2026), source="t"))
             for n in range(60)]
    monkeypatch.setattr(L, "save_one", lambda *a, **k: "saved")
    asked = []

    def room_left():
        asked.append(1)
        return False

    counts = L.save_all(object(), None, items, room_left=room_left)
    assert counts["saved"] == L.ROOM_CHECK_EVERY and counts["full"] is True
    assert len(asked) == 1


def test_save_one_fill_only_skips_existing_saves_empty_and_never_removes_older(monkeypatch):
    calls = fake_fetch(monkeypatch)
    remove_calls = []
    real_remove_older = listings.remove_older

    def spy_remove_older(store, code, term, source=""):
        remove_calls.append((code, term))
        return real_remove_older(store, code, term, source)

    monkeypatch.setattr(listings, "remove_older", spy_remove_older)

    existing = {
        "PK": "COURSE#ACCT203", "SK": "TERM#2020-1#SEC#001#a", "termKey": SPRING.key,
        "termLabel": "Spring 2020", "source": "gmu-discover",
        "sourceUrl": "https://mason.gmu.edu/~prof/acct203.pdf", "code": "ACCT203", "fileId": "a",
    }
    store = FakeStore({"ACCT203": [existing]})

    # (1) Skipped when course already has any syllabus (even an older term), without fetching or removing.
    master_acct = listed("ACCT203", Term("Fall", 2026), section="All",
                         href="https://business.gmu.edu/acct-203-master.pdf", names=("Staff",))
    assert listings.save_one(store, None, master_acct, fill_only=True) == "skipped"
    assert calls == []
    assert store.saved == []
    assert store.removed == []
    assert remove_calls == []

    # A cross-listed master syllabus is saved only for the course that has none.
    cross = Listed(Row(codes=["MSF732", "ACCT203"], section="All", title="Cross",
                       instructors=["Staff"], href="https://business.gmu.edu/cross.pdf",
                       term=Term("Fall", 2026), source="gmu-business"))
    assert listings.save_one(store, None, cross, fill_only=True) == "saved"
    assert [code for _, code, *_ in store.saved] == ["MSF732"]
    assert remove_calls == []
    calls.clear()
    store.saved.clear()

    # (2) Saved when course has no syllabus yet, and (3) remove_older is never called.
    master_fian = listed("FNAN303", Term("Fall", 2026), section="All",
                         href="https://business.gmu.edu/fnan-303-master.pdf", names=("Staff",))
    assert listings.save_one(store, None, master_fian, fill_only=True) == "saved"
    assert len(calls) == 1
    assert len(store.saved) == 1 and store.saved[0][1] == "FNAN303"
    assert remove_calls == []

    # Later, a newer real syllabus from another source replaces the master one normally.
    _, _, _, file_id, url = store.saved[0]
    store.offerings["FNAN303"] = [{
        "PK": "COURSE#FNAN303", "SK": f"TERM#2026-3#SEC#All#{file_id}",
        "termKey": "2026-3", "termLabel": "Fall 2026", "source": "gmu-business",
        "sourceUrl": url, "code": "FNAN303", "fileId": file_id,
    }]
    real_fian = listed("FNAN303", Term("Spring", 2027), section="001",
                       href="https://mason.gmu.edu/~prof/fnan303-s27.pdf", names=("Doe, Jane",))
    assert listings.save_one(store, None, real_fian) == "saved"
    assert len(remove_calls) == 1
    assert len(store.removed) == 1 and store.removed[0]["source"] == "gmu-business"


def test_save_all_fill_only_passes_flag_to_primary_and_backup(monkeypatch):
    def fetch(fetcher, href, timestamp=None):
        return (b"PK   a docx" if href.endswith(".docx") else PDF), None

    monkeypatch.setattr(listings.sources, "fetch_file", fetch)
    monkeypatch.setattr(listings, "extract_text", lambda data, ct: data.decode("latin-1"))
    remove_calls = []
    monkeypatch.setattr(listings, "remove_older", lambda *a: remove_calls.append(a))

    existing = {
        "PK": "COURSE#ACCT203", "SK": "TERM#2019-3#SEC#001#a", "termKey": "2019-3",
        "termLabel": "Fall 2019", "source": "gmu-discover",
        "sourceUrl": "https://mason.gmu.edu/~prof/acct203.pdf", "code": "ACCT203", "fileId": "a",
    }
    store = FakeStore({"ACCT203": [existing]})
    items = [
        listed("ACCT203", Term("Fall", 2026), href="https://business.gmu.edu/acct-203.pdf"),
        listed("MKTG303", Term("Fall", 2026), href="https://business.gmu.edu/mktg-303.docx"),
        listed("MKTG303", Term("Spring", 2026), href="https://business.gmu.edu/mktg-303.pdf"),
    ]
    counts = listings.save_all(store, None, items, fill_only=True)
    assert counts == {"saved": 1, "exists": 0, "skipped": 1}
    assert [code for _, code, *_ in store.saved] == ["MKTG303"]
    assert remove_calls == []
class KeepStore:
    def __init__(self, full=False):
        self.full, self.saved, self.linked = full, [], []

    def save_file(self, data, url, content_type):
        if self.full:
            return None
        self.saved.append(url)
        return "copy"

    def link_file(self, url, content_type, length=0, filename=None):
        self.linked.append(url)
        return "link"


def test_keep_file_copies_web_pages_even_for_link_only_sources():
    store = KeepStore()
    assert listings.keep_file(store, b"<html>", "https://x.gmu.edu/a.html", "text/html; charset=utf-8", link_only=True) == "copy"
    assert listings.keep_file(store, b"%PDF", "https://x.net/a.pdf", "application/pdf", link_only=True) == "link"
    assert listings.keep_file(store, b"%PDF", "https://x.net/b.pdf", "application/pdf") == "copy"


def test_keep_file_links_a_page_when_storage_is_full_but_copied_sources_report_full():
    store = KeepStore(full=True)
    assert listings.keep_file(store, b"<html>", "https://x.gmu.edu/a.html", "text/html", link_only=True) == "link"
    assert listings.keep_file(store, b"<html>", "https://x.gmu.edu/b.html", "text/html") is None


def test_a_file_shared_by_checked_courses_is_kept_for_all_of_them():
    shared = "https://coscc.science.gmu.edu/wp-content/uploads/2026/08/CSI676_STAT656.pdf"
    first = listed("CSI676", FALL, section="001", href=shared)
    second = listed("STAT656", FALL, section="001", href=shared)
    assert [item.row.codes for item in listings.dedupe([first, second])] == [["CSI676"]], "a source that doesn't check each course"
    deduped = listings.dedupe([first, second], share=True)
    assert len(deduped) == 1
    assert deduped[0].row.codes == ["CSI676", "STAT656"]
    assert first.row.codes == ["CSI676"], "does not mutate input rows"


def test_save_all_saves_same_run_cross_listed_courses_together(monkeypatch):
    calls = fake_fetch(monkeypatch)
    shared = "https://coscc.science.gmu.edu/wp-content/uploads/2026/08/CSI676_STAT656.pdf"
    items = [listed("CSI676", FALL, href=shared), listed("STAT656", FALL, href=shared)]
    store = FakeStore()
    counts = listings.save_all(store, None, items, fill_only=True)
    assert counts == {"saved": 1, "exists": 0, "skipped": 0}
    assert len(calls) == 1
    assert [(dept, code) for dept, code, *_ in store.saved] == [("CSI", "CSI676"), ("STAT", "STAT656")]
    file_id = store.saved[0][3]
    assert store.saved[1][3] == file_id
    assert store.texts[file_id]["codes"] == ["CSI676", "STAT656"]


def test_fill_only_reuses_saved_file_for_uncovered_cross_listed_course(monkeypatch):
    calls = fake_fetch(monkeypatch)
    shared = "https://coscc.science.gmu.edu/wp-content/uploads/2026/08/GEOL658_CHEM658.pdf"
    store = FakeStore()
    # Run 1: GEOL658 gets saved first.
    assert listings.save_one(store, None, listed("GEOL658", FALL, href=shared), fill_only=True) == "saved"
    _, _, _, file_id, url = store.saved[0]
    geol_offering = {
        "PK": "COURSE#GEOL658", "SK": f"TERM#2021-3#SEC#001#{file_id}",
        "termKey": FALL.key, "termLabel": "Fall 2021", "source": "gmu-coscc",
        "sourceUrl": url, "code": "GEOL658", "fileId": file_id,
    }
    store.offerings["GEOL658"] = [geol_offering]
    assert len(calls) == 1 and len(store.saved_files) == 1

    # Run 2: CHEM658 is missing and shares the saved file -> adds offering without downloading/storing again.
    assert listings.save_one(store, None, listed("CHEM658", FALL, href=shared), fill_only=True) == "saved"
    assert len(calls) == 1, "must not re-download"
    assert len(store.saved_files) == 1, "must not re-store"
    assert store.removed == []
    assert [code for _, code, *_ in store.saved] == ["GEOL658", "CHEM658"]
    assert store.saved[1][3] == file_id
    assert store.texts[file_id]["codes"] == ["CHEM658", "GEOL658"]

    # If CHEM658 now has an offering (e.g. an upload), fill_only does nothing.
    store.offerings["CHEM658"] = [{**geol_offering, "PK": "COURSE#CHEM658", "code": "CHEM658", "source": "upload"}]
    assert listings.save_one(store, None, listed("CHEM658", FALL, href=shared), fill_only=True) == "exists"
    assert len(store.saved) == 2

    # Curated file is never touched, even when the wanted course has no offering.
    curated = "https://coscc.science.gmu.edu/wp-content/uploads/2026/08/curated.pdf"
    store.files[curated] = ("c" * 24, "application/pdf")
    assert listings.save_one(store, None, listed("PHYS658", FALL, href=curated), fill_only=True) == "exists"
    assert len(store.saved) == 2

    # Non-fill-only sources keep returning "exists" unchanged when a file already exists.
    assert listings.save_one(store, None, listed("BIOL658", FALL, href=shared), fill_only=False) == "exists"
    assert len(store.saved) == 2


def test_store_add_text_codes_updates_syllabus_text_sorted():
    from syllabus_scraper.store import Store
    from tests.test_text_cluster import FakeDb

    store = Store.__new__(Store)
    store.text_db = FakeDb()
    store.text_db["syllabus_text"].replace_one({"_id": "f1"}, {"_id": "f1", "codes": ["GEOL658"], "text": "x"}, upsert=True)
    store.add_text_codes("f1", ["CHEM658", "GEOL658"])
    assert store.text_db["syllabus_text"].docs["f1"]["codes"] == ["CHEM658", "GEOL658"]
    # Missing text document is ignored rather than creating a partial record.
    store.add_text_codes("missing", ["CHEM658"])
    assert "missing" not in store.text_db["syllabus_text"].docs


def older_offering(code="HEAL325", source="gmu-cehd"):
    return {"PK": f"COURSE#{code}", "SK": "TERM#2020-1#SEC#001#a", "termKey": SPRING.key, "termLabel": "Spring 2020",
            "source": source, "sourceUrl": "https://x.edu/old.pdf", "code": code, "fileId": "a"}


def test_the_older_syllabus_stays_when_saving_the_newer_one_fails(monkeypatch):
    fake_fetch(monkeypatch)
    store = FakeStore({"HEAL325": [older_offering()]})

    def no_answer(*args, **kwargs):
        raise ConnectionError("no answer")

    store.save_offering = no_answer
    try:
        listings.save_one(store, None, listed("HEAL325", FALL))
    except ConnectionError:
        pass
    assert store.removed == []


def test_a_file_no_course_lists_is_saved_again(monkeypatch):
    calls = fake_fetch(monkeypatch)
    store = FakeStore()
    item = listed("HEAL325", FALL)
    store.files["https://example.edu/HEAL325-001-Fall2021.pdf"] = ("half-saved", "application/pdf")
    assert listings.save_one(store, None, item) == "exists"
    store.unlisted.add("half-saved")
    assert listings.save_one(store, None, item) == "saved"
    assert [code for _, code, *_ in store.saved] == ["HEAL325"] and len(calls) == 1


def cross_listed(codes, term, href):
    return Listed(Row(codes=codes, section="001", title="", instructors=["Smith"], href=href, term=term, source="test"))


def test_a_cross_listed_file_is_kept_for_the_course_without_a_newer_one(monkeypatch):
    fake_fetch(monkeypatch)
    alone = listed("BIOL465", FALL)
    shared = cross_listed(["BIOL465", "BIOL565"], SPRING, "https://example.edu/shared.pdf")
    assert listings.choose([alone, shared]) == [alone, shared]

    store = FakeStore({"BIOL465": [{**older_offering("BIOL465"), "termKey": FALL.key}]})
    assert listings.save_one(store, None, shared) == "saved"
    assert [code for _, code, *_ in store.saved] == ["BIOL565"]
    assert list(store.texts.values())[0]["codes"] == ["BIOL565"]


def test_fill_only_saves_a_shared_file_for_the_courses_without_a_syllabus(monkeypatch):
    fake_fetch(monkeypatch)
    store = FakeStore({"CSI676": [older_offering("CSI676")]})
    item = cross_listed(["CSI676", "STAT656"], FALL, "https://example.edu/shared.pdf")
    assert listings.save_one(store, None, item, fill_only=True) == "saved"
    assert [code for _, code, *_ in store.saved] == ["STAT656"] and store.removed == []


def test_a_file_found_on_the_web_never_removes_a_departments_copy(monkeypatch):
    fake_fetch(monkeypatch)
    item = listed("HEAL325", FALL)
    item.row.source = "gmu-discover"
    official, found = older_offering(), older_offering(source="gmu-discover")
    store = FakeStore({"HEAL325": [official, found]})
    assert listings.save_one(store, None, item) == "saved"
    assert store.removed == [found]


def test_a_file_is_judged_again_before_it_is_saved(monkeypatch):
    monkeypatch.setattr(listings.sources, "fetch_file", lambda *a, **k: (PDF, None))
    seen = []
    item = listed("MATH113", FALL)
    item.accepts = lambda text: seen.append(text) or False
    store = FakeStore()
    assert listings.save_one(store, None, item) == "unusable"
    assert len(seen) == 1 and not store.saved and not store.saved_files
    item.accepts = lambda text: True
    assert listings.save_one(store, None, item) == "saved"
