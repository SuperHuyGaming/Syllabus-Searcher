from syllabus_scraper import gatech, listings
from syllabus_scraper.parse import Term


def row_html(prefix="CS", number="1301", section="A", season="Fall", year="2026", title="Intro to Computing",
             pdf='/sites/default/files/2026-08/CS%201301%20Syllabus.pdf'):
    link = f'<a href="{pdf}">PDF</a>' if pdf else ""
    return f"""<tr>
      <td headers="view-field-course-prefix-table-column" class="views-field views-field-field-course-prefix">{prefix} </td>
      <td headers="view-field-course-number-table-column" class="views-field views-field-field-course-number is-active">{number} </td>
      <td headers="view-field-section-table-column" class="views-field views-field-field-section">{section} </td>
      <td headers="view-field-department-table-column" class="views-field views-field-field-department">Sch/Computer Science</td>
      <td headers="view-field-semester-table-column" class="views-field views-field-field-semester">{season} </td>
      <td headers="view-field-academic-year-table-column" class="views-field views-field-field-academic-year">{year} </td>
      <td headers="view-title-table-column" class="views-field views-field-field-academic-year">{title} </td>
      <td headers="view-field-course-description-table-column" class="views-field views-field-field-course-description">An intro…</td>
      <td headers="view-field-upload-a-pdf-table-column" class="views-field views-field-field-upload-a-pdf">{link}</td>
      <td headers="view-view-node-table-column" class="views-field views-field-view-node"><a href="/syllabi/1301/a">View</a></td>
    </tr>"""


def page(*rows):
    return f"<table><thead><tr><th>Course Prefix</th></tr></thead><tbody>{''.join(rows)}</tbody></table>"


def test_parse_page_reads_a_row():
    [row] = gatech.parse_page(page(row_html()))
    assert row.codes == ["gatech:CS1301"]
    assert row.section == "A"
    assert row.term == Term("Fall", 2026)
    assert row.title == "Intro to Computing"
    assert row.href == "https://syllabus.gatech.edu/sites/default/files/2026-08/CS%201301%20Syllabus.pdf"
    assert row.source == "gatech-library"
    assert row.instructors == ["Staff"]


def test_parse_page_skips_rows_without_a_pdf_or_a_term():
    html = page(
        row_html(pdf=None),
        row_html(pdf="/syllabi/1301/a"),
        row_html(season="Winter"),
        row_html(year=""),
        row_html(number="ABC"),
        row_html(prefix="MATH", number="1551", section=""),
    )
    [row] = gatech.parse_page(html)
    assert row.codes == ["gatech:MATH1551"]
    assert row.section == "All"


class FakeFetcher:
    def __init__(self, pages):
        self.pages, self.asked = pages, []

    def get(self, url):
        self.asked.append(url)
        n = int(url.rsplit("=", 1)[1])
        html = self.pages[n] if n < len(self.pages) else page()

        class Res:
            text = html
        return Res()


class Catalog:
    def __init__(self, codes):
        self.codes = codes

    def course_title(self, code):
        return "A course" if code in self.codes else None


def test_rows_walks_pages_until_an_empty_one_and_keeps_catalog_courses():
    fetcher = FakeFetcher([page(row_html(), row_html(number="9999")), page(row_html(prefix="MATH", number="1551"))])
    items = list(gatech.rows(fetcher, listings.SINCE, cache=Catalog({"gatech:CS1301", "gatech:MATH1551"}),
                             sleep=lambda _: None))
    assert [i.row.codes[0] for i in items] == ["gatech:CS1301", "gatech:MATH1551"]
    assert len(fetcher.asked) == 3  # pages 0, 1 and the empty page 2


def test_other_schools_file_under_their_own_department_and_keep_one_per_course():
    assert listings.dept_key("gatech:CS1301") == "gatech:CS"
    assert listings.dept_key("CS310") == "CS"
    # GMU's CS keeps every syllabus; Georgia Tech's CS keeps the newest.
    assert listings.keeps_all(["CS310"])
    assert not listings.keeps_all(["gatech:CS1301"])


def test_mentions_course_reads_the_number_after_a_school_prefix():
    html = b"<html><body>CS 1301 Introduction to Computing</body></html>"
    assert listings.mentions_course(html, "text/html", ["gatech:CS1301"])
    assert not listings.mentions_course(b"<html><body>Welcome</body></html>", "text/html", ["gatech:CS1301"])



def test_a_page_whose_rows_are_all_skipped_does_not_end_the_walk():
    skipped_only = page(row_html(pdf=None))
    assert gatech.parse_page(skipped_only) == []
    assert gatech.has_results(skipped_only)
    assert not gatech.has_results(page())
    fetcher = FakeFetcher([skipped_only, page(row_html())])
    items = list(gatech.rows(fetcher, listings.SINCE, sleep=lambda _: None))
    assert [i.row.codes[0] for i in items] == ["gatech:CS1301"]


def test_pdf_links_are_https_and_drop_fragments():
    [row] = gatech.parse_page(page(row_html(pdf="http://syllabus.gatech.edu/sites/default/files/a.pdf#page=2")))
    assert row.href == "https://syllabus.gatech.edu/sites/default/files/a.pdf"
