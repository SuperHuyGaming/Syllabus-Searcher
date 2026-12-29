// Splits course syllabi into overlapping passages and ranks them against a student's question
// with BM25 (Robertson and Zaragoza, 2009). Constants match the Python reference and SyllabusQA.

const STOPWORDS = new Set(
  'a an and are as at be by can do does for from has have how i if in is it its me my of on or our '
    .concat('she he that the their them there they this to was we what when where which who will with you your')
    .split(' ')
);

const WORD = /[a-z0-9]+/g;
const VOWEL = /[aeiouy]/;
const DOUBLE_CONSONANT = /([bcdfghjkmnpqrtvwxz])\1$/;
const NON_ALNUM = /[^\p{L}\p{N}]+/gu;

// Small English suffix stripper: handles plurals (-ies, -es, -s), -ing, -ed,
// doubled final consonants left by stripping (submitted -> submit), and silent -e
// (grade / grades / graded / grading -> grad).
function stem(word) {
  if (word.length <= 3) return word;
  let w = word;
  let stripped = false;

  if (w.endsWith('ies') && w.length > 4) {
    w = `${w.slice(0, -3)}y`;
  } else if (/(?:sses|ches|shes|xes|zes)$/.test(w) && w.length > 4) {
    w = w.slice(0, -2);
    stripped = true;
  } else if (w.endsWith('s') && !/(?:ss|us|is)$/.test(w)) {
    w = w.slice(0, -1);
  }

  if (w.endsWith('ied') && w.length > 4) {
    w = `${w.slice(0, -3)}y`;
  } else if (w.endsWith('ing') && w.length > 5 && VOWEL.test(w.slice(0, -3))) {
    w = w.slice(0, -3);
    stripped = true;
  } else if (w.endsWith('ed') && w.length > 4 && VOWEL.test(w.slice(0, -2))) {
    w = w.slice(0, -2);
    stripped = true;
  }

  if (stripped && w.length > 3 && DOUBLE_CONSONANT.test(w)) {
    w = w.slice(0, -1);
  }
  if (w.length > 3 && w.endsWith('e') && !w.endsWith('ee')) {
    w = w.slice(0, -1);
  }
  return w;
}

function tokens(text) {
  const matches = String(text || '').toLowerCase().match(WORD);
  if (!matches) return [];
  const out = [];
  for (let i = 0; i < matches.length; i++) {
    const w = matches[i];
    if (!STOPWORDS.has(w)) out.push(stem(w));
  }
  return out;
}

// Pieces of about `size` characters as [start, end], cut at a line, sentence, or word break,
// each repeating the last `overlap` characters of the previous one.
function chunk(text, size = 1000, overlap = 200) {
  if (!(overlap >= 0 && overlap < size)) {
    throw new RangeError('overlap must be smaller than size');
  }
  const str = String(text || '');
  const spans = [];
  const half = Math.floor(size / 2);
  let start = 0;

  while (start < str.length) {
    let end = Math.min(start + size, str.length);
    if (end < str.length) {
      const window = str.slice(start + half, end);
      let cut = Math.max(window.lastIndexOf('\n'), window.lastIndexOf('. ') + 1);
      if (cut <= 0) cut = window.lastIndexOf(' ');
      if (cut > 0) end = start + half + cut;
    }
    if (str.slice(start, end).trim()) spans.push([start, end]);
    if (end >= str.length) break;
    start = Math.max(end - overlap, start + 1);
  }
  return spans;
}

function bm25(query, docs, k1 = 1.5, b = 0.75) {
  const n = docs.length;
  const scores = new Array(n).fill(0);
  if (n === 0) return scores;

  const queryTerms = [...new Set(tokens(query))];
  const qCount = queryTerms.length;
  if (qCount === 0) return scores;

  const termIndex = new Map();
  for (let j = 0; j < qCount; j++) termIndex.set(queryTerms[j], j);

  // Tokenize each piece once; only query-term frequencies and total piece length matter for BM25.
  const postings = Array.from({ length: qCount }, () => []);
  const lengths = new Int32Array(n);
  const counts = new Int32Array(qCount);
  const stemCache = new Map();
  let totalLength = 0;

  for (let i = 0; i < n; i++) {
    const matches = String(docs[i] || '').toLowerCase().match(WORD);
    if (!matches) continue;
    counts.fill(0);
    let len = 0;
    for (let m = 0; m < matches.length; m++) {
      const w = matches[m];
      if (STOPWORDS.has(w)) continue;
      len++;
      let s = stemCache.get(w);
      if (s === undefined) {
        s = stem(w);
        stemCache.set(w, s);
      }
      const idx = termIndex.get(s);
      if (idx !== undefined) counts[idx]++;
    }
    lengths[i] = len;
    totalLength += len;
    for (let j = 0; j < qCount; j++) {
      if (counts[j] > 0) postings[j].push(i, counts[j]);
    }
  }

  const mean = totalLength / n || 1;
  for (let j = 0; j < qCount; j++) {
    const list = postings[j];
    const having = list.length / 2;
    if (!having) continue;
    const idf = Math.log(1 + (n - having + 0.5) / (having + 0.5));
    for (let p = 0; p < list.length; p += 2) {
      const i = list[p];
      const tf = list[p + 1];
      scores[i] += (idf * tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * lengths[i]) / mean));
    }
  }
  return scores;
}

// Best first; equal scores keep their original order.
function order(scores) {
  return scores.map((_, i) => i).sort((a, b) => scores[b] - scores[a] || a - b);
}

function fingerprint(text) {
  return text.toLowerCase().replace(NON_ALNUM, '');
}

// Pieces overlap, so most start inside a word. A quote shouldn't.
function wholeWords(text, start, end) {
  const piece = text.slice(start, end);
  const cut = start > 0 && /\S/.test(text[start - 1]) ? piece.search(/\s/) : 0;
  return piece.slice(Math.max(cut, 0)).trim();
}

// More than anyone reads: by keyword alone the answer is often not in the first few of 20 syllabi, so the
// model that orders them (proxy/src/rerank.js) gets a choice and keeps the best.
function topPassages(question, docs, { limit = 20, perFile = 2 } = {}) {
  if (!docs.length || limit <= 0 || perFile <= 0) return [];

  const pieceTexts = [];
  const pieceMeta = [];
  for (const doc of docs) {
    const { text, ...meta } = doc;
    if (!text) continue;
    for (const [start, end] of chunk(text)) {
      pieceTexts.push(wholeWords(text, start, end));
      pieceMeta.push(meta);
    }
  }
  if (!pieceTexts.length) return [];

  const scores = bm25(question, pieceTexts);
  const ranked = order(scores);
  const results = [];
  const seen = new Set();
  const byFile = new Map();

  for (const i of ranked) {
    if (scores[i] <= 0) break;
    const meta = pieceMeta[i];
    const used = byFile.get(meta.fileId) || 0;
    if (used >= perFile) continue;
    // Professors often reuse identical text across terms; keep only the highest-ranked copy.
    const key = fingerprint(pieceTexts[i]);
    if (seen.has(key)) continue;
    seen.add(key);
    byFile.set(meta.fileId, used + 1);
    results.push({
      ...meta,
      text: pieceTexts[i],
      score: Math.round(scores[i] * 100) / 100,
    });
    if (results.length >= limit) break;
  }
  return results;
}

module.exports = { STOPWORDS, tokens, chunk, bm25, order, topPassages };
