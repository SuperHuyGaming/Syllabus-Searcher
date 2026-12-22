// Extracts syllabus metadata (course, term, section, instructor) from extracted
// file text and filename using regexes, validating course codes against the catalog.
const { normalizeCourse, displayCourse, parseTerm, DEFAULT_SCHOOL } = require('./terms');

// Matches "CS 310", "CS-310", "CS310", "MATH 113", "IT 102", "CS 310H", etc. (including around underscores in filenames).
const COURSE_RE = /(?<![A-Za-z0-9])([A-Za-z]{2,5})\s*-?\s*(\d{3,4}[A-Za-z]?)(?![A-Za-z0-9])/g;

// Matches "Fall 2024", "Spring 2025", "Summer 2024", "Winter 2025" (with optional separator).
const TERM_RE = /(?:^|[^A-Za-z0-9])(Fall|Spring|Summer|Winter)\s*[-_,]?\s*(20\d{2})(?=$|[^A-Za-z0-9])/gi;

// Matches "Section 001", "Sec. DL1", "Section: 001, 002", or "CS 310-001" / "CS310_DL1".
const SECTION_LABEL_RE = /(?:^|[^A-Za-z0-9])(?:Section|Sec\.?)\s*(?:#|:|-)?\s*([A-Za-z]{0,3}\d{1,4}[A-Za-z]?)(?=$|[^A-Za-z0-9])/i;
const SECTION_SUFFIX_RE = /(?:^|[^A-Za-z0-9])[A-Za-z]{2,5}\s*-?\s*\d{3,4}[A-Za-z]?\s*[-_]\s*([A-Za-z]{0,3}\d{1,4}[A-Za-z]?)(?=$|[^A-Za-z0-9])/;

// Matches "Instructor: ...", "Professor: ...", "Dr. ...".
const INSTRUCTOR_LABEL_RE = /(?:^|\n)\s*(?:Instructor|Professor|Lecturer|Faculty|Taught\s+by)\s*:\s*([^\n;()[\]]{2,80})/i;
const DR_NAME_RE = /\bDr\.?\s+([A-Z][a-zA-Z'-]+(?:\s+[A-Z]\.?)?(?:\s+[A-Z][a-zA-Z'-]+){1,2})\b/;

// A syllabus names its own course near the top. Each code found is looked up, so a long list of
// courses (a catalog page, say) is cut short.
const MAX_TEXT = 50000;
const MAX_CANDIDATES = 25;

const CONFIDENCE_RANK = { high: 3, medium: 2, low: 1 };

const PREREQ_CONTEXT_RE = /\b(?:prereq(?:uisite)?s?|coreq(?:uisite)?s?|recommended)\b|required\s*:/i;

function cleanInstructor(raw) {
  // A name never spans lines: keep only the first line.
  let name = String(raw || '').split(/\r?\n/)[0].trim();
  // Stop before common trailing labels/words on the same line (e.g. "Office Hours:", "Email:", "TA:")
  name = name.replace(/\s+(?:(?:Office|Hours|Email|E-mail|Phone|Room)\b|(?:TA|Location)\s*:).*$/i, '').trim();
  // Strip honorifics like "Dr.", "Prof.", "Professor"
  name = name.replace(/^(?:Dr\.?|Prof\.?|Professor)\s+/i, '').trim();
  // Strip trailing punctuation
  name = name.replace(/[.,;:\s]+$/, '').trim();
  if (name.length < 2 || name.length > 80) return null;
  if (/^(?:tba|tbd|staff|n\/a|none)$/i.test(name)) return null;
  return name;
}

function collectCodes(source, school) {
  const codes = [];
  if (!source) return codes;
  COURSE_RE.lastIndex = 0;
  let match;
  while ((match = COURSE_RE.exec(source)) !== null) {
    const code = normalizeCourse(`${match[1]} ${match[2]}`, school);
    if (code) codes.push({ code, index: match.index });
  }
  return codes;
}

function extractCourseCandidates(text, filename, school) {
  const seen = new Set();
  const candidates = [];
  const add = (source) => {
    for (const { code } of collectCodes(source, school)) {
      if (!seen.has(code)) {
        seen.add(code);
        candidates.push(code);
      }
    }
  };
  // Check the filename first, then the top of the document, then the rest of the text.
  add(filename);
  add(String(text || '').slice(0, 4000));
  add(String(text || '').slice(4000));
  return candidates.slice(0, MAX_CANDIDATES);
}

