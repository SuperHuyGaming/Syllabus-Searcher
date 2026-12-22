// Indexes topics and tools from AI syllabus summaries into normalized tags.
const { displayCourse, schoolOf } = require('./terms');

const MIN_COURSES = 3;

// Tools, languages and academic fields whose names naturally end in "s" and must not be singularized.
const PLURAL_EXCEPTIONS = new Set([
  'analytics',
  'aws',
  'canvas',
  'css',
  'devops',
  'economics',
  'electronics',
  'emacs',
  'ethics',
  'express',
  'expressjs',
  'genetics',
  'gis',
  'graphics',
  'html',
  'iaas',
  'ios',
  'js',
  'keras',
  'kubernetes',
  'linguistics',
  'linux',
  'macos',
  'mathematics',
  'mechanics',
  'mlops',
  'nextjs',
  'nodejs',
  'nosql',
  'optics',
  'os',
  'paas',
  'pandas',
  'physics',
  'postgres',
  'postgresql',
  'reactjs',
  'robotics',
  'saas',
  'sas',
  'spss',
  'statistics',
  'vuejs',
  'windows',
]);

function singularizeWord(word) {
  if (!word || word.length <= 3 || PLURAL_EXCEPTIONS.has(word)) return word;
  if (word === 'matrices') return 'matrix';
  if (word === 'indices') return 'index';
  if (word === 'vertices') return 'vertex';
  if (word.endsWith('ss') || word.endsWith('us') || word.endsWith('is') || word.endsWith('ics')) return word;
  if (word.endsWith('ies') && word.length > 4 && !/[aeiou]ies$/.test(word)) {
    return `${word.slice(0, -3)}y`;
  }
  if (/(?:sses|ches|shes|xes|zes)$/.test(word)) {
    return word.slice(0, -2);
  }
  if (word.endsWith('s') && !word.endsWith('as') && !word.endsWith('os')) {
    return word.slice(0, -1);
  }
  return word;
}

/**
 * Normalizes a topic or tool tag for grouping (case, whitespace, plural, Python vs python3).
 * Returns '' for empty or single-character noise.
 */
function normalizeTag(raw) {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
  if (cleaned.length < 2) return '';

  // Collapse Python version variants ("python3", "python 3", "python 3.11", "python2") -> "python".
  if (/^python\s*[23](?:\.\d+)*$/.test(cleaned)) return 'python';

  const words = cleaned.split(' ');
  words[words.length - 1] = singularizeWord(words[words.length - 1]);
  return words.join(' ');
}

function candidateScore(label, count, canonicalKey) {
  // Prefer clean forms (e.g. "Python" over "python3"), then capitalized forms, then higher frequency.
  const noPyVersion = canonicalKey === 'python' && /\d/.test(label) ? 0 : 1;
  const startsUpper = /^[A-Z]/.test(label) ? 1 : 0;
  return [noPyVersion, startsUpper, count, -label.length];
}

function compareScores(a, b) {
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

/**
 * Picks the clearest display label among raw variants that normalized to the same key.
 */
function pickDisplayTag(candidates, canonicalKey) {
  let best = '';
  let bestScore = [-1, -1, -1, -999];
  for (const [raw, count] of candidates.entries()) {
    const label = raw.trim().replace(/\s+/g, ' ');
    const score = candidateScore(label, count, canonicalKey);
    if (compareScores(score, bestScore) > 0) {
      best = label;
      bestScore = score;
    }
  }
  if (canonicalKey === 'python' && /\d/.test(best)) return 'Python';
  return best || canonicalKey;
}

// The other spellings grouped under a tag ("python3" for "Python"), lowercased, so the app can tell
// which topics on a course page have a topic page.
function otherSpellings(candidates, tag) {
  const spellings = new Set([...candidates.keys()].map((raw) => raw.toLowerCase()));
  spellings.delete(tag.toLowerCase());
  return [...spellings];
}

/**
 * Builds { tags: [{ tag, count, also? }], byKey: Map<key, { tag, count, courses }> } for one school.
 * Hides tags used by fewer than `minCourses` distinct courses.
 */
function buildTopicIndex(offerings, summaries, school, { minCourses = MIN_COURSES } = {}) {
  const fileToCourses = new Map();
  const courseMeta = new Map();

  for (const o of offerings || []) {
    if (!o?.code || !o?.fileId || schoolOf(o.code) !== school) continue;
    if (!fileToCourses.has(o.fileId)) fileToCourses.set(o.fileId, new Set());
    fileToCourses.get(o.fileId).add(o.code);
    if (!courseMeta.has(o.code)) {
      courseMeta.set(o.code, {
        code: o.code,
        display: o.display || displayCourse(o.code),
        title: o.title || '',
      });
    }
  }

  const tagCourses = new Map();
  const tagCandidates = new Map();

  for (const entry of summaries || []) {
    const fileId = entry?.fileId;
    const summary = entry?.summary;
    if (!fileId || !summary) continue;
    const codes = fileToCourses.get(fileId);
    if (!codes || codes.size === 0) continue;

    const rawTags = [...(summary.topics || []), ...(summary.tools || [])];
    for (const raw of rawTags) {
      const key = normalizeTag(raw);
      if (!key) continue;
      if (!tagCourses.has(key)) {
        tagCourses.set(key, new Set());
        tagCandidates.set(key, new Map());
      }
      const set = tagCourses.get(key);
      for (const code of codes) set.add(code);
      const cleanRaw = String(raw).trim().replace(/\s+/g, ' ');
      const cand = tagCandidates.get(key);
      cand.set(cleanRaw, (cand.get(cleanRaw) || 0) + 1);
    }
  }

  const tags = [];
  const byKey = new Map();

  for (const [key, codes] of tagCourses.entries()) {
    if (codes.size < minCourses) continue;
    const tag = pickDisplayTag(tagCandidates.get(key), key);
    const courses = [...codes]
      .map((code) => courseMeta.get(code))
      .sort((a, b) => a.code.localeCompare(b.code));
    const also = otherSpellings(tagCandidates.get(key), tag);
    tags.push({ tag, count: courses.length, ...(also.length && { also }) });
    byKey.set(key, { tag, count: courses.length, courses });
  }

  tags.sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  return { tags, byKey };
}

module.exports = { normalizeTag, pickDisplayTag, buildTopicIndex, MIN_COURSES };
