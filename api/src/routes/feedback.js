const crypto = require('node:crypto');
const config = require('../config');
const { json, header, bodyJson, clientIp, HttpError } = require('../lib/http');
const { normalizeCourse, displayCourse, schoolOf, DEFAULT_SCHOOL } = require('../lib/terms');
const { REASONS } = require('../repos/feedback');

const NO_STORE = { 'Cache-Control': 'no-store' };
const REQUESTS_CACHE = { 'Cache-Control': 'public, max-age=60, s-maxage=300' };
const TOP_REQUESTS_LIMIT = 6;
const REPORTS_PER_HOUR = 10;
const BUG_REPORTS_PER_HOUR = 5;
const REQUESTS_PER_HOUR = 20;
const MAX_NOTE = 1000;
const MIN_BUG_NOTE = 10;
const MAX_BUG_NOTE = 2000;
const MAX_PAGE = 300;
const MAX_UA = 300;
const MAX_DIM = 10000;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const OBJECT_ID = /^[a-f0-9]{24}$/;

const text = (value, max) => String(value ?? '').trim().slice(0, max);

function validEmail(raw) {
  const email = String(raw ?? '').trim();
  if (email.length > 254 || (email && !EMAIL.test(email))) {
    throw new HttpError(400, 'That email address does not look right');
  }
  return email;
}

function sanitizePage(raw) {
  if (typeof raw !== 'string') return '';
  const page = raw.trim();
  if (!page.startsWith('/') || page.startsWith('//')) return '';
  return page.slice(0, MAX_PAGE);
}

function clampDim(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(MAX_DIM, Math.round(value)));
}

function sanitizeDevice(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const width = clampDim(raw.width);
  const height = clampDim(raw.height);
  const ua = typeof raw.ua === 'string' ? raw.ua.trim().slice(0, MAX_UA) : '';
  if (width === null && height === null && !ua) return null;
  return { width, height, ua };
}

function objectBody(event) {
  const body = bodyJson(event);
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Body must be a JSON object');
  return body;
}

