// Must match api/src/lib/professors.js so links line up with /api/professors slugs.
export function professorSlug(name) {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

// A bare surname ("Kamberi") may have been merged into "Kamberi, S" by the API,
// so fall back to the one professor whose slug extends it.
export function findProfessor(professors, slug) {
  const exact = professors.find((p) => p.slug === slug);
  if (exact) return exact;
  const extended = professors.filter((p) => p.slug.startsWith(`${slug}-`));
  return extended.length === 1 ? extended[0] : null;
}

const plain = (text) =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/['’]/g, '')
    .toLowerCase();

// Splits "Gonzalez Samudio, David" into its words: gonzalez, samudio, david.
const nameWords = (name) => plain(name).split(/[\s,.-]+/).filter(Boolean);

// Professors whose first or last name starts with each typed word, the way
// RateMyProfessors search works: "david", "samudio", "gonz dav" all find
// "Gonzalez Samudio, David". Surname matches come first.
export function matchProfessors(professors, query, limit = Infinity) {
  const typed = nameWords(query);
  if (typed.length === 0) return professors.slice(0, limit);
  return professors
    .map((professor) => {
      const words = nameWords(professor.name);
      if (!typed.every((t) => words.some((w) => w.startsWith(t)))) return null;
      const surname = nameWords(professor.name.split(',')[0]);
      const rank = surname.some((w) => w.startsWith(typed[0])) ? 0 : 1;
      return { professor, rank };
    })
    .filter(Boolean)
    .sort((a, b) => a.rank - b.rank || a.professor.name.localeCompare(b.professor.name))
    .slice(0, limit)
    .map(({ professor }) => professor);
}

const PLACEHOLDERS = /^(staff|all|tba)\b/i;
// How much of the first name is spelled out: "Ana" beats "A".
const firstNameLength = (name) => (name.split(',')[1] || '').trim().length;

// Common short forms, so "Wolf, Mike" can be "Wolf, Michael".
const NICKNAMES = Object.entries({
  michael: ['mike', 'mick'], matthew: ['matt'], robert: ['rob', 'bob', 'bobby'], william: ['will', 'bill', 'billy'],
  james: ['jim', 'jimmy', 'jamie'], thomas: ['tom', 'tommy'], benjamin: ['ben'], daniel: ['dan', 'danny'],
  david: ['dave'], christopher: ['chris'], christine: ['chris'], christina: ['chris'], steven: ['steve'],
  stephen: ['steve'], joseph: ['joe', 'joey'], anthony: ['tony'], andrew: ['andy', 'drew'], alexander: ['alex'],
  alexandra: ['alex'], katherine: ['kate', 'katie', 'kathy', 'kat'], catherine: ['cathy', 'kate', 'cat'],
  elizabeth: ['liz', 'beth', 'betsy', 'lisa'], jennifer: ['jen', 'jenny'], samuel: ['sam'], samantha: ['sam'],
  nicholas: ['nick'], timothy: ['tim'], gregory: ['greg'], jeffrey: ['jeff'], kenneth: ['ken'], lawrence: ['larry'],
  richard: ['rick', 'rich', 'dick'], edward: ['ed', 'ted', 'eddie'], patricia: ['pat', 'patty', 'trish'],
  susan: ['sue', 'suzy'], cynthia: ['cindy'], deborah: ['deb', 'debbie'], ronald: ['ron'], donald: ['don'],
  raymond: ['ray'], charles: ['charlie', 'chuck'], margaret: ['meg', 'peggy', 'maggie'], nathan: ['nate'],
  nathaniel: ['nate'], zachary: ['zach'], joshua: ['josh'], jonathan: ['jon'], frederick: ['fred'],
  gerald: ['jerry'], jacqueline: ['jackie'], rebecca: ['becky'], victoria: ['vicky'], abigail: ['abby'],
}).flatMap(([full, shorts]) => shorts.map((short) => [short, full]));

const firstWord = (name) => nameWords(name.split(',').slice(1).join(' '))[0] || '';

// Whether two first names can be the same person: same name, an initial of it ("A" / "Ana"),
// one starting the other ("Matt" / "Matthew") or a nickname ("Mike" / "Michael").
// "Cynthia" and "Christine", or "Ziheng" and "Donglian", are different people.
export function sameFirstName(a, b) {
  if (!a || !b || a === b) return true;
  if (a.length === 1 || b.length === 1) return a[0] === b[0];
  if (a.startsWith(b) || b.startsWith(a)) return true;
  return NICKNAMES.some(([short, full]) => (a === short && b === full) || (a === full && b === short));
}

const SURNAME_PARTICLES = new Set([
  'o', 'd', 'da', 'de', 'del', 'della', 'den', 'der', 'des', 'di', 'do', 'dos', 'das', 'du',
  'el', 'al', 'la', 'le', 'les', 'lo', 'las', 'los', 'mac', 'mc', 'san', 'santa', 'st', 'saint',
  'ten', 'ter', 'van', 'von', 'ben', 'bin', 'ibn', 'abu',
]);

// Leading surname part used to bucket possible duplicates: keeps prefix particles attached
// ("De La Cruz" -> "delacruz", "Van Dijk" -> "vandijk") while still grouping double surnames
// where a second surname is omitted ("Gonzalez Hernandez, A" and "González, Ana").
function surnameKey(name) {
  const words = nameWords(name.split(',')[0]);
  if (words.length === 0) return '';
  let i = 0;
  while (i < words.length - 1 && (words[i].length === 1 || SURNAME_PARTICLES.has(words[i]))) {
    i += 1;
  }
  return words.slice(0, i + 1).join('');
}

// Groups stored spellings that may be one person, for the admin's merge tool: same leading surname
// part, ignoring accents ("Gonzalez Hernandez, A" and "González, Ana"), and first names that can
// be the same person. A bare surname ("Kamberi") joins only when one person has that surname.
// The fullest name comes first as the one to keep.
export function likelySpellings(names) {
  const bySurname = new Map();
  for (const name of names) {
    if (PLACEHOLDERS.test(name)) continue;
    const surname = surnameKey(name);
    if (!surname) continue;
    if (!bySurname.has(surname)) bySurname.set(surname, []);
    bySurname.get(surname).push(name);
  }
  const fullestFirst = (a, b) => firstNameLength(b) - firstNameLength(a) || b.length - a.length;
  const groups = [];
  for (const spellings of bySurname.values()) {
    const people = [];
    const bare = [];
    for (const name of [...spellings].sort(fullestFirst)) {
      const first = firstWord(name);
      if (!first) {
        bare.push(name);
        continue;
      }
      // Join the first person every member of whose group this first name fits.
      const person = people.find((group) => group.every((other) => sameFirstName(first, firstWord(other))));
      if (person) person.push(name);
      else people.push([name]);
    }
    if (people.length === 1) people[0].push(...bare);
    else if (people.length === 0 && bare.length > 1) people.push(bare);
    groups.push(...people.filter((group) => group.length > 1));
  }
  return groups.map((group) => [...group].sort(fullestFirst)).sort((a, b) => a[0].localeCompare(b[0]));
}

// A professor's page. Names are per school, so the address says which school's.
export function professorPath(slug, school) {
  return school && school !== 'gmu' ? `/professors/${slug}?school=${school}` : `/professors/${slug}`;
}
