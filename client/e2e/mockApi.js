// Fake /api responses shaped like the real API, so tests don't need a backend.
export const FILE_A = 'aaaaaaaaaaaaaaaaaaaaaaaa';
export const FILE_B = 'bbbbbbbbbbbbbbbbbbbbbbbb';
export const FILE_C = 'cccccccccccccccccccccccc';

const courses = [
  { code: 'CS105', display: 'CS 105', title: 'Computer Ethics and Society', hasSyllabi: false },
  { code: 'CS310', display: 'CS 310', title: 'Data Structures', hasSyllabi: true },
  { code: 'CS483', display: 'CS 483', title: 'Analysis of Algorithms', hasSyllabi: true },
];

const schools = [
  { key: 'gmu', name: 'George Mason University', short: 'GMU', city: 'Fairfax, VA', departments: 10, courses: 4 },
  { key: 'unc', name: 'University of North Carolina at Chapel Hill', short: 'UNC', city: 'Chapel Hill, NC', departments: 2, courses: 2 },
  { key: 'gatech', name: 'Georgia Institute of Technology', short: 'Georgia Tech', city: 'Atlanta, GA', departments: 0, courses: 0 },
];

// GMU keys are bare ("CS"); other schools' carry the school ("unc:COMP"), like the API.
const departments = {
  gmu: [
    { code: 'CS', display: 'CS', name: 'Computer Science', courses: 3, withSyllabi: 2 },
    { code: 'MATH', display: 'MATH', name: 'Mathematics', courses: 1, withSyllabi: 0 },
    { code: 'SWE', display: 'SWE', name: 'Software Engineering', courses: 12, withSyllabi: 8 },
    { code: 'IT', display: 'IT', name: 'Information Technology', courses: 15, withSyllabi: 6 },
    { code: 'ECE', display: 'ECE', name: 'Electrical and Computer Engineering', courses: 18, withSyllabi: 5 },
    { code: 'STAT', display: 'STAT', name: 'Statistics', courses: 10, withSyllabi: 4 },
    { code: 'BIOL', display: 'BIOL', name: 'Biology', courses: 14, withSyllabi: 3 },
    { code: 'CHEM', display: 'CHEM', name: 'Chemistry', courses: 11, withSyllabi: 1 },
    { code: 'ENGH', display: 'ENGH', name: 'English', courses: 16, withSyllabi: 1 },
    { code: 'HIST', display: 'HIST', name: 'History', courses: 9, withSyllabi: 0 },
  ],
  unc: [
    { code: 'unc:AERO', display: 'AERO', name: 'Aerospace Studies', courses: 1, withSyllabi: 0 },
    { code: 'unc:COMP', display: 'COMP', name: 'Computer Science', courses: 1, withSyllabi: 0 },
  ],
};
const coursesByDept = {
  CS: courses,
  MATH: [{ code: 'MATH113', display: 'MATH 113', title: 'Analytic Geometry and Calculus I', hasSyllabi: false }],
  'unc:AERO': [{ code: 'unc:AERO101', display: 'AERO 101', title: 'Heritage and Values', hasSyllabi: false }],
  'unc:COMP': [{ code: 'unc:COMP110', display: 'COMP 110', title: 'Introduction to Programming', hasSyllabi: false }],
};

const schoolOf = (code) => code.match(/^([a-z]+):/)?.[1] || 'gmu';

// Same matching as the API: a code prefix ("math 1") or every word in the title, in one school.
function findCourses(q, school) {
  const code = q.replace(/[\s-]+/g, '').toUpperCase();
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return Object.values(coursesByDept)
    .flat()
    .filter((c) => schoolOf(c.code) === school)
    .filter((c) => c.code.replace(/^[a-z]+:/, '').startsWith(code) || words.every((w) => c.title.toLowerCase().includes(w)));
}

// A catalog course page with no syllabi, as the API returns it.
const catalogCourse = (c) => ({ ...c, credits: '3', description: '', prereqs: '', rollup: null, offerings: [], school: schoolOf(c.code) });

// In the official catalog but no syllabus on file yet.
const cs105 = {
  code: 'CS105',
  display: 'CS 105',
  title: 'Computer Ethics and Society',
  credits: '1',
  description: 'Intensive introduction to legal, social, and ethical issues surrounding software development.',
  prereqs: '',
  offerings: [],
};