function courseFromPath(raw) {
  let code = null;
  try {
    code = normalizeCourse(decodeURIComponent(raw));
  } catch {
    // malformed %-encoding
  }
  if (!code) throw new HttpError(400, 'Course code should look like "CS 310"');
  return code;
}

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

  function courseCode(raw) {
    const code = normalizeCourse(String(raw || ''));
    if (!code) throw new HttpError(400, 'Course code should look like "CS 310"');
    return code;
  }

  // Run after the rate limit, so a flood of rejected calls costs no database reads.
  async function requireKnown(code) {
    const [course, official] = await Promise.all([catalog.getCourseMeta(code), departments.course(code)]);
    if (!course && !official) throw new HttpError(404, 'That course is not in the catalog');
  }

  return [
    {
      method: 'POST',
      path: /^\/api\/reports$/,
      async handler({ event }) {
        const body = objectBody(event);
        const reason = String(body.reason || '');
        if (!REASONS.includes(reason)) throw new HttpError(400, 'Choose what is wrong');
        const rawEmail = validEmail(body.email);
        const fileId = String(body.fileId || '');
        if (fileId && !OBJECT_ID.test(fileId)) throw new HttpError(400, 'Unknown syllabus');
        const code = courseCode(body.code);
        await limit(event, 'report', REPORTS_PER_HOUR);
        await requireKnown(code);
        const stored = await feedback.report({
          code, fileId, reason, email: reason === 'removal' ? rawEmail : '',
          offeringId: text(body.offeringId, 200), note: text(body.note, MAX_NOTE),
        });
        if (!stored) {
          console.error('reports: open report cap reached; a report was refused');
          throw new HttpError(503, 'Reports are paused right now. Please email us instead.');
        }
        return json(201, { ok: true }, NO_STORE);
      },
    },
    {
      method: 'POST',
      path: /^\/api\/bug-reports$/,
      async handler({ event }) {
        const body = objectBody(event);
        const note = typeof body.note === 'string' ? body.note.trim() : '';
        if (note.length < MIN_BUG_NOTE || note.length > MAX_BUG_NOTE) {
          throw new HttpError(400, 'Tell us what went wrong');
        }
        const email = validEmail(body.email);
        const page = sanitizePage(body.page);
        const device = sanitizeDevice(body.device);
        await limit(event, 'bug', BUG_REPORTS_PER_HOUR);
        const stored = await feedback.bugReport({ note, page, device, email });
        if (!stored) {
          console.error('bug-reports: open report cap reached; a bug report was refused');
          throw new HttpError(503, 'Reports are paused right now. Please email us instead.');
        }
        return json(201, { ok: true }, NO_STORE);
      },
    },
    {
      method: 'GET',
      path: /^\/api\/requests$/,
      async handler({ query }) {
        const school = String(query.school || DEFAULT_SCHOOL).toLowerCase();
        const schoolOk = typeof departments?.schoolExists === 'function' ? await departments.schoolExists(school) : school === DEFAULT_SCHOOL;
        if (!/^[a-z]{2,12}$/.test(school) || !schoolOk) {
          throw new HttpError(404, `No school called "${school}" on the site`);
        }
        const top = await feedback.topRequests({ school, limit: 100 });
        if (!top.length) return json(200, { school, requests: [] }, REQUESTS_CACHE);
        const withSyllabi = await catalog.coursesWithSyllabi(top.map((r) => r.code));
        const missing = top.filter((r) => !withSyllabi.has(r.code)).slice(0, TOP_REQUESTS_LIMIT);
        const titles =
          missing.length && typeof departments.titles === 'function'
            ? await departments.titles(missing.map((r) => r.code))
            : new Map();
        const requests = missing.map((r) => ({
          code: r.code,
          display: displayCourse(r.code),
          title: titles.get(r.code) || '',
          count: r.count || 0,
        }));
        return json(200, { school, requests }, REQUESTS_CACHE);
      },
    },
    {
      method: 'GET',
      path: /^\/api\/requests\/([^/]+)$/,
      async handler({ params }) {
        const code = courseFromPath(params[0]);
        return json(200, { code, count: await feedback.requestCount(code) }, NO_STORE);
      },
    },
    {
      method: 'POST',
      path: /^\/api\/requests$/,
      async handler({ event }) {
        const code = courseCode(objectBody(event).code);
        await limit(event, 'request', REQUESTS_PER_HOUR);
        await requireKnown(code);
        return json(200, { code, count: await feedback.request(code, schoolOf(code)) }, NO_STORE);
      },
    },
    {
      method: 'GET',
      path: /^\/api\/admin\/feedback$/,
      async handler({ event, query }) {
        await requireAdmin(event);
        const school = /^[a-z]{2,12}$/.test(query.school || '') ? query.school : undefined;
        const [open, requests, rawBroken] = await Promise.all([
          feedback.openReports(),
          feedback.topRequests({ school }),
          feedback.brokenLinks ? feedback.brokenLinks() : [],
        ]);
        let brokenLinks = rawBroken;
        if (rawBroken.length > 0 && catalog.listOfferings) {
          const offerings = await catalog.listOfferings();
          const byFile = new Map();
          for (const o of offerings) {
            if (!byFile.has(o.fileId)) byFile.set(o.fileId, o);
          }
          brokenLinks = rawBroken.map((b) => {
            const match = (b.fileIds || []).map((id) => byFile.get(id)).find(Boolean);
            return {
              url: b.url,
              status: b.status,
              checkedAt: b.checkedAt,
              failures: b.failures,
              code: match?.code || '',
              display: match?.display || '',
            };
          });
        }
        return json(200, { reports: open.reports, openReports: open.total, requests, brokenLinks }, NO_STORE);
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
