import { classifyKind, parsePercent } from '../components/GradingMix';
import { likelySpellings } from './professors';
import { compareTermKeys } from './terms';

// Names that stand for "whoever teaches it".
export const PLACEHOLDER = /^(staff|all|all instructors|all professors|tba)$/i;

// Rule-made summaries sometimes catch the middle of a sentence, like "Since homework is: 15%".
const SCRAP = /^(since|because|if|when|on|to|for|not|per|your|n\/a)(\s|$)|\bwill\b/i;
// Percentages that aren't part of the grade: "Homework is accepted with 20% off", "extra credit".
const NOT_GRADED = /\b(accepted|late|penalt(y|ies)|deduct(ed|ion|ions)?|reduced|lowered|loses?|lost|result in|extra credit|bonus)\b/i;
// "Two exams, each worth 20%": the total is anyone's guess.
const EACH = /\beach (worth|(\w+ ){1,3}(will|counts?|is|are)\b)/i;
const FINAL = /\bfinals?\b/i;
// "Final exam", "final written exam", or a "final" that nothing else follows ("Final (in class)").
const FINAL_EXAM = /\bfinals?\s+(?:[\w-]+\s+)?(exam|examination|test)s?\b/i;
const FINAL_ALONE = /\bfinals?\b(?!\s+[a-z])/i;
const FINAL_WORK = /\b(project|paper|presentation|essay|report|portfolio|draft|assignment|grade)s?\b/i;
const COLUMN = { exam: 'exams', homework: 'homework', quiz: 'quizzes', project: 'projects', paper: 'projects', participation: 'participation' };

// "Final Exam/ Paper": the law school's form uses one line for both.
const EXAM_OR_PAPER = /\bexam\s*(\/|or)\s*(final\s+)?paper\b/i;

function columnOf(item) {
  if (EXAM_OR_PAPER.test(item)) return 'other';
  if (!FINAL.test(item)) return COLUMN[classifyKind(item)] || 'other';
  if (FINAL_EXAM.test(item) || (FINAL_ALONE.test(item) && !FINAL_WORK.test(item))) return 'final';
  // "Final project" reads as an exam to classifyKind, because of "final".
  return COLUMN[classifyKind(item.replace(/\bfinals?\b/gi, ''))] || 'other';
}

const addsUp = (parts) => {
  const total = parts.reduce((sum, { pct }) => sum + pct, 0);
  return total >= 95 && total <= 105;
};

// "120 points" of 400 as 30. Empty unless every part is in points: otherwise the whole isn't known.
function fromPoints(rows) {
  const parts = rows.map(({ item, weight }) => ({ item, points: Number(/^\s*(\d+(?:\.\d+)?)\s*(?:points?|pts\.?)(?:\s+total)?\s*$/i.exec(weight || '')?.[1] || 0) }));
  if (parts.length < 2 || parts.some(({ points }) => !points)) return [];
  const total = parts.reduce((sum, { points }) => sum + points, 0);
  return parts.map(({ item, points }) => ({ item, pct: (points / total) * 100 }));
}

// A syllabus's grading in the table's columns, or null when it isn't clear: it doesn't add up to about
// 100%, counts the midterm and the final together, or gives a weight for each of several things.
export function gradingColumns(grading) {
  const rows = (grading || [])
    .map(({ item, weight }) => ({ item: (item || '').replace(/^nal\b/i, 'Final'), weight }))
    .filter(({ item }) => !NOT_GRADED.test(item));
  const percents = rows.map(({ item, weight }) => ({ item, pct: parsePercent(weight) })).filter(({ pct }) => pct);
  const all = percents.length > 0 ? percents : fromPoints(rows);
  const parts = addsUp(all) ? all : all.filter(({ item }) => !SCRAP.test(item));
  if (!addsUp(parts) || parts.some(({ item }) => EACH.test(item) || (FINAL.test(item) && /\bmid[- ]?terms?\b/i.test(item)))) return null;
  const weights = { final: 0, exams: 0, homework: 0, quizzes: 0, projects: 0, participation: 0, other: 0 };
  for (const { item, pct } of parts) weights[columnOf(item)] += pct;
  return weights;
}

/** 'none' when no final exam is listed; 'unclear' when it may be inside "Exams 50%" or a part we can't place. */
export const finalExam = ({ final, exams, other }) => {
  if (final) return 'listed';
  return exams > 0 || other >= 20 ? 'unclear' : 'none';
};

// Spelling -> the one person it stands for ("Zhu, Z" and "Zhu" -> "Zhu, Ziwei"), or null for a bare surname
// that several professors here share.
function peopleIn(offerings) {
  const names = [...new Set(offerings.flatMap((o) => o.instructors || []))].filter((name) => !PLACEHOLDER.test(name));
  const people = new Map(names.map((name) => [name, names.some((other) => other.startsWith(`${name},`)) ? null : name]));
  for (const spellings of likelySpellings(names)) spellings.forEach((name) => people.set(name, spellings[0]));
  return people;
}

/**
 * How the professors of one course grade, newest syllabus first: one row for each, from their newest syllabus
 * with a clear breakdown. `unclear` counts the professors who have none. No rows when there's nothing to compare.
 */
export function compareProfessors(offerings) {
  const newestFirst = [...(offerings || [])].sort((a, b) => compareTermKeys(a.termKey, b.termKey));
  const people = peopleIn(newestFirst);
  const rows = [];
  const seen = new Set();
  for (const o of newestFirst) {
    const instructors = (o.instructors || []).filter((name) => people.get(name) && !seen.has(people.get(name)));
    const weights = instructors.length > 0 && gradingColumns(o.summary?.summary?.grading);
    if (!weights) continue;
    instructors.forEach((name) => seen.add(people.get(name)));
    rows.push({ instructors, termKey: o.termKey, termLabel: o.termLabel, fileId: o.fileId, offering: o, weights });
  }
  if (rows.length < 2) return { rows: [], unclear: 0 };
  return { rows, unclear: new Set([...people.values()].filter((person) => person && !seen.has(person))).size };
}
