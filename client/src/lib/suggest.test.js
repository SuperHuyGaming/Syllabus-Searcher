import { describe, expect, test } from 'vitest';
import { matchCourses, matchSchools, matchSubjects, popularSubjects, subjectSuggestions } from './suggest';

const schools = [
  { key: 'gmu', name: 'George Mason University', short: 'GMU', city: 'Fairfax, VA' },
  { key: 'gatech', name: 'Georgia Institute of Technology', short: 'Georgia Tech', city: 'Atlanta, GA' },
  { key: 'unc', name: 'University of North Carolina at Chapel Hill', short: 'UNC', city: 'Chapel Hill, NC' },
];

const departments = [
  { code: 'CS', display: 'CS', name: 'Computer Science', withSyllabi: 52 },
  { code: 'SWE', display: 'SWE', name: 'Software Engineering', withSyllabi: 14 },
  { code: 'CSI', display: 'CSI', name: 'Computational and Data Sciences', withSyllabi: 0 },
  { code: 'MATH', display: 'MATH', name: 'Mathematics', withSyllabi: 0 },
  { code: 'ECE', display: 'ECE', name: 'Electrical and Computer Engineering', withSyllabi: 0 },
  { code: 'ACCT', display: 'ACCT', name: 'Accounting', withSyllabi: 0 },
  { code: 'BIOL', display: 'BIOL', name: 'Biology', withSyllabi: 0 },
];

describe('matchSchools', () => {
  test('lists every school before anything is typed', () => {
    expect(matchSchools(schools, '').map((s) => s.key)).toEqual(['gmu', 'gatech', 'unc']);
  });

  test('matches name words, short name, key and city', () => {
    expect(matchSchools(schools, 'mason').map((s) => s.key)).toEqual(['gmu']);
    expect(matchSchools(schools, 'north car').map((s) => s.key)).toEqual(['unc']);
    expect(matchSchools(schools, 'georgia tech').map((s) => s.key)).toEqual(['gatech']);
    expect(matchSchools(schools, 'fairfax').map((s) => s.key)).toEqual(['gmu']);
    expect(matchSchools(schools, 'GMU').map((s) => s.key)).toEqual(['gmu']);
    expect(matchSchools(schools, 'geo').map((s) => s.key)).toEqual(['gmu', 'gatech']);
  });

  test('finds nothing for an unknown school', () => {
    expect(matchSchools(schools, 'harvard')).toEqual([]);
  });
});

describe('matchSubjects', () => {
  test('an exact code comes before codes and names that start with it', () => {
    expect(matchSubjects(departments, 'cs').map((d) => d.code)).toEqual(['CS', 'CSI']);
    expect(matchSubjects(departments, 'comp').map((d) => d.code)).toEqual(['CS', 'CSI', 'ECE']);
  });

  test('matches words of the name', () => {
    expect(matchSubjects(departments, 'comp sci').map((d) => d.code)).toEqual(['CS', 'CSI']);
    expect(matchSubjects(departments, 'engineering').map((d) => d.code)).toEqual(['SWE', 'ECE']);
  });

  test('a course code offers its department only', () => {
    expect(matchSubjects(departments, 'cs 310').map((d) => d.code)).toEqual(['CS']);
    expect(matchSubjects(departments, 'math113').map((d) => d.code)).toEqual(['MATH']);
  });

  test('lists all subjects alphabetically with nothing typed', () => {
    expect(matchSubjects(departments, '').map((d) => d.code)).toEqual(['ACCT', 'BIOL', 'CSI', 'CS', 'ECE', 'MATH', 'SWE']);
  });

  test('still respects the limit while typing', () => {
    expect(matchSubjects(departments, 'comp', 2).map((d) => d.code)).toEqual(['CS', 'CSI']);
  });
});

describe('popularSubjects', () => {
  test('returns top 8 subjects ordered by syllabus count, then course count, then name', () => {
    const many = [
      { code: 'A', display: 'A', name: 'Art', courses: 10, withSyllabi: 0 },
      { code: 'B', display: 'B', name: 'Biology', courses: 20, withSyllabi: 3 },
      { code: 'C', display: 'C', name: 'Chemistry', courses: 15, withSyllabi: 8 },
      { code: 'D', display: 'D', name: 'Dance', courses: 5, withSyllabi: 0 },
      { code: 'E', display: 'E', name: 'Economics', courses: 12, withSyllabi: 5 },
      { code: 'F', display: 'F', name: 'Finance', courses: 18, withSyllabi: 5 },
      { code: 'G', display: 'G', name: 'Geology', courses: 8, withSyllabi: 1 },
      { code: 'H', display: 'H', name: 'History', courses: 14, withSyllabi: 2 },
      { code: 'I', display: 'I', name: 'Italian', courses: 4, withSyllabi: 0 },
      { code: 'CS', display: 'CS', name: 'Computer Science', courses: 30, withSyllabi: 52 },
    ];
    expect(popularSubjects(many).map((d) => d.code)).toEqual(['CS', 'C', 'F', 'E', 'B', 'H', 'G', 'A']);
  });
});

