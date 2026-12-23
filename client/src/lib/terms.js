// Term keys come from the API as "<year>-<n>" (Spring=1, Summer=2, Fall=3).
const SEASONS = ['Spring', 'Summer', 'Fall'];
const TERM_KEY = /^(\d{4})-([123])$/;

export function isKnownTerm(key) {
  return TERM_KEY.test(String(key || ''));
}

export function termLabel(key) {
  const match = TERM_KEY.exec(String(key || ''));
  return match ? `${SEASONS[Number(match[2]) - 1]} ${match[1]}` : 'Unknown term';
}

// Orders term keys newest first, keeping unknown terms last.
export function compareTermKeys(a, b) {
  const aKnown = isKnownTerm(a);
  const bKnown = isKnownTerm(b);
  if (aKnown !== bKnown) return aKnown ? -1 : 1;
  return String(b || '').localeCompare(String(a || ''));
}

// The term a date falls in: Spring until May, Summer until August, then Fall.
export function currentTerm(now = new Date()) {
  const month = now.getMonth();
  const key = `${now.getFullYear()}-${month < 5 ? 1 : month < 8 ? 2 : 3}`;
  return { key, label: termLabel(key) };
}

// Terms students can pick when uploading: newest first, back to Fall 2022. The next term is
// there from the month before it starts.
export function recentTerms(now = new Date(), oldest = '2022-3') {
  let [year, n] = currentTerm(new Date(now.getFullYear(), now.getMonth() + 1, 1)).key.split('-').map(Number);
  const terms = [];
  for (let key = `${year}-${n}`; key >= oldest; key = `${year}-${n}`) {
    terms.push({ key, label: termLabel(key) });
    n -= 1;
    if (n === 0) {
      n = 3;
      year -= 1;
    }
  }
  return terms;
}

const TERM_LABEL = /^(spring|summer|fall|winter)[\s_-]*(\d{4})$/i;

// Parses a term read from an uploaded file ("Spring 2022", "Winter 2026", "2022-1")
// when the API accepts it (2000 to next year), mapping Winter to Spring as the scraper does.
export function parseUploadTerm(input, now = new Date()) {
  const text = String(input || '').trim();
  let year;
  let n;
  const keyMatch = TERM_KEY.exec(text);
  if (keyMatch) {
    year = Number(keyMatch[1]);
    n = Number(keyMatch[2]);
  } else {
    const labelMatch = TERM_LABEL.exec(text);
    if (!labelMatch) return null;
    const season = labelMatch[1].toLowerCase();
    n = season === 'summer' ? 2 : season === 'fall' ? 3 : 1;
    year = Number(labelMatch[2]);
  }
  if (year < 2000 || year > now.getFullYear() + 1) return null;
  const key = `${year}-${n}`;
  return { key, label: termLabel(key) };
}

// Groups API offerings by term, newest first, keeping each term's sections in order.
export function groupByTerm(offerings) {
  const groups = new Map();
  for (const offering of offerings) {
    if (!groups.has(offering.termKey)) groups.set(offering.termKey, []);
    groups.get(offering.termKey).push(offering);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => compareTermKeys(a, b))
    .map(([termKey, items]) => ({
      termKey,
      label: termLabel(termKey),
      offerings: items.sort((a, b) => a.section.localeCompare(b.section, 'en', { numeric: true })),
    }));
}

// Every distinct instructor across the offerings, for the professor filter.
export function instructorsOf(offerings) {
  return [...new Set(offerings.flatMap((o) => o.instructors))].sort();
}

// True when a term key ("2022-3") is strictly older than `years` years from `now`.
export function isTermOlderThanYears(termKey, years = 3, now = new Date()) {
  const match = String(termKey || '').match(/^(\d{4})-([123])$/);
  if (!match) return false;
  const termYear = Number(match[1]);
  const termN = Number(match[2]);
  const month = now.getMonth();
  const currentYear = now.getFullYear();
  const currentN = month < 5 ? 1 : month < 8 ? 2 : 3;
  return (currentYear - termYear) * 3 + (currentN - termN) > years * 3;
}
