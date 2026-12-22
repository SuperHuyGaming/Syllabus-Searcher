const { createAnalytics, encodeKey, decodeKey, dayOf } = require('../src/repos/analytics');
const { parseEvent, pageOf, isBot } = require('../src/lib/analytics');
const { createApp } = require('../src/app');

// In-memory stand-in for the few MongoDB calls the analytics repo makes.
function fakeDb() {
  const data = {};
  const setPath = (doc, path, fn) => {
    const parts = path.split('.');
    let node = doc;
    for (const part of parts.slice(0, -1)) node = node[part] ||= {};
    const last = parts[parts.length - 1];
    node[last] = fn(node[last]);
  };
  const collection = (name) => {
    const rows = (data[name] ||= new Map());
    return {
      rows,
      createIndex: jest.fn(async () => 'ok'),
      async updateOne(filter, update, { upsert } = {}) {
        let doc = rows.get(filter._id);
        let upsertedCount = 0;
        if (!doc) {
          if (!upsert) return { matchedCount: 0, upsertedCount: 0 };
          doc = { _id: filter._id, ...(update.$setOnInsert || {}) };
          rows.set(filter._id, doc);
          upsertedCount = 1;
        }
        for (const [path, n] of Object.entries(update.$inc || {})) setPath(doc, path, (v) => (v || 0) + n);
        return { matchedCount: upsertedCount ? 0 : 1, upsertedCount };
      },
      find(filter) {
        const { $gte, $lte } = filter._id;
        const found = [...rows.values()].filter((d) => d._id >= $gte && d._id <= $lte);
        return { toArray: async () => found };
      },
    };
  };
  const cols = {};
  return { collection: (name) => (cols[name] ||= collection(name)), cols };
}

const VISITOR = '6f1c2a5e-8b7d-4c3a-9e2f-1a2b3c4d5e6f';
const OTHER = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const NOON = new Date('2026-11-29T17:00:00Z'); // 12:00 in New York

describe('analytics events', () => {
  test('pageOf groups routes, reads course codes and skips admin pages', () => {
    expect(pageOf('/')).toEqual({ page: 'home' });
    expect(pageOf('/courses/CS310')).toEqual({ page: 'course', course: 'CS310' });
    expect(pageOf('/courses/cs%20310?x=1')).toEqual({ page: 'course', course: 'CS310' });
    expect(pageOf('/courses/unc%3ACOMP110')).toEqual({ page: 'course', course: 'unc:COMP110' });
    expect(pageOf('/courses/%E0%A4')).toEqual({ page: 'course', course: null });
    expect(pageOf('/professors/doe-jane')).toEqual({ page: 'professor' });
    expect(pageOf('/search')).toEqual({ page: 'search' });
    expect(pageOf('/weird/page')).toEqual({ page: 'other' });
    expect(pageOf('/admin')).toBeNull();
    expect(pageOf('/admin/anything')).toBeNull();
    expect(pageOf('no-slash')).toBeNull();
  });

  test('parseEvent keeps only known fields and drops bots, bad ids and our own referrers', () => {
    const ua = 'Mozilla/5.0 (Windows NT 10.0) Chrome/130';
    const base = { type: 'pageview', visitor: VISITOR, path: '/courses/CS310', newSession: true, newVisitor: false };
    expect(parseEvent({ ...base, referrer: 'www.Google.com', extra: 'x' }, { userAgent: ua, siteHosts: ['bentruong.dev'] })).toEqual({
      type: 'pageview', visitor: VISITOR, page: 'course', course: 'CS310', newSession: true, newVisitor: false, referrer: 'google.com',
    });
    expect(parseEvent({ ...base, referrer: 'staging.findmysyllabus.bentruong.dev' }, { userAgent: ua, siteHosts: ['bentruong.dev'] }).referrer).toBeNull();
    expect(parseEvent({ ...base, referrer: 'javascript:alert(1)' }, { userAgent: ua }).referrer).toBeNull();
    expect(parseEvent({ ...base, referrer: `${'a.'.repeat(130)}com` }, { userAgent: ua }).referrer).toBeNull();
    expect(parseEvent(base, { userAgent: 'Googlebot/2.1' })).toBeNull();
    expect(parseEvent(base, { userAgent: '' })).toBeNull();
    expect(isBot('HeadlessChrome/120')).toBe(true);
    expect(parseEvent({ ...base, visitor: 'not-a-uuid' }, { userAgent: ua })).toBeNull();
    expect(parseEvent({ ...base, type: 'purchase' }, { userAgent: ua })).toBeNull();
    expect(parseEvent({ type: 'engagement', visitor: VISITOR, seconds: 42.4 }, { userAgent: ua })).toEqual({ type: 'engagement', visitor: VISITOR, seconds: 42.4 });
    expect(parseEvent({ type: 'engagement', visitor: VISITOR, seconds: -5 }, { userAgent: ua })).toBeNull();
    expect(parseEvent({ ...base, path: '/admin' }, { userAgent: ua })).toBeNull();
  });

  test('field keys survive dots and dollar signs', () => {
    for (const key of ['google.com', '$where', '100%']) expect(decodeKey(encodeKey(key))).toBe(key);
    expect(encodeKey('google.com')).not.toContain('.');
  });

  test('days are in New York time', () => {
    expect(dayOf(new Date('2026-11-30T03:00:00Z'))).toBe('2026-11-29');
  });
});