const cs310 = {
  code: 'CS310',
  display: 'CS 310',
  title: 'Data Structures',
  credits: '3',
  description: 'Fundamental data structures and their implementations.',
  prereqs: 'CS 211 (C) and MATH 113 (C)',
  rollup: {
    rollup: {
      overview: 'Across these syllabi, CS 310 usually covers lists, trees and hashing in Java.',
      topics: ['Linked lists', 'Hash tables'],
      tools: ['Java'],
      grading: [{ item: 'Projects', weight: '30-40%' }],
      workload: ['4 to 6 programming projects'],
      textbooks: [],
      differences: ['Masri, W gives weekly quizzes; Russell, K does not.'],
    },
    provider: 'Gemini',
    generatedAt: '2026-11-09T12:00:00Z',
    fileIds: [FILE_A, FILE_B],
  },
  offerings: [
    {
      termKey: '2024-3',
      termLabel: 'Fall 2024',
      section: '001',
      instructors: ['Russell, K'],
      fileId: FILE_A,
      source: 'gmu-cs',
      summary: {
        summary: {
          overview: 'Lists, trees and hash tables, built in Java.',
          topics: ['Linked lists', 'Binary search trees'],
          tools: ['Java'],
          grading: [{ item: 'Projects', weight: '40%' }],
          workload: ['5 programming projects'],
          textbooks: [],
          prerequisites: '',
          policies: { lateWork: '', attendance: '', aiUse: 'Not allowed on projects.' },
        },
        provider: 'Gemini',
        generatedAt: '2026-11-02T12:00:00Z',
      },
    },
    {
      termKey: '2024-3',
      termLabel: 'Fall 2024',
      section: '002',
      instructors: ['Masri, W'],
      fileId: FILE_B,
      pdfFileId: FILE_C,
      contentType: 'text/html; charset=utf-8',
      source: 'gmu-cs',
    },
    { termKey: '2023-1', termLabel: 'Spring 2023', section: 'All', instructors: ['Russell, K'], fileId: FILE_C, source: 'gmu-cs-filename' },
  ],
};

const professors = [
  {
    name: 'Gonzalez Samudio, David',
    slug: 'gonzalez-samudio-david',
    courses: ['CS211'],
    offerings: [
      {
        termKey: '2024-1',
        termLabel: 'Spring 2024',
        section: 'ALL',
        code: 'CS211',
        display: 'CS 211',
        title: 'Object-Oriented Programming',
        fileId: FILE_B,
        source: 'gmu-cs',
        coInstructors: ['Hrolenok, Brian'],
      },
    ],
  },
  {
    name: 'Masri, W',
    slug: 'masri-w',
    courses: ['CS310'],
    offerings: [{ ...cs310.offerings[1], code: 'CS310', display: 'CS 310', title: 'Data Structures', coInstructors: [] }],
  },
  {
    name: 'Russell, K',
    slug: 'russell-k',
    courses: ['CS310', 'CS483'],
    offerings: [
      { ...cs310.offerings[0], code: 'CS310', display: 'CS 310', title: 'Data Structures', coInstructors: [] },
      {
        termKey: '2023-1',
        termLabel: 'Spring 2023',
        section: '001',
        code: 'CS483',
        display: 'CS 483',
        title: 'Analysis of Algorithms',
        fileId: FILE_C,
        source: 'gmu-cs',
        coInstructors: [],
      },
    ],
  },
];

const json = (body, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });

