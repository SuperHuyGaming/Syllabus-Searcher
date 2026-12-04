const crypto = require('node:crypto');
const config = require('../config');
const { json, header, bodyJson, clientIp, HttpError } = require('../lib/http');
const { normalizeCourse, schoolOf } = require('../lib/terms');
const { REASONS } = require('../repos/feedback');

const NO_STORE = { 'Cache-Control': 'no-store' };
const REPORTS_PER_HOUR = 10;
const REQUESTS_PER_HOUR = 30;
const MAX_NOTE = 1000;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const OBJECT_ID = /^[a-f0-9]{24}$/;

const text = (value, max) => String(value ?? '').trim().slice(0, max);

// Problem reports on a syllabus and requests for missing ones (repos/feedback.js), plus the admin
// view of both.
module.exports = ({ feedback, catalog, departments, uploads }) => {
  if (!feedback) return [];

  async function requireAdmin(event) {
    const token = (header(event, 'authorization') || '').replace(/^Bearer\s+/i, '');
    if (!token) throw new HttpError(401, 'Sign in first');
    const email = await uploads.adminEmail(token);
    if (!email) throw new HttpError(403, 'This account is not an admin');
    return email;
  }

  // Per visitor, hashed like uploads (routes/uploads.js), so no IP address is stored.
  async function limit(event, kind, max) {
    const ipHash = crypto.createHash('sha256').update(config.ipHashSalt + clientIp(event, config.proxySecret)).digest('hex');
    if (!(await catalog.hitRateLimit(`${kind}:${ipHash}`, max))) {
      throw new HttpError(429, 'Too many in a short time. Try again in an hour.');
    }
  }

  async function knownCourse(raw) {
    const code = normalizeCourse(String(raw || ''));
    if (!code) throw new HttpError(400, 'Course code should look like "CS 310"');
    const [course, official] = await Promise.all([catalog.getCourse(code), departments.course(code)]);
    if (!course && !official) throw new HttpError(404, 'That course is not in the catalog');
    return code;
  }

  return [
    {
      method: 'POST',
      path: /^\/api\/reports$/,
      async handler({ event }) {
        const body = bodyJson(event);
        const reason = String(body.reason || '');
        if (!REASONS.includes(reason)) throw new HttpError(400, 'Choose what is wrong');
        const email = text(body.email, 254);
        if (email && !EMAIL.test(email)) throw new HttpError(400, 'That email address does not look right');
        const fileId = OBJECT_ID.test(String(body.fileId || '')) ? String(body.fileId) : '';
        const code = await knownCourse(body.code);
        await limit(event, 'report', REPORTS_PER_HOUR);
        await feedback.report({
          code, fileId, reason, email, offeringId: text(body.offeringId, 200), note: text(body.note, MAX_NOTE),
        });
        return json(201, { ok: true }, NO_STORE);
      },
    },
    {
      method: 'GET',
      path: /^\/api\/requests\/([^/]+)$/,
      async handler({ params }) {
        const code = normalizeCourse(decodeURIComponent(params[0]));
        if (!code) throw new HttpError(400, 'Course code should look like "CS 310"');
        return json(200, { code, count: await feedback.requestCount(code) }, NO_STORE);
      },
    },
    {
      method: 'POST',
      path: /^\/api\/requests$/,
      async handler({ event }) {
        const code = await knownCourse(bodyJson(event).code);
        await limit(event, 'request', REQUESTS_PER_HOUR);
        return json(200, { code, count: await feedback.request(code, schoolOf(code)) }, NO_STORE);
      },
    },
    {
      method: 'GET',
      path: /^\/api\/admin\/feedback$/,
      async handler({ event, query }) {
        await requireAdmin(event);
        const [reports, requests] = await Promise.all([
          feedback.openReports(),
          feedback.topRequests({ school: query.school || undefined }),
        ]);
        return json(200, { reports, requests }, NO_STORE);
      },
    },
    {
      method: 'POST',
      path: /^\/api\/admin\/reports\/([a-f0-9]{24})\/resolve$/,
      async handler({ event, params }) {
        const by = await requireAdmin(event);
        if (!(await feedback.resolve(params[0], by))) throw new HttpError(404, 'That report is already resolved');
        return json(200, { ok: true }, NO_STORE);
      },
    },
  ];
};