describe('matchCourses', () => {
  const courses = [
    { code: 'CS3100', display: 'CS 3100', title: 'Honors Data Structures', hasSyllabi: false },
    { code: 'SWE310', display: 'SWE 310', title: 'Seminar on CS310', hasSyllabi: false },
    { code: 'CS310', display: 'CS 310', title: 'Data Structures', hasSyllabi: true },
    { code: 'CS483', display: 'CS 483', title: 'Analysis of Algorithms', hasSyllabi: true },
    { code: 'unc:COMP110', display: 'COMP 110', title: 'Introduction to Programming', hasSyllabi: false },
  ];

  test('accepts CS310, cs 310 and cs-310 and ranks exact code matches first', () => {
    for (const query of ['CS310', 'cs 310', 'cs-310', '  CS - 310  ']) {
      expect(matchCourses(courses, query).map((c) => c.code)).toEqual(['CS310', 'CS3100', 'SWE310']);
    }
  });

  test('matches school-prefixed course codes with or without spaces or hyphens', () => {
    for (const query of ['COMP110', 'comp 110', 'comp-110', 'unc:COMP110']) {
      expect(matchCourses(courses, query).map((c) => c.code)).toEqual(['unc:COMP110']);
    }
  });

  test('matches course titles, ranking word starts before substrings', () => {
    expect(matchCourses(courses, 'data struct').map((c) => c.code)).toEqual(['CS3100', 'CS310']);
    expect(matchCourses(courses, 'algorithms').map((c) => c.code)).toEqual(['CS483']);
    const list = [
      { code: 'CS200', display: 'CS 200', title: 'Bioinformatics', hasSyllabi: false },
      { code: 'CS201', display: 'CS 201', title: 'Formal Methods', hasSyllabi: false },
    ];
    expect(matchCourses(list, 'form').map((c) => c.code)).toEqual(['CS201', 'CS200']);
  });

  test('filters out non-matching courses and returns empty for blank input', () => {
    expect(matchCourses(courses, '')).toEqual([]);
    expect(matchCourses(courses, 'russell')).toEqual([]);
  });

  test('respects limit', () => {
    expect(matchCourses(courses, 'cs', 2).map((c) => c.code)).toEqual(['CS3100', 'CS310']);
  });

  test('matches embedded course codes followed by term or title words', () => {
    const list = [
      ...courses,
      { code: 'STAT344', display: 'STAT 344', title: 'Probability and Statistics for Engineers and Scientists I', hasSyllabi: true },
    ];
    expect(matchCourses(list, 'stat 344 fall 2024').map((c) => c.code)).toEqual(['STAT344']);
    expect(matchCourses(list, 'fall 2024 stat 344').map((c) => c.code)).toEqual(['STAT344']);
    expect(matchCourses(list, 'cs 310 data structures').map((c) => c.code)).toEqual(['CS310']);
  });

  test('matches Arabic numerals 1-4 against whole-word Roman numerals I-IV only', () => {
    const calc = [
      { code: 'MATH113', display: 'MATH 113', title: 'Analytic Geometry and Calculus I', hasSyllabi: true },
      { code: 'MATH114', display: 'MATH 114', title: 'Analytic Geometry and Calculus II', hasSyllabi: true },
      { code: 'MATH213', display: 'MATH 213', title: 'Analytic Geometry and Calculus III', hasSyllabi: true },
      { code: 'CS112', display: 'CS 112', title: 'Introduction to Computer Programming', hasSyllabi: true },
    ];
    expect(matchCourses(calc, 'calc 1').map((c) => c.code)).toEqual(['MATH113']);
    expect(matchCourses(calc, 'calculus 2').map((c) => c.code)).toEqual(['MATH114']);
    expect(matchCourses(calc, 'calculus 3').map((c) => c.code)).toEqual(['MATH213']);
    expect(matchCourses(calc, '1').map((c) => c.code)).toEqual(['MATH113']);
  });

  test("ignores straight and curly apostrophes in titles and queries", () => {
    const list = [
      { code: 'NEUR410', display: 'NEUR 410', title: "Biological Bases of Alzheimer's", hasSyllabi: false },
      { code: 'NEUR411', display: 'NEUR 411', title: 'Alzheimer’s Research Seminar', hasSyllabi: false },
    ];
    for (const q of ['alzheimers', "alzheimer's", 'Alzheimer’s']) {
      expect(matchCourses(list, q).map((c) => c.code)).toEqual(['NEUR410', 'NEUR411']);
    }
  });
});

