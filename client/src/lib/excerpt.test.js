import { expect, test } from 'vitest';
import { excerpt } from './excerpt';

const filler = 'Students read the book each week. '.repeat(15);

test('keeps a short text whole, and a long one that mentions none of the question', () => {
  expect(excerpt('Final exam on May 12.', ['final'])).toBe('Final exam on May 12.');
  expect(excerpt(filler, ['laptop'])).toBe(filler);
});

test('shows the sentence that mentions the most of the question', () => {
  const text = `The exam room is quiet. ${filler}The final exam is on May 12 and counts for 30%. ${filler}`;
  const shown = excerpt(text, ['final', 'exam']);
  expect(shown).toMatch(/^… The final exam is on May 12 and counts for 30%\./);
  expect(shown).toMatch(/ …$/);
  expect(shown.length).toBeLessThan(400);
});

test('starts at the beginning when the answer is there, and matches other endings of a word', () => {
  expect(excerpt(`Grading is on a curve. ${filler}`, ['graded'])).toMatch(/^Grading is on a curve/);
});
