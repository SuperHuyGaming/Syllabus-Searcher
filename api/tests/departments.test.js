const { createDepartments } = require('../src/repos/departments');

// Just enough of a MongoDB collection for these queries: $regex, $and, sort by _id, limit.
function fakeDb(docs) {
  const matches = (doc, filter) =>
    Object.entries(filter).every(([key, cond]) => {
      if (key === '$and') return cond.every((f) => matches(doc, f));
      if (key === '$or') return cond.some((f) => matches(doc, f));
      if (cond && cond.$in) return cond.$in.includes(doc[key] ?? null);
      if (cond && cond.$regex !== undefined) return new RegExp(cond.$regex, cond.$options).test(doc[key] || '');
      return doc[key] === cond;
    });
  const cursor = (found) => ({
    sort: () => cursor([...found].sort((a, b) => a._id.localeCompare(b._id))),
    limit: (n) => cursor(found.slice(0, n)),
    toArray: async () => found,
  });
  return {
    collection: (name) => ({
      find: (filter) => cursor((docs[name] || []).filter((d) => matches(d, filter))),
      findOne: async (filter) => (docs[name] || []).find((d) => matches(d, filter)) || null,
    }),
  };
}

const courses = [
  { _id: 'CS310', dept: 'CS', title: 'Data Structures' },
  { _id: 'CS583', dept: 'CS', title: 'Analysis of Algorithms' },
  { _id: 'CSI300', dept: 'CSI', title: 'Data Science Methods' },
  { _id: 'MATH203', dept: 'MATH', title: 'Linear Algebra' },
  { _id: 'MATH213', dept: 'MATH', title: 'Analytic Geometry and Calculus III' },
];
const departments = createDepartments({ db: fakeDb({ courses, departments: [{ _id: 'MATH', name: 'Mathematics' }] }) });
const codes = (list) => list.map((c) => c.code);

describe('course search over the catalog', () => {
  test('a code prefix finds that department, in any spelling', async () => {
    expect(codes(await departments.search('math 2'))).toEqual(['MATH203', 'MATH213']);
    expect(codes(await departments.search('cs-31'))).toEqual(['CS310']);
  });

  test('a department code lists its own courses before longer codes', async () => {
    expect(codes(await departments.search('CS'))).toEqual(['CS310', 'CS583', 'CSI300']);
  });

  test('title words match in any order, ignoring case', async () => {
    expect(codes(await departments.search('structures DATA'))).toEqual(['CS310']);
    expect(codes(await departments.search('data'))).toEqual(['CS310', 'CSI300']);
  });

  test('regex characters in the query are plain text', async () => {
    expect(await departments.search('(.*')).toEqual([]);
  });

  test('part of a word matches, like a prefix of Analysis', async () => {
    expect(codes(await departments.search('anal'))).toEqual(['CS583', 'MATH213']);
  });
});

describe('the way people type a course', () => {
  const repo = createDepartments({
    db: fakeDb({
      courses: [
        { _id: 'STAT344', dept: 'STAT', title: 'Probability and Statistics for Engineers and Scientists I' },
        { _id: 'CS310', dept: 'CS', title: 'Data Structures' },
        { _id: 'MATH113', dept: 'MATH', title: 'Analytic Geometry and Calculus I' },
        { _id: 'MATH114', dept: 'MATH', title: 'Analytic Geometry and Calculus II' },
        { _id: 'MATH203', dept: 'MATH', title: 'Linear Algebra' },
        { _id: 'PHYS262', dept: 'PHYS', title: 'University Physics II' },
        { _id: 'NEUR461', dept: 'NEUR', title: "Biology of Alzheimer's Disease" },
        { _id: 'ENGH340', dept: 'ENGH', title: 'O’Neill and American Drama' },
      ],
    }),
  });
  const found = async (query) => codes(await repo.search(query));

  test('a course code with a term or its title after it', async () => {
    expect(await found('stat 344 fall 2024')).toEqual(['STAT344']);
    expect(await found('fall 2024 stat 344')).toEqual(['STAT344']);
    expect(await found('cs 310 data structures')).toEqual(['CS310']);
    expect(await found('CS310 syllabus')).toEqual(['CS310']);
  });

  test('a title with a term after it', async () => {
    expect(await found('linear algebra spring 2025')).toEqual(['MATH203']);
    expect(await found('fall 2024')).toEqual([]);
  });

  test('a digit also means its Roman numeral, as a whole word', async () => {
    expect(await found('calc 1')).toEqual(['MATH113']);
    expect(await found('calculus 2')).toEqual(['MATH114']);
  });

  test('a digit after a department is the start of a code, not a Roman numeral', async () => {
    expect(await found('math 2')).toEqual(['MATH203']);
    expect(await found('cs 3')).toEqual(['CS310']);
  });

  test('apostrophes may be left out, straight or curly', async () => {
    for (const query of ['alzheimers', "alzheimer's", 'alzheimer’s']) expect(await found(query)).toEqual(['NEUR461']);
    for (const query of ['oneill', "o'neill", 'O’Neill']) expect(await found(query)).toEqual(['ENGH340']);
  });
});