function rankCourseCandidates(validCandidates, { text = '', filename = '', school = DEFAULT_SCHOOL }) {
  if (validCandidates.length <= 1) return validCandidates;
  const filenameCodes = new Set(collectCodes(filename, school).map((c) => c.code));
  const scores = new Map(validCandidates.map((code) => [code, filenameCodes.has(code) ? 100 : 0]));
  const seenEarly = new Set();

  const lines = String(text || '').split(/\r?\n/);
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex];
    for (const { code, index } of collectCodes(line, school)) {
      if (!scores.has(code)) continue;
      const before = line.slice(0, index);
      if (PREREQ_CONTEXT_RE.test(before)) {
        scores.set(code, scores.get(code) - 25);
        continue;
      }
      let delta = 2;
      if (lineIndex < 15 && !seenEarly.has(code)) {
        seenEarly.add(code);
        delta += lineIndex < 3 ? 15 : 10;
      }
      scores.set(code, scores.get(code) + delta);
    }
  }

  return [...validCandidates].sort((a, b) => scores.get(b) - scores.get(a));
}

function extractTerm(text, filename) {
  const sources = [String(text || '').slice(0, 4000), String(filename || ''), String(text || '').slice(4000)];
  for (const src of sources) {
    TERM_RE.lastIndex = 0;
    const match = TERM_RE.exec(src);
    if (!match) continue;
    const season = match[1][0].toUpperCase() + match[1].slice(1).toLowerCase();
    const year = Number(match[2]);
    const thisYear = new Date().getFullYear();
    if (year < 2000 || year > thisYear + 1) continue;
    // Winter maps to Spring in the site's 3-term model (Spring=1, Summer=2, Fall=3) if needed,
    // or is returned as "Winter YYYY" if parseTerm doesn't support it.
    const parsed = parseTerm(`${season} ${year}`);
    if (parsed) return parsed.label;
    return `${season} ${year}`;
  }
  return null;
}

function extractSection(text, filename) {
  const sources = [String(text || '').slice(0, 4000), String(filename || '')];
  for (const src of sources) {
    const labelMatch = src.match(SECTION_LABEL_RE);
    if (labelMatch) return labelMatch[1].toUpperCase();
    const suffixMatch = src.match(SECTION_SUFFIX_RE);
    if (suffixMatch) return suffixMatch[1].toUpperCase();
  }
  return null;
}

function extractInstructor(text) {
  const head = String(text || '').slice(0, 4000);
  const labelMatch = head.match(INSTRUCTOR_LABEL_RE);
  if (labelMatch) {
    const cleaned = cleanInstructor(labelMatch[1]);
    if (cleaned) return cleaned;
  }
  const drMatch = head.match(DR_NAME_RE);
  if (drMatch) {
    const cleaned = cleanInstructor(drMatch[1]);
    if (cleaned) return cleaned;
  }
  return null;
}

async function isInCatalog(code, { departments, catalog }) {
  if (!code) return false;
  if (departments?.course && (await departments.course(code))) return true;
  if (catalog?.getCourse && (await catalog.getCourse(code))) return true;
  return false;
}

async function detectSyllabusFields({
  text: fullText = '',
  filename = '',
  school = DEFAULT_SCHOOL,
  preferredCourse = '',
  departments,
  catalog,
} = {}) {
  const text = String(fullText || '').slice(0, MAX_TEXT);
  const normalizedPreferred = normalizeCourse(preferredCourse, school);
  const preferredValid = normalizedPreferred
    ? await isInCatalog(normalizedPreferred, { departments, catalog })
    : false;

  const candidates = extractCourseCandidates(text, filename, school);
  let detectedCourse = null;
  if (preferredValid && candidates.includes(normalizedPreferred)) {
    detectedCourse = displayCourse(normalizedPreferred);
  } else {
    const validCandidates = [];
    for (const code of candidates) {
      if (await isInCatalog(code, { departments, catalog })) {
        validCandidates.push(code);
      }
    }
    const ranked = rankCourseCandidates(validCandidates, { text, filename, school });
    if (ranked.length > 0) {
      detectedCourse = displayCourse(ranked[0]);
    } else if (preferredValid) {
      detectedCourse = displayCourse(normalizedPreferred);
    }
  }

  const term = extractTerm(text, filename);
  const section = extractSection(text, filename);
  const instructor = extractInstructor(text);

  const foundCount = [detectedCourse, term, section, instructor].filter(Boolean).length;
  let confidence = 'low';
  if (detectedCourse && term && (section || instructor)) confidence = 'high';
  else if (detectedCourse || foundCount >= 2) confidence = 'medium';

  return {
    course: detectedCourse,
    term,
    section,
    instructor,
    confidence,
  };
}

module.exports = {
  detectSyllabusFields,
  cleanInstructor,
  extractCourseCandidates,
  extractTerm,
  extractSection,
  extractInstructor,
  CONFIDENCE_RANK,
};