export async function mockApi(page, { onUpload, onBugReport } = {}) {
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const school = url.searchParams.get('school') || 'gmu';
    if (path.startsWith('/api/requests/')) return route.fulfill(json({ code: decodeURIComponent(path.slice(14)), count: 0 }));
    if (path === '/api/requests') return route.fulfill(json({ code: JSON.parse(route.request().postData() || '{}').code, count: 1 }));
    if (path === '/api/reports') return route.fulfill(json({ ok: true }, 201));
    if (path === '/api/bug-reports' && route.request().method() === 'POST') {
      onBugReport?.(route.request().postDataJSON());
      return route.fulfill(json({ ok: true }, 201));
    }
    if (path === '/api/schools') return route.fulfill(json({ schools }));
    if (path === '/api/departments') return route.fulfill(json({ school, departments: departments[school] || [] }));
    if (path === '/api/courses') {
      const q = url.searchParams.get('q');
      if (q !== null) return route.fulfill(json({ query: q, courses: findCourses(q.trim(), school) }));
      const raw = url.searchParams.get('dept') || 'CS';
      const dept = raw.includes(':') ? raw : school === 'gmu' ? raw.toUpperCase() : school + ':' + raw.toUpperCase();
      const found = Object.values(departments).flat().find((d) => d.code === dept);
      if (!found) return route.fulfill(json({ error: raw + " isn't a department" }, 404));
      return route.fulfill(json({ dept, display: found.display, name: found.name, courses: coursesByDept[dept] }));
    }
    const other = Object.values(coursesByDept)
      .flat()
      .find((c) => !['CS310', 'CS105'].includes(c.code) && [c.code, encodeURIComponent(c.code)].some((x) => path === '/api/courses/' + x));
    if (other) return route.fulfill(json(catalogCourse(other)));
    if (path === '/api/courses/CS310/passages') {
      const from = { fileId: FILE_A, termKey: '2024-3', termLabel: 'Fall 2024', section: '001', instructors: ['Russell, K'] };
      return route.fulfill(json({ code: 'CS310', passages: [{ ...from, text: 'The final exam is on December 12 and counts for 30%.' }] }));
    }
    if (path === '/api/courses/CS310') return route.fulfill(json(cs310));
    if (path === '/api/courses/CS105') return route.fulfill(json(cs105));
    if (path.startsWith('/api/courses/')) return route.fulfill(json({ error: 'No syllabi found for CS999' }, 404));
    if (path === '/api/popular-courses') {
      const courses = school === 'gmu'
        ? [
            { code: 'CS310', display: 'CS 310', title: 'Data Structures' },
            { code: 'CS211', display: 'CS 211', title: 'Object-Oriented Programming' },
            { code: 'MATH113', display: 'MATH 113', title: 'Analytic Geometry and Calculus I' },
          ]
        : [];
      return route.fulfill(json({ school, courses }));
    }
    if (path === '/api/professors') {
      // Mirrors the API: ?slug= for one professor, ?brief=1 for the short list with counts.
      const list = school === 'gmu' ? professors : [];
      const slug = url.searchParams.get('slug');
      if (slug) {
        const extended = list.filter((p) => p.slug.startsWith(`${slug}-`));
        const professor = list.find((p) => p.slug === slug) || (extended.length === 1 ? extended[0] : null);
        return route.fulfill(professor ? json({ school, professor }) : json({ error: 'No professor found. They may be listed under a slightly different name.' }, 404));
      }
      if (url.searchParams.get('brief') === '1') {
        return route.fulfill(json({ school, professors: list.map(({ name, slug: s, courses, offerings }) => ({ name, slug: s, courses, syllabi: offerings.length })) }));
      }
      return route.fulfill(json({ school, professors: list }));
    }
    if (path === '/api/status') {
      const lastUpdated = '2026-11-01T12:00:00.000Z';
      return route.fulfill(json({ lastUpdated, scrapedAt: lastUpdated, uploadedAt: null }));
    }
    if (path === '/api/search') {
      const q = url.searchParams.get('q');
      const results = /python/i.test(q)
        ? [
            {
              fileId: FILE_A,
              codes: ['CS310'],
              title: 'Data Structures',
              termLabel: 'Fall 2024',
              section: '001',
              instructors: ['Russell, K'],
              snippet: '…All assignments are written in Python and submitted on Gradescope…',
            },
          ]
        : [];
      return route.fulfill(json({ query: q, results }));
    }
    if (path === '/api/topics') return route.fulfill(json({ school: 'gmu', topics: [{ tag: 'Linked lists', count: 3 }] }));
    if (path === '/api/uploads' && route.request().method() === 'POST') {
      onUpload?.(url.searchParams, route.request());
      return route.fulfill(json({ id: 'x', status: 'pending' }, 201));
    }
    return route.fulfill(json({ error: 'Not found' }, 404));
  });
}