describe('departments', () => {
  test('CS is always covered, others once the catalog has them', async () => {
    expect(await departments.exists('CS')).toBe(true);
    expect(await departments.exists('MATH')).toBe(true);
    expect(await departments.exists('XYZ')).toBe(false);
  });
});

describe('several schools', () => {
  const docs = {
    courses: [
      { _id: 'CS310', dept: 'CS', title: 'Data Structures' }, // written before schools existed
      { _id: 'MATH203', dept: 'MATH', school: 'gmu', title: 'Linear Algebra' },
      { _id: 'unc:COMP210', dept: 'unc:COMP', school: 'unc', title: 'Data Structures and Analysis' },
      { _id: 'unc:MATH547', dept: 'unc:MATH', school: 'unc', title: 'Linear Algebra for Applications' },
    ],
    departments: [
      { _id: 'CS', name: 'Computer Science' },
      { _id: 'unc:COMP', school: 'unc', name: 'Computer Science' },
    ],
    schools: [{ _id: 'unc', name: 'University of North Carolina at Chapel Hill', short: 'UNC' }],
  };
  const repo = createDepartments({ db: fakeDb(docs) });

  test('title search stays inside the school, counting old documents as GMU', async () => {
    expect(codes(await repo.search('data structures'))).toEqual(['CS310']);
    expect(codes(await repo.search('data structures', 'unc'))).toEqual(['unc:COMP210']);
    expect(codes(await repo.search('linear', 'gmu'))).toEqual(['MATH203']);
  });

  test('code search reads bare codes at the chosen school', async () => {
    expect(codes(await repo.search('comp 2', 'unc'))).toEqual(['unc:COMP210']);
    expect(codes(await repo.search('comp 2'))).toEqual([]);
    expect(codes(await repo.search('math', 'unc'))).toEqual(['unc:MATH547']);
  });

  test('departments list per school with bare display codes', async () => {
    expect(await repo.list('unc')).toEqual([
      { code: 'unc:COMP', display: 'COMP', name: 'Computer Science', courses: 0, withSyllabi: 0 },
    ]);
    expect((await repo.list()).map((d) => d.code)).toEqual(['CS']);
  });

  test('GMU is always a school and comes first', async () => {
    expect((await repo.schools()).map((s) => s.key)).toEqual(['gmu', 'unc']);
    expect(await repo.schoolExists('gmu')).toBe(true);
    expect(await repo.schoolExists('unc')).toBe(true);
    expect(await repo.schoolExists('vt')).toBe(false);
    expect(await repo.schoolName('unc')).toBe('UNC');
    expect(await repo.schoolName('gmu')).toBe('GMU');
  });
});

test("codesWithSyllabi lists a school's catalog courses minus the coverage summary's missing ones", async () => {
  const repo = createDepartments({
    db: fakeDb({
      courses: [
        { _id: 'CS310', dept: 'CS', school: 'gmu' },
        { _id: 'CS105', dept: 'CS' },
        { _id: 'MATH113', dept: 'MATH', school: 'gmu' },
        { _id: 'unc:COMP110', dept: 'unc:COMP', school: 'unc' },
        { _id: 'unc:COMP210', dept: 'unc:COMP', school: 'unc' },
      ],
      coverage: [
        { _id: 'gmu', school: 'gmu', departments: [{ dept: 'CS', missingCourses: ['CS 105'] }, { dept: 'MATH', missingCourses: ['MATH 113'] }] },
        { _id: 'unc', school: 'unc', departments: [{ dept: 'COMP', missingCourses: ['COMP 210'] }] },
      ],
    }),
  });
  expect(await repo.codesWithSyllabi('gmu')).toEqual(['CS310']);
  expect(await repo.codesWithSyllabi('unc')).toEqual(['unc:COMP110']);
  expect(await repo.codesWithSyllabi('gatech')).toEqual([]);
});
