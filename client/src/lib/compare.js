import { classifyKind, parsePercent } from '../components/GradingMix';
import { compareTermKeys } from './terms';

// Names that stand for "whoever teaches it".
export const PLACEHOLDER = /^(staff|all|all instructors|all professors|tba)$/i;

// Rule-made summaries sometimes catch the middle of a sentence, like "Since homework is: 15%".
const SCRAP = /^(since|because|if|when|on|to|for|not|per|your|n\/a)\b|\bwill\b/i;
const FINAL_EXAM = /\bfinal\b(?!.*\b(project|paper|presentation|essay|report|portfolio|draft|assignment|grade)\b)/i;
const COLUMN = { exam: 'exams', homework: 'homework', quiz: 'quizzes', project: 'projects', paper: 'projects', participation: 'participation' };

// A syllabus's grading in the table's columns, or null when it doesn't add up to about 100%.
export function gradingColumns(grading) {
  const weights = { final: 0, exams: 0, homework: 0, quizzes: 0, projects: 0, participation: 0, other: 0 };
  let total = 0;
  for (const { item = '', weight } of grading || []) {
    const pct = parsePercent(weight);
    if (!pct || SCRAP.test(item)) continue;
    // "Final project" reads as an exam to classifyKind, because of "final".
    const kind = /\bfinal\b/i.test(item) && !FINAL_EXAM.test(item) ? classifyKind(item.replace(/\bfinal\b/gi, '')) : classifyKind(item);
    const column = FINAL_EXAM.test(item) ? 'final' : COLUMN[kind] || 'other';
    weights[column] += pct;
    total += pct;
  }
  return total >= 95 && total <= 105 ? weights : null;
}

/**
 * How the professors of one course grade, newest syllabus first: one row for each, from their newest syllabus
 * with a clear breakdown. `unclear` counts the professors who have none. No rows when there's nothing to compare.
 */
export function compareProfessors(offerings) {
  const rows = [];
  const seen = new Set();
  const unclear = new Set();
  for (const o of [...(offerings || [])].sort((a, b) => compareTermKeys(a.termKey, b.termKey))) {
    const instructors = (o.instructors || []).filter((name) => !PLACEHOLDER.test(name));
    if (instructors.length === 0 || instructors.some((name) => seen.has(name))) continue;
    const weights = gradingColumns(o.summary?.summary?.grading);
    if (!weights) {
      unclear.add(instructors[0]);
      continue;
    }
    instructors.forEach((name) => seen.add(name));
    rows.push({ instructors, termKey: o.termKey, termLabel: o.termLabel, fileId: o.fileId, offering: o, weights });
  }
  if (rows.length < 2) return { rows: [], unclear: 0 };
  return { rows, unclear: [...unclear].filter((name) => !seen.has(name)).length };
}
