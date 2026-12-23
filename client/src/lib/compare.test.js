import { expect, test } from 'vitest';
import { compareProfessors } from './compare';

const offering = (termKey, instructors, grading, more = {}) => ({
  termKey,
  termLabel: termKey,
  instructors,
  fileId: `${termKey}-${instructors[0]}`,
  summary: { summary: { grading: grading.map(([item, weight]) => ({ item, weight })) } },
  ...more,
});

test('one row per professor, from the newest syllabus that states its grading', () => {
  const { rows } = compareProfessors([
    offering('2026-3', ['Lee, Ann'], []),
    offering('2026-1', ['Lee, Ann'], [['Homework', '25%'], ['Exam 1', '20%'], ['Exam 2', '20%'], ['Final Exam (in class)', '35%']]),
    offering('2025-3', ['Lee, Ann'], [['Final Exam', '100%']]),
    offering('2024-3', ['Diaz, Bo', 'Roy, Cy'], [['Quizzes', '10%'], ['Term paper', '30%'], ['Group project', '40%'], ['Participation', '20%']]),
  ]);
  expect(rows.map((r) => [r.instructors, r.termKey])).toEqual([[['Lee, Ann'], '2026-1'], [['Diaz, Bo', 'Roy, Cy'], '2024-3']]);
  expect(rows[0].weights).toEqual({ final: 35, exams: 40, homework: 25, quizzes: 0, projects: 0, participation: 0, other: 0 });
  // Everything adds up and none of it is a final exam.
  expect(rows[1].weights).toEqual({ final: 0, exams: 0, homework: 0, quizzes: 10, projects: 70, participation: 20, other: 0 });
});

test('a final project is not a final exam', () => {
  const { rows } = compareProfessors([
    offering('2025-3', ['Lee, Ann'], [['Final project', '40%'], ['Midterm', '60%']]),
    offering('2025-1', ['Diaz, Bo'], [['Final', '50%'], ['Midterms', '50%']]),
  ]);
  expect(rows.map((r) => [r.weights.final, r.weights.exams, r.weights.projects])).toEqual([[0, 60, 40], [50, 50, 0]]);
});

test('exams are exams however they are written', () => {
  const { rows } = compareProfessors([
    offering('2025-3', ['Lee, Ann'], [['Examination 1', '20%'], ['Mid Term Examination', '30%'], ['Mid-term', '10%'], ['Final Examination', '40%']]),
    offering('2025-1', ['Diaz, Bo'], [['Final', '100%']]),
  ]);
  expect([rows[0].weights.exams, rows[0].weights.final]).toEqual([60, 40]);
});

test('scraps of sentences are left out, and a breakdown that does not add up is not used', () => {
  const { rows, unclear } = compareProfessors([
    offering('2026-3', ['Lee, Ann'], [['Since homework is', '15%'], ['Homework', '40%'], ['Final Exam', '60%']]),
    offering('2025-1', ['Diaz, Bo'], [['Final exam', '40%'], ['Homework', '60%']]),
    offering('2025-1', ['Roy, Cy'], [['Assignments will lower that grade by', '5%'], ['Final Exam', '6%']]),
    offering('2024-1', ['Ng, Di'], []),
    offering('2024-1', ['Staff'], [['Final exam', '100%']]),
  ]);
  expect(rows.map((r) => r.instructors[0])).toEqual(['Lee, Ann', 'Diaz, Bo']);
  expect(rows[0].weights.homework).toBe(40);
  expect(unclear).toBe(2);
});

test('nothing to compare with a single professor', () => {
  expect(compareProfessors([offering('2026-1', ['Lee, Ann'], [['Final Exam', '100%']]), offering('2025-1', ['Lee, Ann'], [['Final', '100%']])]).rows).toHaveLength(0);
  expect(compareProfessors([])).toEqual({ rows: [], unclear: 0 });
});
