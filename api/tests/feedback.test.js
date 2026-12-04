const { createApp } = require('../src/app');
const { createFeedback } = require('../src/repos/feedback');

const FILE_ID = 'aaaaaaaaaaaaaaaaaaaaaaaa';

function event(method, path, { body, headers } = {}) {
  return {
    rawPath: path,
    headers: headers || {},
    body: body ? Buffer.from(JSON.stringify(body)).toString('base64') : undefined,
    isBase64Encoded: true,
    requestContext: { http: { method, sourceIp: '1.2.3.4' } },
  };
}

const parse = (res) => JSON.parse(res.body);

function fakes({ allow = true } = {}) {
  return {
    catalog: {
      getCourseMeta: jest.fn(async (code) => (code === 'CS310' ? { code } : null)),
      hitRateLimit: jest.fn().mockResolvedValue(allow),
    },
    departments: { course: jest.fn(async (code) => (code === 'gatech:CS1301' ? { code } : null)) },
    uploads: { adminEmail: jest.fn(async (t) => (t === 'good' ? 'admin@gmu.edu' : null)) },
    feedback: {
      report: jest.fn().mockResolvedValue(true),
      request: jest.fn().mockResolvedValue(3),
      requestCount: jest.fn().mockResolvedValue(2),
      openReports: jest.fn().mockResolvedValue({ total: 1, reports: [{ id: FILE_ID, code: 'CS310', reason: 'broken-link' }] }),
      topRequests: jest.fn().mockResolvedValue([{ code: 'CS310', count: 3 }]),
      resolve: jest.fn().mockResolvedValue(true),
    },
  };
}

describe('problem reports', () => {
  test('stores a report for a catalog course', async () => {
    const deps = fakes();
    const res = await createApp(deps)(event('POST', '/api/reports', {
      body: { code: 'cs 310', fileId: FILE_ID, offeringId: 'TERM#2024-3', reason: 'not-a-syllabus', note: ' It is the catalog ' },
    }));
    expect(res.statusCode).toBe(201);
    expect(deps.feedback.report).toHaveBeenCalledWith({
      code: 'CS310', fileId: FILE_ID, offeringId: 'TERM#2024-3', reason: 'not-a-syllabus', note: 'It is the catalog', email: '',
    });
  });

  test('refuses an unknown reason, a bad email, an unknown course, and too many reports', async () => {
    const app = createApp(fakes());
    expect((await app(event('POST', '/api/reports', { body: { code: 'CS310', reason: 'spam' } }))).statusCode).toBe(400);
    expect((await app(event('POST', '/api/reports', { body: { code: 'CS310', reason: 'removal', email: 'nope' } }))).statusCode).toBe(400);
    expect((await app(event('POST', '/api/reports', { body: { code: 'CS999', reason: 'other' } }))).statusCode).toBe(404);
    const limited = fakes({ allow: false });
    expect((await createApp(limited)(event('POST', '/api/reports', { body: { code: 'CS310', reason: 'other' } }))).statusCode).toBe(429);
    expect(limited.catalog.getCourseMeta).not.toHaveBeenCalled(); // rate limit first, no database reads
  });

  test('a null body or bad path is a 400, not a crash', async () => {
    const app = createApp(fakes());
    const nullBody = { ...event('POST', '/api/reports'), body: Buffer.from('null').toString('base64') };
    expect((await app(nullBody)).statusCode).toBe(400);
    expect((await app({ ...nullBody, rawPath: '/api/requests' })).statusCode).toBe(400);
    expect((await app(event('GET', '/api/requests/%ZZ'))).statusCode).toBe(400);
    expect((await app(event('POST', '/api/reports', { body: { code: 'CS310', reason: 'other', fileId: 'x' } }))).statusCode).toBe(400);
  });

  test('keeps an email only on removal requests, and says so when reports are paused', async () => {
    const deps = fakes();
    await createApp(deps)(event('POST', '/api/reports', { body: { code: 'CS310', reason: 'other', email: 'a@gmu.edu' } }));
    expect(deps.feedback.report.mock.calls[0][0].email).toBe('');
    deps.feedback.report.mockResolvedValue(false);
    const res = await createApp(deps)(event('POST', '/api/reports', { body: { code: 'CS310', reason: 'removal', email: 'a@gmu.edu' } }));
    expect(res.statusCode).toBe(503);
  });
});

