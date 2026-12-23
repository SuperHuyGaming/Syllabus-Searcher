const { PDFDocument } = require('pdf-lib');
const { createApp } = require('../src/app');
const { detectSyllabusFields } = require('../src/lib/detect');

const PDF = Buffer.from('%PDF-1.7\nfake syllabus');

function event(method, path, { query, body, headers } = {}) {
  return {
    rawPath: path,
    queryStringParameters: query,
    headers: headers || {},
    body: body ? Buffer.from(body).toString('base64') : undefined,
    isBase64Encoded: true,
    requestContext: { http: { method, sourceIp: '1.2.3.4' } },
  };
}

function makeDeps() {
  const known = new Set(['CS211', 'CS310', 'MATH113']);
  return {
    catalog: {
      getCourse: jest.fn(async (code) => (code === 'CS310' ? { code, title: 'Data Structures', offerings: [] } : null)),
      hitRateLimit: jest.fn().mockResolvedValue(true),
      ping: jest.fn().mockResolvedValue(),
    },
    departments: {
      course: jest.fn(async (code) => (known.has(code) ? { code, title: 'Catalog Course' } : null)),
      exists: jest.fn().mockResolvedValue(true),
      schoolName: jest.fn().mockResolvedValue('GMU'),
    },
    files: {
      save: jest.fn(),
      ping: jest.fn().mockResolvedValue(),
    },
    uploads: {
      create: jest.fn(),
      ping: jest.fn().mockResolvedValue(),
    },
    readText: jest.fn().mockResolvedValue(
      'CS 310 - Data Structures\nFall 2025\nSection: DL1\nInstructor: Dr. Ada Lovelace\nOffice: ENGR 4400'
    ),
    virusScan: jest.fn().mockResolvedValue({ status: 'not-scanned' }),
  };
}

describe('detectSyllabusFields', () => {
  const departments = {
    course: jest.fn(async (code) => (['CS211', 'CS310', 'ENGH101', 'MATH113'].includes(code) ? { code } : null)),
  };

  test('extracts course, term, section, and instructor from fixture syllabus text', async () => {
    const res = await detectSyllabusFields({
      text: [
        'George Mason University',
        'CS 310: Data Structures',
        'Fall 2025',
        'Section: DL1',
        'Instructor: Dr. Ada Lovelace Email: alovelace@gmu.edu',
      ].join('\n'),
      departments,
    });

    expect(res).toEqual({
      course: 'CS 310',
      term: 'Fall 2025',
      section: 'DL1',
      instructor: 'Ada Lovelace',
      confidence: 'high',
    });
  });

  test('returns null course when detected code is not in the catalog', async () => {
    const res = await detectSyllabusFields({
      text: 'FAKE 999: Mystery Course\nSpring 2025\nSection 001\nProfessor: Grace Hopper',
      departments,
    });

    expect(res.course).toBeNull();
    expect(res.term).toBe('Spring 2025');
    expect(res.section).toBe('001');
    expect(res.instructor).toBe('Grace Hopper');
    expect(res.confidence).toBe('medium');
  });

  test('handles missing term and falls back to Dr. name pattern', async () => {
    const res = await detectSyllabusFields({
      text: 'MATH 113 Calculus I\nSection 003\nTaught by Dr. Katherine Johnson this semester.',
      departments,
    });

    expect(res).toEqual({
      course: 'MATH 113',
      term: null,
      section: '003',
      instructor: 'Katherine Johnson',
      confidence: 'medium',
    });
  });

  test('prefers the course page the student came from when multiple catalog courses appear', async () => {
    const res = await detectSyllabusFields({
      text: 'Prerequisites: CS 211\nCourse: CS 310 Data Structures\nFall 2025',
      preferredCourse: 'CS 310',
      departments,
    });

    expect(res.course).toBe('CS 310');
  });

  test('uses filename for course, term, and section when text is sparse', async () => {
    const res = await detectSyllabusFields({
      text: '',
      filename: 'CS310-002_Spring2025_Syllabus.pdf',
      departments,
    });

    expect(res).toEqual({
      course: 'CS 310',
      term: 'Spring 2025',
      section: '002',
      instructor: null,
      confidence: 'high',
    });
  });

  test('ranks syllabus own course above prerequisite and reading-list mentions', async () => {
    const res = await detectSyllabusFields({
      text: 'Prerequisite: CS 211 ... ENGH 101\nCS 310 Data Structures',
      departments,
    });

    expect(res.course).toBe('CS 310');
  });

  test('prefers filename course code even when text has another catalog course after 4000 chars', async () => {
    const filler = 'x '.repeat(2200);
    const res = await detectSyllabusFields({
      text: `${filler}\nRecommended: MATH 113\nCS 211`,
      filename: 'CS310_Syllabus.pdf',
      departments,
    });

    expect(res.course).toBe('CS 310');
  });

  test('strips trailing Office, Hours, Email, Phone, Room words from instructor', async () => {
    const res = await detectSyllabusFields({
      text: 'CS 310\nInstructor: Dr. Jane Smith Office Hours: MW',
      departments,
    });

    expect(res.instructor).toBe('Jane Smith');
  });
});

