// Turns the flat list of offerings into one entry per professor.
// Names come straight from the syllabus listings ("Zaman, A", or just "Kamberi"
// when a row listed several people), so the same person can appear in two forms.
const { compareCodes } = require('./terms');

const PLACEHOLDERS = new Set(['staff', 'all', 'all instructors', 'all professors', 'tba']);

const plain = (name) =>
  name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();

function professorSlug(name) {
  return plain(name)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

function groupByProfessor(offerings) {
  const byName = new Map();
  for (const offering of offerings) {
    for (const name of offering.instructors || []) {
      if (PLACEHOLDERS.has(name.toLowerCase())) continue;
      const slug = professorSlug(name);
      if (!slug) continue;
      if (!byName.has(slug)) byName.set(slug, { name, slug, offerings: [] });
      const { instructors, ...rest } = offering;
      byName.get(slug).offerings.push({ ...rest, coInstructors: instructors.filter((n) => n !== name) });
    }
  }

  // Each professor's name parts, and the professors by surname, worked out once: with thousands of
  // names, comparing each to every other took seconds.
  const bySurname = new Map();
  const people = [...byName.values()].map((professor) => {
    const [last, first = ''] = professor.name.split(',').map((part) => plain(part.trim()));
    const person = { professor, last, first: first.replace('.', ''), bare: !professor.name.includes(',') };
    if (!bySurname.has(last)) bySurname.set(last, []);
    bySurname.get(last).push(person);
    return person;
  });
  const mergeIntoOnly = (person, matches) => {
    if (matches.length !== 1) return;
    matches[0].professor.offerings.push(...person.professor.offerings);
    byName.delete(person.professor.slug);
    person.merged = true;
  };

  // "Zhu, Z" (a syllabus whose text didn't spell the name out) joins "Zhu, Ziwei"
  // when that's the only full name with the same surname and initial.
  for (const person of people) {
    if (person.first.length !== 1) continue;
    mergeIntoOnly(person, bySurname.get(person.last).filter((p) => p.first.length > 1 && p.first.startsWith(person.first)));
  }

  // "Abdelmoumin" (from a multi-instructor row) joins "Abdelmoumin, G" when that's
  // the only professor with the surname. With two ("Chen, J" and "Chen, S") it stays apart.
  for (const person of people) {
    if (!person.bare) continue;
    mergeIntoOnly(person, bySurname.get(person.last).filter((p) => !p.bare && !p.merged));
  }

  return [...byName.values()]
    .map((professor) => ({
      ...professor,
      courses: [...new Set(professor.offerings.map((o) => o.code))].sort(),
      offerings: professor.offerings.sort(
        (a, b) => b.termKey.localeCompare(a.termKey) || compareCodes(a.code, b.code)
      ),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

module.exports = { PLACEHOLDERS, professorSlug, groupByProfessor };
