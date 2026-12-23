import { deptOfText, normalizeCourse, withoutSchool } from './courses';
import { matchProfessors } from './professors';

// Suggestions for the home page's one search box, the way Rate My Professors works:
// first it finds the school, then subjects, courses and professors at that school.

const plain = (text) =>
  String(text || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/['’]/g, '')
    .toLowerCase();
const words = (text) => plain(text).split(/[^a-z0-9]+/).filter(Boolean);

const ROMAN = { 1: 'i', 2: 'ii', 3: 'iii', 4: 'iv' };
const EMBEDDED_CODE = /(?:^|[^A-Za-z0-9])([A-Za-z]{2,5})\s*-?\s*(\d{3,4}[A-Za-z]?)(?=$|[^A-Za-z0-9])/g;

// Finds a course code inside a longer query ("stat 344 fall 2024" -> STAT344), skipping "fall 2024".
function embeddedCourse(text) {
  for (const m of String(text || '').matchAll(EMBEDDED_CODE)) {
    const dept = m[1].toUpperCase();
    const num = m[2].toUpperCase();
    if (dept === 'FALL' && /^(19|20)\d{2}$/.test(num)) continue;
    return { dept, code: `${dept}${num}` };
  }
  return null;
}

// Every typed word starts a word of the text: "north car" finds "University of North Carolina".
// With `roman`, standalone 1-4 also match whole-word Roman numerals I-IV (never II/III or "i" inside words).
const startsWords = (text, typed, roman = false) => {
  const have = words(text);
  return (
    typed.length > 0 &&
    typed.every((t) => have.some((w) => w.startsWith(t) || (roman && ROMAN[t] && w === ROMAN[t])))
  );
};

// Schools whose name, short name, key or city matches. With nothing typed, all of them.
export function matchSchools(schools, text, limit = 6) {
  const typed = words(text);
  if (typed.length === 0) return schools.slice(0, limit);
  const compact = typed.join('');
  return schools
    .filter(
      (s) =>
        startsWords(s.name, typed) ||
        startsWords(s.city, typed) ||
        plain(s.short).replace(/[^a-z0-9]/g, '').startsWith(compact) ||
        s.key.startsWith(compact)
    )
    .slice(0, limit);
}

export const POPULAR_SUBJECT_LIMIT = 8;

// Top subjects by syllabus count (then course count, then A to Z) for phone empty-state suggestions.
export function popularSubjects(departments, limit = POPULAR_SUBJECT_LIMIT) {
  return [...departments]
    .sort(
      (a, b) =>
        (b.withSyllabi ?? 0) - (a.withSyllabi ?? 0) ||
        (b.courses ?? 0) - (a.courses ?? 0) ||
        a.name.localeCompare(b.name)
    )
    .slice(0, limit);
}

// Departments whose code starts with the typed text ("cs", "math 113" -> MATH) or whose name
// matches its words ("comp sci"). An exact code comes first, then other code matches,
// then name matches, each in the list's order. With nothing typed, every subject A to Z.
export function matchSubjects(departments, text, limit = 5) {
  const typed = words(text);
  if (typed.length === 0) return [...departments].sort((a, b) => a.name.localeCompare(b.name));
  const code = deptOfText(text) || embeddedCourse(text)?.dept || null;
  const course = /\d/.test(text);
  const rank = (d) => {
    if (code && d.display === code) return 0;
    if (code && !course && d.display.startsWith(code)) return 1;
    if (startsWords(d.name, typed)) return 2;
    return null;
  };
  return departments
    .map((d, i) => ({ d, i, r: rank(d) }))
    .filter((x) => x.r !== null)
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .slice(0, limit)
    .map((x) => x.d);
}

// Courses matching a code ("CS310", "cs 310", "cs-310", "stat 344 fall 2024") or title words
// ("data struct", "calc 1"). Exact course code matches come first, then code prefixes, then title
// word starts, then title substrings, preserving list order within each tier. When `keepUnmatched`
// is set, courses returned by the API stay in the list after ranked matches rather than being hidden.
export function matchCourses(courses, text, limit = 5, { keepUnmatched = false } = {}) {
  const trimmed = String(text || '').trim();
  const typed = words(trimmed);
  if (typed.length === 0) return [];
  const normalized = normalizeCourse(trimmed);
  const exact = normalized ? withoutSchool(normalized) : null;
  const compact = plain(trimmed).replace(/[^a-z0-9]/g, '').toUpperCase();
  const codeLike = /^[A-Z]{2,5}\d{0,4}[A-Z]?$/.test(compact);
  const embedded = exact || codeLike ? null : embeddedCourse(trimmed)?.code || null;
  const rank = (c) => {
    const bare = withoutSchool(c.code).toUpperCase();
    if ((exact && bare === exact) || (codeLike && bare === compact) || (embedded && bare === embedded)) return 0;
    if (codeLike && bare.startsWith(compact)) return 1;
    if (startsWords(c.title, typed, true)) return 2;
    const title = plain(c.title);
    const titleWords = words(c.title);
    if (typed.every((w) => title.includes(w) || (ROMAN[w] && titleWords.includes(ROMAN[w])))) return 3;
    return keepUnmatched ? 4 : null;
  };
  return courses
    .map((c, i) => ({ c, i, r: rank(c) }))
    .filter((x) => x.r !== null)
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .slice(0, limit)
    .map((x) => x.c);
}

// The box's list in subject mode, each with its `kind` for grouping and what it opens.
// Typed text with a digit ("cs 310") is a course, so courses come first; otherwise subjects.
export function subjectSuggestions({ departments = [], courses = [], professors = [], text = '', trustedCourses = false }) {
  const trimmed = text.trim();
  const subjects = matchSubjects(departments, trimmed, 4).map((d) => ({ kind: 'Subjects', key: `d:${d.code}`, item: d }));
  const found =
    trimmed.length >= 2
      ? matchCourses(courses, trimmed, 5, { keepUnmatched: trustedCourses }).map((c) => ({ kind: 'Courses', key: `c:${c.code}`, item: c }))
      : [];
  const people =
    words(trimmed).some((w) => /^[a-z]{2,}$/.test(w)) && !/\d/.test(trimmed)
      ? matchProfessors(professors, trimmed, 3).map((p) => ({ kind: 'Professors', key: `p:${p.slug}`, item: p }))
      : [];
  return /\d/.test(trimmed) ? [...found, ...subjects, ...people] : [...subjects, ...found, ...people];
}