describe('POST /api/uploads/detect', () => {
  test('detects fields from a valid PDF without storing the file', async () => {
    const deps = makeDeps();
    const doc = await PDFDocument.create();
    doc.addPage();
    const bytes = Buffer.from(await doc.save());

    const res = await createApp(deps)(
      event('POST', '/api/uploads/detect', {
        query: { filename: 'syllabus.pdf', course: 'CS 310' },
        body: bytes,
      })
    );

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({
      course: 'CS 310',
      term: 'Fall 2025',
      section: 'DL1',
      instructor: 'Ada Lovelace',
      confidence: 'high',
    });
    expect(deps.files.save).not.toHaveBeenCalled();
    expect(deps.uploads.create).not.toHaveBeenCalled();
  });

  test('rejects unsupported file types, empty files, oversized files, and infected files', async () => {
    const deps = makeDeps();
    const app = createApp(deps);

    const empty = await app(event('POST', '/api/uploads/detect', { body: Buffer.alloc(0) }));
    expect(empty.statusCode).toBe(400);

    const badType = await app(event('POST', '/api/uploads/detect', { body: Buffer.from('not a pdf or html') }));
    expect(badType.statusCode).toBe(415);

    const tooBig = await app(event('POST', '/api/uploads/detect', { body: Buffer.alloc(4 * 1024 * 1024 + 1, 'a') }));
    expect(tooBig.statusCode).toBe(413);

    deps.virusScan.mockResolvedValueOnce({ status: 'infected', signature: 'EICAR-Test-File' });
    const infected = await app(event('POST', '/api/uploads/detect', { body: PDF }));
    expect(infected.statusCode).toBe(422);
    expect(deps.files.save).not.toHaveBeenCalled();
  });

  test('uses a separate detect rate-limit bucket allowing 20/hour and returns 429 when exceeded', async () => {
    const deps = makeDeps();
    const app = createApp(deps);
    const html = Buffer.from('<!doctype html><html><body>CS 310</body></html>');

    const ok = await app(event('POST', '/api/uploads/detect', { body: html }));
    expect(ok.statusCode).toBe(200);
    expect(deps.catalog.hitRateLimit).toHaveBeenCalledWith(expect.stringMatching(/^detect:/), 20);

    deps.catalog.hitRateLimit.mockResolvedValueOnce(false);
    const limited = await app(event('POST', '/api/uploads/detect', { body: html }));
    expect(limited.statusCode).toBe(429);
  });
});

test('instructor stops at the end of its line', () => {
  const { cleanInstructor } = require('../src/lib/detect');
  expect(cleanInstructor('Kris Gaj\nThe course covers')).toBe('Kris Gaj');
});

describe('files that are hard to read', () => {
  const detect = (body, deps = makeDeps()) => createApp(deps)(event('POST', '/api/uploads/detect', { body }));

  test('a page may start with comments', async () => {
    const res = await detect(Buffer.from('<!-- saved page -->\n<!-- 2024 --> <!DOCTYPE html><html><body>CS 310</body></html>'));
    expect(res.statusCode).toBe(200);
  });

  test('refuses a file of comments and nothing else right away', async () => {
    const started = Date.now();
    expect((await detect(Buffer.from(`${'<!---->'.repeat(30)}x`))).statusCode).toBe(415);
    expect((await detect(Buffer.from('<!-- never closed <html>'))).statusCode).toBe(415);
    expect(Date.now() - started).toBeLessThan(500);
  });

  test('looks up only the first courses of a long list', async () => {
    const deps = makeDeps();
    const codes = Array.from({ length: 900 }, (_, i) => `ZZ ${100 + i}`).join(' ');
    const result = await detectSyllabusFields({ text: `CS 310\n${codes}`, ...deps });
    expect(result.course).toBe('CS 310');
    expect(deps.catalog.getCourse.mock.calls.length).toBeLessThanOrEqual(25);
  });
});

test('reads names with accents and curly apostrophes', async () => {
  const instructor = async (text) => (await detectSyllabusFields({ text })).instructor;
  expect(await instructor('Taught by Dr. José García')).toBe('José García');
  expect(await instructor('Office of Dr. Ana José, room 12')).toBe('Ana José');
  expect(await instructor('Instructor: Dr. Patrick O’Brien')).toBe("Patrick O'Brien");
});

test('reads "Spring Semester 2025", and Winter as Spring', async () => {
  const term = async (text) => (await detectSyllabusFields({ text })).term;
  expect(await term('CS 310 Spring Semester 2025')).toBe('Spring 2025');
  expect(await term('Winter 2025')).toBe('Spring 2025');
});
