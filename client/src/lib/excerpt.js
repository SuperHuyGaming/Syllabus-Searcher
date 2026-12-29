// The few lines of a long passage that mention the most of the question, cut at word breaks. The whole text
// when it is short or mentions none of it: then there is no telling which part matters.
export function excerpt(text, terms, size = 380) {
  if (text.length <= size * 1.3) return text;
  const lower = text.toLowerCase();
  const stems = terms.map((t) => t.toLowerCase().slice(0, Math.max(4, t.length - 3)));
  const hits = stems.flatMap((stem, i) => [...lower.matchAll(new RegExp(`\\b${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'g'))].map((m) => ({ at: m.index, i })));
  if (hits.length === 0) return text;

  // Different words of the question count for more than one word many times.
  const worth = (from) => {
    const inside = hits.filter(({ at }) => at >= from && at < from + size - 40);
    return new Set(inside.map(({ i }) => i)).size * 100 + inside.length;
  };
  const best = hits.map(({ at }) => at).reduce((a, b) => (worth(b) > worth(a) ? b : a));

  // Start at the sentence the first mention is in, if it is near.
  const before = text.slice(Math.max(0, best - 120), best);
  const sentence = before.search(/[.!?:]\s+[^.!?:]*$/);
  let start = best - before.length + (sentence >= 0 ? sentence + 2 : before.indexOf(' ') + 1);
  if (best <= 120 && sentence < 0) start = 0;
  let end = Math.min(text.length, start + size);
  if (end < text.length) end = text.lastIndexOf(' ', end);
  return `${start > 0 ? '… ' : ''}${text.slice(start, end).trim()}${end < text.length ? ' …' : ''}`;
}