describe('subjectSuggestions', () => {
  const courses = [
    { code: 'CS3100', display: 'CS 3100', title: 'Honors Data Structures', hasSyllabi: false },
    { code: 'CS310', display: 'CS 310', title: 'Data Structures', hasSyllabi: true },
    { code: 'CS483', display: 'CS 483', title: 'Analysis of Algorithms', hasSyllabi: true },
    { code: 'CS211', display: 'CS 211', title: 'Computer Science Foundations', hasSyllabi: true },
  ];
  const professors = [
    { name: 'Gonzalez Samudio, David', slug: 'gonzalez-samudio-david', courses: ['CS211'] },
    { name: 'Russell, K', slug: 'russell-k', courses: ['CS310', 'CS483'] },
    { name: 'Compston, A', slug: 'compston-a', courses: ['CS112'] },
  ];
  const kinds = (list) => list.map((s) => s.kind);

  test('subjects first for words, then courses, then matching professors', () => {
    const list = subjectSuggestions({ departments, courses, professors, text: 'comp' });
    expect(kinds(list)).toEqual(['Subjects', 'Subjects', 'Subjects', 'Courses', 'Professors']);
    expect(list.at(-1).item.slug).toBe('compston-a');
  });

  test('finds professors by surname or first name', () => {
    for (const query of ['russell', 'Russell', 'gonzalez', 'samudio', 'david']) {
      const list = subjectSuggestions({ departments, courses, professors, text: query });
      expect(kinds(list)).toEqual(['Professors']);
      expect(list.length).toBe(1);
    }
    expect(subjectSuggestions({ departments, courses, professors, text: 'russell' })[0].item.slug).toBe('russell-k');
    expect(subjectSuggestions({ departments, courses, professors, text: 'gonzalez' })[0].item.slug).toBe('gonzalez-samudio-david');
  });

  test('matches course titles', () => {
    const list = subjectSuggestions({ departments, courses, professors, text: 'data structures' });
    expect(kinds(list)).toEqual(['Courses', 'Courses']);
    expect(list.map((s) => s.item.code)).toEqual(['CS3100', 'CS310']);
  });

  test('courses first with exact code match at top for CS310, cs 310 and cs-310', () => {
    for (const query of ['CS310', 'cs 310', 'cs-310']) {
      const list = subjectSuggestions({ departments, courses, professors, text: query });
      expect(kinds(list)).toEqual(['Courses', 'Courses', 'Subjects']);
      expect(list[0].item.code).toBe('CS310');
      expect(list[1].item.code).toBe('CS3100');
      expect(list[2].item.code).toBe('CS');
    }
  });

  test('lists every subject alphabetically before anything is typed', () => {
    const list = subjectSuggestions({ departments, courses, professors, text: '' });
    expect(kinds(list)).toEqual(Array(departments.length).fill('Subjects'));
    expect(list.map((s) => s.item.code)).toEqual(['ACCT', 'BIOL', 'CSI', 'CS', 'ECE', 'MATH', 'SWE']);
  });

  test('keys are unique across kinds', () => {
    const list = subjectSuggestions({ departments, courses, professors, text: 'cs' });
    expect(new Set(list.map((s) => s.key)).size).toBe(list.length);
  });

  test('offers course and subject for course code plus extra words', () => {
    const statDept = { code: 'STAT', display: 'STAT', name: 'Statistics', withSyllabi: 10 };
    const statCourse = { code: 'STAT344', display: 'STAT 344', title: 'Probability and Statistics I', hasSyllabi: true };
    const statList = subjectSuggestions({
      departments: [...departments, statDept],
      courses: [...courses, statCourse],
      professors,
      text: 'stat 344 fall 2024',
    });
    expect(statList.map((s) => [s.kind, s.item.code])).toEqual([
      ['Courses', 'STAT344'],
      ['Subjects', 'STAT'],
    ]);

    const csList = subjectSuggestions({
      departments,
      courses,
      professors,
      text: 'cs 310 data structures',
    });
    expect(csList.map((s) => [s.kind, s.item.code])).toEqual([
      ['Courses', 'CS310'],
      ['Subjects', 'CS'],
    ]);
  });

  test("finds apostrophe professor names with or without ' or ’", () => {
    const profs = [
      { name: "O'Brien, Kristen", slug: 'o-brien-kristen', courses: ['CS112'] },
      { name: 'Brien, Oliver', slug: 'brien-oliver', courses: ['CS211'] },
    ];
    for (const q of ['obrien', "o'brien", 'O’Brien']) {
      const list = subjectSuggestions({ departments, courses: [], professors: profs, text: q });
      expect(list.map((s) => [s.kind, s.item.slug])).toEqual([['Professors', 'o-brien-kristen']]);
    }
  });

  test('never hides courses returned by the API when trustedCourses is true', () => {
    const apiCourses = [{ code: 'CHEM313', display: 'CHEM 313', title: 'Organic Chemistry', hasSyllabi: true }];
    const list = subjectSuggestions({
      departments,
      courses: apiCourses,
      professors,
      text: 'orgo',
      trustedCourses: true,
    });
    expect(list.map((s) => [s.kind, s.item.code])).toEqual([['Courses', 'CHEM313']]);
  });
});
