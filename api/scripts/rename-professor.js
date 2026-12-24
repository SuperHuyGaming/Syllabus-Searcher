// Renames a professor on every syllabus that lists them (see src/lib/rename.js).
// Shows what would change unless --apply is given. The admin page does the same
// from /admin → Professors; this script is for doing it from the command line.
//
//   node scripts/rename-professor.js "Yu, L" "Yu, Craig"           # dry run
//   node scripts/rename-professor.js "Yu, L" "Yu, Craig" --apply
//   PAIRS="Yu, L => Yu, Craig; Walter Morris => Morris, Walter" node scripts/rename-professor.js
//
// Uses TABLE_NAME, AWS_REGION, MONGODB_URI and MONGODB_DB like the API. In GitHub,
// run it from Actions → "Rename professor", which sets them for each environment.
const { createCatalog } = require('../src/repos/catalog');
const { createOfferingsSnapshot } = require('../src/repos/offeringssnapshot');
const { createSearch } = require('../src/repos/search');
const { renameProfessors, parsePairs } = require('../src/lib/rename');

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const [from, to] = args.filter((a) => a !== '--apply');
  const pairs = process.env.PAIRS ? parsePairs(process.env.PAIRS) : [[from, to]];
  if (pairs.length === 0 || !pairs[0][0] || !pairs[0][1]) throw new Error('Usage: rename-professor.js "Old, Name" "New, Name" [--apply]');

  const deps = { catalog: createCatalog({ snapshot: createOfferingsSnapshot() }), search: createSearch() };
  const changes = await renameProfessors(deps, pairs, { apply, school: process.env.SCHOOL || undefined });
  for (const c of changes) {
    console.log(`${c.code} ${c.term} sec ${c.section}: ${c.before.join('; ')} -> ${c.after.join('; ')}`);
  }
  const seen = new Set(changes.flatMap((c) => c.before));
  for (const [oldName] of pairs.filter(([name]) => !seen.has(name))) console.log(`Not found: "${oldName}"`);
  const verb = apply ? 'Renamed' : 'Would rename (dry run, add --apply)';
  console.log(`${verb}: ${pairs.length} name(s) on ${changes.length} syllabus listing(s).`);
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err.message);
    process.exit(1);
  }
);
