import { describe, expect, test } from 'vitest';
import { countLabel, pluralize, syllabiMentionPrefix, syllabusCoverageLabel } from './plural';

describe('plural helpers', () => {
  test('pluralize handles singular, plural, and zero counts', () => {
    expect(pluralize(1, 'syllabus', 'syllabi')).toBe('syllabus');
    expect(pluralize(2, 'syllabus', 'syllabi')).toBe('syllabi');
    expect(pluralize(0, 'syllabus', 'syllabi')).toBe('syllabi');
    expect(pluralize(1, 'course')).toBe('course');
    expect(pluralize(3, 'course')).toBe('courses');
    expect(pluralize(1, 'professor')).toBe('professor');
    expect(pluralize(0, 'professor')).toBe('professors');
  });

  test('countLabel formats count with noun', () => {
    expect(countLabel(1, 'syllabus', 'syllabi')).toBe('1 syllabus');
    expect(countLabel(2, 'syllabus', 'syllabi')).toBe('2 syllabi');
    expect(countLabel(1, 'course')).toBe('1 course');
    expect(countLabel('1', 'credit')).toBe('1 credit');
    expect(countLabel('3', 'credit')).toBe('3 credits');
    expect(countLabel(1, 'professor')).toBe('1 professor');
  });

  test('syllabusCoverageLabel uses singular verb for 1 and plural otherwise', () => {
    expect(syllabusCoverageLabel(1, 3)).toBe('1 of 3 has a syllabus');
    expect(syllabusCoverageLabel(2, 3)).toBe('2 of 3 have syllabi');
    expect(syllabusCoverageLabel(0, 1)).toBe('0 of 1 have syllabi');
  });

  test('syllabiMentionPrefix handles 0, 1, many, and capped counts', () => {
    expect(syllabiMentionPrefix(0)).toBe('No syllabi mention ');
    expect(syllabiMentionPrefix(1)).toBe('1 syllabus mentions ');
    expect(syllabiMentionPrefix(4)).toBe('4 syllabi mention ');
    expect(syllabiMentionPrefix(20, true)).toBe('20+ syllabi mention ');
  });
});
