import { expect, test } from 'vitest';
import { compareProfessors, finalExam } from './compare';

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

const weightsOf = (...grading) =>
  compareProfessors([offering('2025-3', ['Lee, Ann'], grading), offering('2025-1', ['Diaz, Bo'], [['Final', '100%']])]).rows[0]?.weights;

test.each([
  ['Final projects', 0, 40],
  ['Research paper final', 0, 40],
  ['Final exam (essay)', 40, 0],
  ['Your final exam', 40, 0],
  ['Comprehensive Final', 40, 0],
  ['Final written examination', 40, 0],
  ['Final - take home', 40, 0],
  ['Final integrated sequence document', 0, 0],
])('%s: final exam %i, projects %i', (item, final, projects) => {
  expect(weightsOf([item, '40%'], ['On-line homework', '60%'])).toMatchObject({ final, projects, homework: 60, exams: 0 });
});

test('a late penalty is not part of the grade, even when it makes the numbers add up', () => {
  const real = [['Two Midterms', '20%'], ['Homework', '20%'], ['Quizzes', '20%'], ['Final Exam', '20%']];
  expect(weightsOf(...real, ['Homework and quizzes are accepted with', '20%'])).toBeUndefined();
  expect(weightsOf(['Homework', '60%'], ['Final Exam', '40%'], ['Late work loses', '10%'])).toMatchObject({ homework: 60, final: 40 });
});

test('"each worth" is not a clear breakdown, since the number of them is not known', () => {
  expect(weightsOf(['Take two content exams each worth', '20%'], ['Homework', '80%'])).toBeUndefined();
  expect(weightsOf(['Each paper summary will count for', '5%'], ['Final exam', '95%'])).toBeUndefined();
  expect(weightsOf(['Quizzes, collected each week', '20%'], ['Final exam', '80%'])).toMatchObject({ quizzes: 20, final: 80 });
});

test('a final exam whose "fi" was lost from the PDF is still a final exam', () => {
  expect(weightsOf(['Nal exam worth', '35%'], ['Midterm exam worth', '65%'])).toMatchObject({ final: 35, exams: 65 });
});

test('only says there is no final exam when it cannot be hiding in another part', () => {
  const verdict = (...grading) => finalExam(weightsOf(...grading));
  expect(verdict(['Homework', '60%'], ['Final exam', '40%'])).toBe('listed');
  expect(verdict(['Homework', '60%'], ['Project', '40%'])).toBe('none');
  expect(verdict(['Homework', '50%'], ['Exams', '50%'])).toBe('unclear');
  expect(verdict(['Participation', '20%'], ['Final Exam/ Paper', '80%'])).toBe('unclear');
  expect(verdict(['Homework', '75%'], ['On the last day of classes', '25%'])).toBe('unclear');
});

test('a course graded in points is shown in percent', () => {
  expect(weightsOf(['Midterm Test (2)', '160 points'], ['Final exam (1)', '120 points'], ['Homework (7)', '70 pts.'], ['Paper', '50 points total'])).toMatchObject({
    exams: 40, final: 30, homework: 17.5, projects: 12.5,
  });
  // One part in points and the others not: no telling what the whole is.
  expect(weightsOf(['Final exam', '100 points'], ['Homework', '40%'])).toBeUndefined();
  expect(weightsOf(['Final exam', '100 points'], ['Homework', ''])).toBeUndefined();
  expect(weightsOf(['Final exam', '100 points'])).toBeUndefined();
  expect(weightsOf(['Quizzes', '10 points each'], ['Final exam', '100 points'])).toBeUndefined();
  // Extra credit is not part of the total.
  expect(weightsOf(['Final exam', '50 points'], ['Homework', '50 points'], ['Extra credit', '10 points'])).toMatchObject({ final: 50, homework: 50 });
});

test('a midterm and final counted together is not a clear breakdown', () => {
  expect(weightsOf(['Midterm and final exams', '60%'], ['Homework', '40%'])).toBeUndefined();
});

test('a co-teacher seen nowhere else gets a row, and everyone without a breakdown is counted', () => {
  const clear = [['Final', '100%']];
  const { rows, unclear } = compareProfessors([
    offering('2026-3', ['Lee, Ann'], clear),
    offering('2026-1', ['Lee, Ann', 'Roy, Cy'], clear),
    offering('2025-3', ['Ng, Di', 'Poe, Ed'], []),
  ]);
  expect(rows.map((r) => r.instructors)).toEqual([['Lee, Ann'], ['Roy, Cy']]);
  expect(unclear).toBe(2);
});

test('one professor spelled three ways is one professor', () => {
  const clear = [['Final', '100%']];
  const zhu = [offering('2025-3', ['Zhu, Ziwei'], clear), offering('2023-3', ['Zhu, Z'], clear), offering('2022-3', ['Zhu'], clear)];
  expect(compareProfessors(zhu).rows).toHaveLength(0);
  expect(compareProfessors([...zhu, offering('2022-1', ['Zhu, Mei'], clear)]).rows.map((r) => r.instructors[0])).toEqual(['Zhu, Ziwei', 'Zhu, Mei']);
});

test('nothing to compare with a single professor', () => {
  expect(compareProfessors([offering('2026-1', ['Lee, Ann'], [['Final Exam', '100%']]), offering('2025-1', ['Lee, Ann'], [['Final', '100%']])]).rows).toHaveLength(0);
  expect(compareProfessors([])).toEqual({ rows: [], unclear: 0 });
});