describe('syllabus requests', () => {
  test('counts a request for a course in another school catalog', async () => {
    const deps = fakes();
    const res = await createApp(deps)(event('POST', '/api/requests', { body: { code: 'gatech:CS 1301' } }));
    expect(parse(res)).toEqual({ code: 'gatech:CS1301', count: 3 });
    expect(deps.feedback.request).toHaveBeenCalledWith('gatech:CS1301', 'gatech');
  });

  test('reads the count without caching', async () => {
    const res = await createApp(fakes())(event('GET', '/api/requests/CS310'));
    expect(parse(res)).toEqual({ code: 'CS310', count: 2 });
    expect(res.headers['Cache-Control']).toBe('no-store');
  });
});

describe('admin feedback', () => {
  test('lists open reports and top requests for admins only', async () => {
    const app = createApp(fakes());
    expect((await app(event('GET', '/api/admin/feedback'))).statusCode).toBe(401);
    const res = await app(event('GET', '/api/admin/feedback', { headers: { authorization: 'Bearer good' } }));
    expect(parse(res).reports).toHaveLength(1);
    expect(parse(res).openReports).toBe(1);
    expect(parse(res).requests[0]).toEqual({ code: 'CS310', count: 3 });
  });

  test('resolves a report', async () => {
    const deps = fakes();
    const res = await createApp(deps)(event('POST', `/api/admin/reports/${FILE_ID}/resolve`, { headers: { authorization: 'Bearer good' } }));
    expect(res.statusCode).toBe(200);
    expect(deps.feedback.resolve).toHaveBeenCalledWith(FILE_ID, 'admin@gmu.edu');
  });
});

describe('feedback repo', () => {
  function memoryDb() {
    const data = { reports: [], syllabus_requests: [] };
    const matches = (doc, q) => Object.entries(q).every(([k, v]) => String(doc[k]) === String(v));
    const cursor = (docs) => ({ sort: () => cursor(docs), limit: () => cursor(docs), toArray: async () => docs });
    return {
      collection: (name) => ({
        countDocuments: async (q) => data[name].filter((d) => matches(d, q)).length,
        insertOne: async (doc) => data[name].push({ _id: String(data[name].length), ...doc }),
        find: (q) => cursor(data[name].filter((d) => matches(d, q))),
        findOne: async (q) => data[name].find((d) => matches(d, q)) || null,
        updateOne: async (q, update, opts) => {
          let doc = data[name].find((d) => matches(d, q));
          if (!doc && opts?.upsert) data[name].push((doc = { ...q, ...update.$setOnInsert }));
          if (!doc) return { matchedCount: 0 };
          for (const [k, n] of Object.entries(update.$inc || {})) doc[k] = (doc[k] || 0) + n;
          Object.assign(doc, update.$set);
          return { matchedCount: 1 };
        },
      }),
    };
  }

  test('requests add up per course', async () => {
    const feedback = createFeedback({ db: memoryDb() });
    expect(await feedback.request('CS310', 'gmu')).toBe(1);
    expect(await feedback.request('CS310', 'gmu')).toBe(2);
    expect(await feedback.requestCount('CS310')).toBe(2);
    expect(await feedback.requestCount('CS483')).toBe(0);
  });

  test('stores open reports', async () => {
    const feedback = createFeedback({ db: memoryDb() });
    await feedback.report({ code: 'CS310', reason: 'other' });
    const open = await feedback.openReports();
    expect(open.total).toBe(1);
    expect(open.reports[0]).toMatchObject({ code: 'CS310', status: 'open' });
    expect(await feedback.resolve('not-an-id', 'admin@gmu.edu')).toBe(false);
  });
});
