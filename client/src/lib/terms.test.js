import { describe, expect, test } from 'vitest';
import { currentTerm, groupByTerm, instructorsOf, isTermOlderThanYears, parseUploadTerm, recentTerms, termLabel } from './terms';

describe('terms', () => {
  test('labels keys', () => {
    expect(termLabel('2022-3')).toBe('Fall 2022');
    expect(termLabel('2023-1')).toBe('Spring 2023');
    expect(termLabel('0000-0')).toBe('Unknown term');
    expect(termLabel('')).toBe('Unknown term');
    expect(termLabel(undefined)).toBe('Unknown term');
  });

  test('the term now is still Fall in December, though Spring can be picked', () => {
    expect(currentTerm(new Date(2026, 11, 23)).label).toBe('Fall 2026');
    expect(currentTerm(new Date(2027, 0, 2)).label).toBe('Spring 2027');
    expect(currentTerm(new Date(2027, 6, 31)).label).toBe('Summer 2027');
  });

  test('lists recent terms back to Fall 2022 and offers the next term once it is close', () => {
    expect(recentTerms(new Date(2023, 9, 1)).map((t) => t.label)).toEqual([
      'Fall 2023',
      'Summer 2023',
      'Spring 2023',
      'Fall 2022',
    ]);
    expect(recentTerms(new Date(2023, 11, 1)).map((t) => t.label)).toEqual([
      'Spring 2024',
      'Fall 2023',
      'Summer 2023',
      'Spring 2023',
      'Fall 2022',
    ]);
    expect(recentTerms(new Date(2024, 4, 1)).map((t) => t.label)[0]).toBe('Summer 2024');
    expect(recentTerms(new Date(2024, 7, 1)).map((t) => t.label)[0]).toBe('Fall 2024');
  });

  test('groups offerings newest term first, keeping unknown terms last', () => {
    const groups = groupByTerm([
      { termKey: '0000-0', section: '001', instructors: ['C'] },
      { termKey: 'unknown', section: '001', instructors: ['D'] },
      { termKey: '2022-3', section: '002', instructors: ['B'] },
      { termKey: '2023-1', section: '001', instructors: ['A'] },
      { termKey: '2022-3', section: '001', instructors: ['A'] },
    ]);
    expect(groups.map((g) => g.label)).toEqual(['Spring 2023', 'Fall 2022', 'Unknown term', 'Unknown term']);
    expect(groups.map((g) => g.termKey.slice(0, 4))).toEqual(['2023', '2022', 'unkn', '0000']);
    expect(groups[1].offerings.map((o) => o.section)).toEqual(['001', '002']);
  });

  test('collects instructors', () => {
    expect(instructorsOf([{ instructors: ['B', 'A'] }, { instructors: ['A'] }])).toEqual(['A', 'B']);
  });

  test('detects terms older than 3 years', () => {
    const dec2026 = new Date(2026, 11, 9); // Fall 2026 (2026-3)
    expect(isTermOlderThanYears('2026-3', 3, dec2026)).toBe(false);
    expect(isTermOlderThanYears('2023-3', 3, dec2026)).toBe(false);
    expect(isTermOlderThanYears('2023-2', 3, dec2026)).toBe(true);
    expect(isTermOlderThanYears('2022-3', 3, dec2026)).toBe(true);
    expect(isTermOlderThanYears('', 3, dec2026)).toBe(false);
  });

  test('parses upload terms from 2000 to next year and maps Winter to Spring', () => {
    const now = new Date(2026, 9, 1);
    expect(parseUploadTerm('Spring 2022', now)).toEqual({ key: '2022-1', label: 'Spring 2022' });
    expect(parseUploadTerm('Winter 2026', now)).toEqual({ key: '2026-1', label: 'Spring 2026' });
    expect(parseUploadTerm('Fall 2000', now)).toEqual({ key: '2000-3', label: 'Fall 2000' });
    expect(parseUploadTerm('Fall 2027', now)).toEqual({ key: '2027-3', label: 'Fall 2027' });
    expect(parseUploadTerm('Fall 1999', now)).toBeNull();
    expect(parseUploadTerm('Spring 2028', now)).toBeNull();
    expect(parseUploadTerm('0000-0', now)).toBeNull();
  });
});
