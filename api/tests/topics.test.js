const { createApp } = require('../src/app');
const { normalizeTag, buildTopicIndex } = require('../src/lib/topics');

const event = (method, path, query = {}) => ({
  requestContext: { http: { method } },
  rawPath: path,
  queryStringParameters: query,
  headers: {},
});

describe('normalizeTag', () => {
  test('normalizes case, whitespace, plurals, and Python vs python3', () => {
    expect(normalizeTag('Python')).toBe('python');
    expect(normalizeTag('python3')).toBe('python');
    expect(normalizeTag('Python 3.11')).toBe('python');
    expect(normalizeTag('  Linked   lists ')).toBe('linked list');
    expect(normalizeTag('Linked List')).toBe('linked list');
    expect(normalizeTag('Libraries')).toBe('library');
    expect(normalizeTag('Matrices')).toBe('matrix');
    expect(normalizeTag('Classes')).toBe('class');
    expect(normalizeTag('C++')).toBe('c++');
    expect(normalizeTag('Pandas')).toBe('pandas');
    expect(normalizeTag('Statistics')).toBe('statistics');
    expect(normalizeTag('Ethics')).toBe('ethics');
    expect(normalizeTag('a')).toBe('');
  });
});

describe('buildTopicIndex', () => {
  const offerings = [
    { code: 'CS112', display: 'CS 112', title: 'Intro Programming', fileId: 'f1' },
    { code: 'CS211', display: 'CS 211', title: 'Object-Oriented Programming', fileId: 'f2' },
    { code: 'CS310', display: 'CS 310', title: 'Data Structures', fileId: 'f3' },
    { code: 'CS310', display: 'CS 310', title: 'Data Structures', fileId: 'f4' },
    { code: 'CS483', display: 'CS 483', title: 'Algorithms', fileId: 'f5' },
    { code: 'gatech:CS1301', display: 'CS 1301', title: 'Computing', fileId: 'f6' },
  ];
  const summaries = [
    { fileId: 'f1', summary: { topics: ['Recursion', 'Loops'], tools: ['python3'] } },
    { fileId: 'f2', summary: { topics: ['Recursion', 'Linked lists'], tools: ['Java', 'Python'] } },
    { fileId: 'f3', summary: { topics: ['Linked List', 'Hash tables'], tools: ['Java'] } },
    { fileId: 'f4', summary: { topics: ['Linked lists'], tools: ['Java'] } },
    { fileId: 'f5', summary: { topics: ['Recursion', 'Graph algorithms'], tools: ['Python 3'] } },
    { fileId: 'f6', summary: { topics: ['Recursion'], tools: ['Python'] } },
  ];

  test('hides tags used by fewer than 3 courses and deduplicates per course', () => {
    const { tags, byKey } = buildTopicIndex(offerings, summaries, 'gmu');
    expect(tags).toEqual([
      { tag: 'Python', count: 3, also: ['python3', 'python 3'] },
      { tag: 'Recursion', count: 3 },
    ]);
    // CS310 had 2 offerings with Java, plus CS211 = only 2 distinct courses -> hidden
    expect(byKey.has('java')).toBe(false);
    // Linked lists only in CS211 and CS310 = 2 courses -> hidden
    expect(byKey.has('linked list')).toBe(false);
    expect(byKey.get('python').courses.map((c) => c.code)).toEqual(['CS112', 'CS211', 'CS483']);
  });
});

describe('topics routes', () => {
  function fakeApp() {
    const offerings = [
      { code: 'CS112', display: 'CS 112', title: 'Intro Programming', fileId: 'f1' },
      { code: 'CS211', display: 'CS 211', title: 'OOP', fileId: 'f2' },
      { code: 'CS310', display: 'CS 310', title: 'Data Structures', fileId: 'f3' },
    ];
    const summaries = [
      { fileId: 'f1', summary: { topics: ['Algorithms'], tools: ['python3'] } },
      { fileId: 'f2', summary: { topics: ['Algorithms'], tools: ['Python'] } },
      { fileId: 'f3', summary: { topics: ['Algorithms'], tools: ['Python 3'] } },
    ];
    return createApp({
      catalog: {
        listOfferings: async () => offerings,
        listSummaries: async () => summaries,
      },
      departments: {
        schoolExists: async (s) => s === 'gmu' || s === 'unc',
      },
      files: {},
      uploads: {},
      search: {},
    });
  }

  test('GET /api/topics returns cached tag counts', async () => {
    const app = fakeApp();
    const res = await app(event('GET', '/api/topics', { school: 'gmu' }));
    expect(res.statusCode).toBe(200);
    expect(res.headers['Cache-Control']).toContain('s-maxage=600');
    expect(JSON.parse(res.body)).toEqual({
      school: 'gmu',
      topics: [
        { tag: 'Algorithms', count: 3 },
        { tag: 'Python', count: 3, also: ['python3', 'python 3'] },
      ],
    });
  });

  test('GET /api/topics/:tag normalizes parameter and returns courses', async () => {
    const app = fakeApp();
    const res = await app(event('GET', '/api/topics/python3', { school: 'gmu' }));
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.tag).toBe('Python');
    expect(body.count).toBe(3);
    expect(body.courses).toHaveLength(3);

    const missing = await app(event('GET', '/api/topics/rust', { school: 'gmu' }));
    expect(missing.statusCode).toBe(404);
  });
});

describe('topics index on a slow cold start', () => {
  test('answers building quickly, then serves the index once the scan finishes', async () => {
    jest.useFakeTimers();
    try {
      const topicRoutes = require('../src/routes/topics');
      let finish;
      const slow = new Promise((resolve) => { finish = resolve; });
      const routes = topicRoutes({
        catalog: { listOfferings: () => slow, listSummaries: async () => [] },
        departments: { schoolExists: async () => true },
      });
      const list = routes.find((r) => String(r.path) === String(/^\/api\/topics$/));
      const first = list.handler({ query: { school: 'gmu' } });
      await jest.advanceTimersByTimeAsync(8000);
      const res1 = await first;
      expect(JSON.parse(res1.body)).toMatchObject({ building: true, topics: [] });
      finish([]);
      await jest.advanceTimersByTimeAsync(0);
      const res2 = await list.handler({ query: { school: 'gmu' } });
      expect(JSON.parse(res2.body).building).toBeUndefined();
    } finally {
      jest.useRealTimers();
    }
  });
});