describe('analytics repo', () => {
  test('counts page views, visits, unique visitors, time and top lists', async () => {
    const db = fakeDb();
    const analytics = createAnalytics({ db, now: () => NOON });
    const view = (visitor, path, extra = {}) =>
      analytics.record({ type: 'pageview', visitor, page: pageOf(path).page, course: pageOf(path).course || null, newSession: false, newVisitor: false, referrer: null, ...extra });

    await view(VISITOR, '/', { newSession: true, newVisitor: true, referrer: 'reddit.com' });
    await view(VISITOR, '/courses/CS310');
    await view(VISITOR, '/courses/CS310');
    await view(OTHER, '/courses/MATH113', { newSession: true, referrer: 'google.com' });
    await analytics.record({ type: 'engagement', visitor: VISITOR, seconds: 95 });
    await analytics.record({ type: 'engagement', visitor: OTHER, seconds: 99999 }); // capped at 30 min
    await analytics.record({ type: 'admin_signin', visitor: VISITOR });

    const report = await analytics.report({ days: 7 });
    expect(report.days).toHaveLength(7);
    expect(report.to).toBe('2026-11-29');
    expect(report.totals).toMatchObject({
      pageViews: 4, visits: 2, visitors: 2, newVisitors: 1, engagedSeconds: 95 + 1800, adminSignins: 1,
      avgSecondsPerVisit: Math.round((95 + 1800) / 2), pagesPerVisit: 2,
    });
    expect(report.months).toEqual([expect.objectContaining({ month: '2026-11', visitors: 2, pageViews: 4, visits: 2 })]);
    expect(report.courses).toEqual([{ key: 'CS310', count: 2 }, { key: 'MATH113', count: 1 }]);
    expect(report.pages[0]).toEqual({ key: 'course', count: 3 });
    expect(report.referrers).toEqual([{ key: 'google.com', count: 1 }, { key: 'reddit.com', count: 1 }]);
    // Only ids that expire on their own are kept for visitors; no other personal data.
    const visitorDocs = [...db.cols.analytics_visitors.rows.values()];
    expect(visitorDocs).toHaveLength(4);
    expect(visitorDocs.every((d) => d.expiresAt instanceof Date && Object.keys(d).length === 2)).toBe(true);
    expect(db.cols.analytics_visitors.createIndex).toHaveBeenCalledWith({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  });

  test('a returning visitor on a later day counts again that day but once in the month', async () => {
    const db = fakeDb();
    let now = NOON;
    const analytics = createAnalytics({ db, now: () => now });
    const event = { type: 'pageview', visitor: VISITOR, page: 'home', course: null, newSession: true, newVisitor: false, referrer: null };
    await analytics.record(event);
    now = new Date(NOON.getTime() + 86400 * 1000);
    await analytics.record(event);
    const report = await analytics.report({ days: 2 });
    expect(report.days.map((d) => d.visitors)).toEqual([1, 1]);
    expect(report.months[0].visitors).toBe(1);
  });
});

describe('analytics routes', () => {
  const ua = { 'user-agent': 'Mozilla/5.0 Chrome/130' };
  const makeApp = () => {
    const analytics = { record: jest.fn(async () => {}), report: jest.fn(async () => ({ totals: {} })) };
    const uploads = { adminEmail: jest.fn(async (token) => (token === 'good' ? 'admin@gmu.edu' : null)) };
    return { app: createApp({ analytics, uploads, catalog: {}, files: {}, search: {}, departments: {} }), analytics };
  };

  test('POST /api/analytics records a clean event and always answers 204', async () => {
    const { app, analytics } = makeApp();
    const body = JSON.stringify({ type: 'pageview', visitor: VISITOR, path: '/search', newSession: true });
    const res = await app({ rawPath: '/api/analytics', requestContext: { http: { method: 'POST' } }, headers: ua, body });
    expect(res.statusCode).toBe(204);
    expect(analytics.record).toHaveBeenCalledWith(expect.objectContaining({ type: 'pageview', page: 'search' }));

    const bad = await app({ rawPath: '/api/analytics', requestContext: { http: { method: 'POST' } }, headers: ua, body: '{oops' });
    expect(bad.statusCode).toBe(204);
    analytics.record.mockRejectedValueOnce(new Error('db down'));
    const down = await app({ rawPath: '/api/analytics', requestContext: { http: { method: 'POST' } }, headers: ua, body });
    expect(down.statusCode).toBe(204);
    expect(analytics.record).toHaveBeenCalledTimes(2);
  });

  test('GET /api/admin/analytics needs an admin and clamps days', async () => {
    const { app, analytics } = makeApp();
    const get = (headers, days) =>
      app({ rawPath: '/api/admin/analytics', requestContext: { http: { method: 'GET' } }, headers, queryStringParameters: { days } });
    expect((await get({}, '30')).statusCode).toBe(401);
    expect((await get({ authorization: 'Bearer nope' }, '30')).statusCode).toBe(403);
    const ok = await get({ authorization: 'Bearer good' }, '9999');
    expect(ok.statusCode).toBe(200);
    expect(analytics.report).toHaveBeenCalledWith({ days: 365 });
  });
});
