// Full-text search over syllabus contents. The scraper fills the "syllabus_text"
// collection and its text index (scraper/syllabus_scraper/store.py: index_text).
const { getDb, connect } = require('./files');
const config = require('../config');
const { DEFAULT_SCHOOL } = require('../lib/terms');

const RESULT_LIMIT = 20;
const TEXTS_KEPT_MS = 5 * 60 * 1000;
const TEXTS_KEPT = 20; // courses, about 0.5 MB each

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// What to look for in the text: quoted phrases first, then single words,
// minus negations ("-java") and tiny words.
function terms(query) {
  const phrases = [...query.matchAll(/"([^"]+)"/g)].map((m) => m[1].trim()).filter(Boolean);
  const words = query
    .replace(/"[^"]*"/g, ' ')
    .replace(/"/g, ' ')
    .split(/\s+/)
    .filter((word) => word.length >= 2 && !word.startsWith('-'));
  return [...phrases, ...words];
}

// Where a term starts in the text, at a word boundary so "late" doesn't match "related".
// MongoDB matches word stems ("programs" finds "programming"), so fall back to a word's start.
function find(text, term) {
  const exact = text.search(new RegExp(`\\b${escape(term)}`, 'i'));
  if (exact !== -1 || term.length <= 5 || term.includes(' ')) return exact;
  return text.search(new RegExp(`\\b${escape(term.slice(0, 5))}`, 'i'));
}

// ~240 characters around the first place the text mentions a search term.
function snippet(text, words, width = 240) {
  let at = -1;
  for (const word of words) {
    at = find(text, word);
    if (at !== -1) break;
  }
  if (at === -1) return text.slice(0, width);
  const start = Math.max(0, at - width / 3);
  const cut = text.slice(start, start + width);
  return `${start > 0 ? '…' : ''}${cut.slice(start > 0 ? cut.indexOf(' ') + 1 : 0)}${start + width < text.length ? '…' : ''}`;
}

// Only one school's syllabi: GMU codes have no "school:" prefix (lib/terms.js).
function schoolFilter(school) {
  return school === DEFAULT_SCHOOL ? { codes: { $not: /:/ } } : { codes: { $regex: `^${escape(school)}:` } };
}

function createSearch({ db, textDb } = {}) {
  const keptTexts = new Map(); // code -> { at, docs }: students ask several questions about one course
  let warned = false;
  const warnOnce = (msg) => {
    if (warned) return;
    warned = true;
    console.warn(msg);
  };

  const database = () => {
    if (textDb) return Promise.resolve(textDb);
    if (db) return Promise.resolve(db);
    const cluster = config.textCluster;
    if (cluster === 1 || cluster === undefined || cluster === null) return getDb();
    if (!Number.isInteger(cluster) || cluster < 1) {
      warnOnce(`Invalid TEXT_CLUSTER (${cluster}); falling back to main cluster`);
      return getDb();
    }
    const uri = config.mongoPoolUris?.[cluster - 2];
    if (!uri) {
      warnOnce(`TEXT_CLUSTER=${cluster} URI is missing; falling back to main cluster`);
      return getDb();
    }
    return connect(uri);
  };

  return {
    async search(query, school = DEFAULT_SCHOOL, { course } = {}) {
      const collection = (await database()).collection('syllabus_text');
      const filter = { $text: { $search: query }, ...schoolFilter(school), ...(course && { codes: course }) };
      const docs = await collection
        .find(filter, { projection: { score: { $meta: 'textScore' } } })
        .sort({ score: { $meta: 'textScore' } })
        .limit(RESULT_LIMIT)
        .toArray();

      const words = terms(query);
      return docs.map(({ _id, text, score, ...rest }) => ({
        fileId: _id,
        ...rest,
        snippet: snippet(text || '', words),
        score: Math.round(score * 100) / 100,
      }));
    },

    // The newest syllabus texts of one course, for passage ranking (lib/passages.js). The limit keeps a popular
    // course from using up the free database's transfer allowance. Index: store.py, index_text.
    async courseTexts(code, { limit = 20 } = {}) {
      const kept = keptTexts.get(code);
      if (kept && Date.now() - kept.at < TEXTS_KEPT_MS) return kept.docs;
      const collection = (await database()).collection('syllabus_text');
      const docs = await collection
        .find(
          { codes: code, text: { $type: 'string', $ne: '' } },
          { projection: { title: 1, termKey: 1, termLabel: 1, section: 1, instructors: 1, text: 1 } }
        )
        .sort({ termKey: -1 })
        .limit(limit)
        .toArray();

      const texts = docs
        .filter((d) => typeof d.text === 'string' && d.text.trim().length > 0)
        .map(({ _id, title, termKey, termLabel, section, instructors, text }) => ({
          fileId: _id,
          title,
          termKey,
          termLabel,
          section,
          instructors,
          text,
        }));
      keptTexts.delete(code);
      keptTexts.set(code, { at: Date.now(), docs: texts });
      if (keptTexts.size > TEXTS_KEPT) keptTexts.delete(keptTexts.keys().next().value);
      return texts;
    },

    // Course codes that currently point at this file in the search index, or [] if none.
    async codesForFile(fileId) {
      const collection = (await database()).collection('syllabus_text');
      const doc = await collection.findOne({ _id: fileId }, { projection: { codes: 1 } });
      return Array.isArray(doc?.codes) ? doc.codes : [];
    },

    // After an admin edit, copies the file's new course details onto its search entry
    // (same fields as the scraper's index_text). The extracted text stays as it was.
    async refresh(fileId, offerings) {
      const collection = (await database()).collection('syllabus_text');
      if (offerings.length === 0) {
        await collection.deleteOne({ _id: fileId });
        return;
      }
      const [first] = offerings;
      const set = {
        codes: [...new Set(offerings.map((o) => o.code))].sort(),
        title: first.title,
        termKey: first.termKey,
        termLabel: first.termLabel,
        section: first.section,
        instructors: [...new Set(offerings.flatMap((o) => o.instructors))],
      };
      const topic = offerings.find((o) => o.topic)?.topic;
      const update = topic ? { $set: { ...set, topic } } : { $set: set, $unset: { topic: '' } };
      await collection.updateOne({ _id: fileId }, update);
    },
  };
}

module.exports = { createSearch, snippet, terms, schoolFilter };
