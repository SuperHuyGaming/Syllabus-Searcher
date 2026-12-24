// Renames a professor on every syllabus that lists them, the same way an admin edit
// in the Published tab does: the offering is rewritten, a scraped file is marked as
// curated so the weekly scrape keeps the new name, and search gets the new name too.
const { termOf, deptOf, schoolOf } = require('./terms');
const { parseInstructor } = require('./details');

// With `school`, only that school's syllabi change: the same name at two schools is two people.
function renameProfessor(deps, from, to, options) {
  return renameProfessors(deps, [[from, to]], options);
}

// Several [from, to] renames. Together they read the table once (a full read uses up its read
// limit) and change each syllabus once, so two renames on one syllabus can't undo each other.
async function renameProfessors({ catalog, search }, pairs, { apply = false, by = 'rename-professor', school } = {}) {
  const newNames = new Map();
  for (const [from, to] of pairs) {
    const oldName = String(from || '').trim();
    const newName = parseInstructor(to);
    if (!oldName) throw new Error('Give the current name to replace');
    if (oldName === newName) throw new Error('The new name is the same as the old one');
    newNames.set(oldName, newName);
  }

  const names = [...newNames.keys()];
  const found = names.length === 1 ? await catalog.offeringsByInstructor(names[0]) : await catalog.offeringsByInstructors(names);
  const offerings = found.filter((o) => !school || schoolOf(o.code) === school);
  const changes = offerings
    .map((old) => ({
      old,
      instructors: [...new Set(old.instructors.map((name) => newNames.get(name) ?? name))],
    }))
    .sort((a, b) => a.old.code.localeCompare(b.old.code) || b.old.termKey.localeCompare(a.old.termKey));

  if (apply) {
    const codesByFile = new Map();
    for (const { old, instructors } of changes) {
      await catalog.updateOffering(old, {
        dept: deptOf(old.code),
        code: old.code,
        title: old.title,
        term: termOf(old),
        section: old.section,
        instructors,
      });
      await catalog.markCurated(old.sourceUrl, { action: 'edited', by });
      if (!codesByFile.has(old.fileId)) codesByFile.set(old.fileId, new Set());
      codesByFile.get(old.fileId).add(old.code);
    }
    if (search) {
      for (const [fileId, known] of codesByFile) {
        let fromSearch = [];
        try {
          fromSearch = (await search.codesForFile?.(fileId)) || [];
        } catch {
          // Search is optional; fall back to the changed offerings' codes.
        }
        const codes = [...new Set([...known, ...fromSearch].filter(Boolean))];
        await search.refresh(fileId, await catalog.offeringsForFile(fileId, codes));
      }
    }
  }

  return changes.map(({ old, instructors }) => ({
    code: old.code,
    term: old.termLabel,
    section: old.section,
    before: old.instructors,
    after: instructors,
  }));
}

// "Yu, L => Yu, Craig; Walter Morris => Morris, Walter" as [from, to] pairs.
function parsePairs(text) {
  const pairs = String(text || '')
    .split(/[;\n]/)
    .filter((line) => line.trim())
    .map((line) => line.split('=>').map((name) => name.trim()));
  const bad = pairs.find((pair) => pair.length !== 2 || !pair[0] || !pair[1]);
  if (bad) throw new Error(`Not "Old, Name => New, Name": ${bad.join(' => ')}`);
  return pairs;
}

module.exports = { renameProfessor, renameProfessors, parsePairs };
