// Which syllabi an AI should read next so that more professors show up in the "Compare professors" table of
// course pages (client/src/lib/compare.js). Rules read the grading of most syllabi, and only about one in five
// comes out adding up to 100%.
const { PLACEHOLDERS, professorSlug } = require('./professors');

// Older syllabi say little about how the course is graded now.
const SINCE = '2018';

// Undergraduates choose between professors the most, so their courses are read first.
const isGraduate = (code) => code.startsWith('LAW') || Number(/\d+/.exec(code)?.[0]) >= 500;

const weightOf = ({ weight }) => Number(/(\d+(?:\.\d+)?)\s*%/.exec(String(weight || ''))?.[1] || 0);

// Whether a breakdown adds up to about 100%, as the table asks.
function addsUp(grading) {
  const total = (grading || []).reduce((sum, row) => sum + weightOf(row), 0);
  return total >= 95 && total <= 105;
}

/**
 * The newest syllabus of each professor in courses that several professors taught, when only rules read it and
 * its grading doesn't add up. Undergraduate courses come first, then courses that would gain a table, then the
 * newest syllabi.
 */
function comparable(offerings, summaries) {
  const byCourse = new Map();
  for (const o of offerings) {
    const names = (o.instructors || []).filter((name) => !PLACEHOLDERS.has(name.toLowerCase()));
    if (names.length === 0 || !(o.termKey >= SINCE)) continue;
    if (!byCourse.has(o.code)) byCourse.set(o.code, new Map());
    const newest = byCourse.get(o.code);
    for (const slug of names.map(professorSlug)) {
      if (!newest.has(slug) || o.termKey > newest.get(slug).termKey) newest.set(slug, o);
    }
  }

  const found = [];
  for (const newest of byCourse.values()) {
    if (newest.size < 2) continue;
    const all = [...newest.values()];
    const clear = all.filter((o) => addsUp(summaries.get(o.fileId)?.summary?.grading)).length;
    for (const offering of all) {
      const record = summaries.get(offering.fileId);
      if (record?.provider !== 'rules' || record.editedAt || addsUp(record.summary?.grading)) continue;
      found.push({ offering, hasTable: clear >= 2 });
    }
  }
  found.sort((a, b) => isGraduate(a.offering.code) - isGraduate(b.offering.code) || a.hasTable - b.hasTable || b.offering.termKey.localeCompare(a.offering.termKey));
  // One file can cover several courses or professors.
  return [...new Map(found.map(({ offering }) => [offering.fileId, offering])).values()];
}

module.exports = { comparable };
