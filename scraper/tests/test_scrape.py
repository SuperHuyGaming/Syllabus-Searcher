

def test_remove_by_url_deletes_only_matching_offerings():
    import scrape

    class S:
        def __init__(self):
            self.removed = []
            self.pages = {"discover:file:https://mcl.gmu.edu/syllabi/index.html": {"syllabus": True}}
            self.items = [{"SK": "TERM#a", "sourceUrl": "https://cehd.gmu.edu/courses/HIST-100"},
                          {"SK": "TERM#c", "sourceUrl": "https://web.archive.org/web/2009id_/https://mcl.gmu.edu/syllabi/index.html"},
                          {"SK": "TERM#b", "sourceUrl": "https://history.gmu.edu/syllabus.pdf"}]

        def course_offerings(self, code):
            assert code == "HIST102"
            return self.items

        def listing_page(self, key):
            return self.pages.get(key)

        def save_listing_page(self, key, doc):
            self.pages[key] = doc

        def remove_offering(self, o):
            self.removed.append(o["SK"])

    s = S()
    assert scrape.remove_by_url(s, "HIST 102", "https://cehd.gmu.edu/courses/") == 0
    assert s.removed == ["TERM#a"]
    assert scrape.remove_by_url(s, "HIST102", "https://web.archive.org/web/2009id_/https://mcl.gmu.edu/") == 0
    assert s.removed == ["TERM#a", "TERM#c"]
    assert s.pages == {"discover:file:https://mcl.gmu.edu/syllabi/index.html": {"syllabus": False, "rules": 1}}
    assert scrape.remove_by_url(s, "HIST102", "https://") == 1
