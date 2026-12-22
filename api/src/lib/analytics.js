// Validates analytics events sent by the browser (client/src/lib/analytics.js).
// Anything unexpected is dropped rather than stored, so a bad client can't write arbitrary fields.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HOST = /^[a-z0-9](?:[a-z0-9-]{0,62}\.)+[a-z]{2,24}$/i;
const COURSE = /^(?:[a-z]{2,8}:)?[A-Z]{2,5}\d{2,4}[A-Z]?$/i;
const BOT = /bot|crawl|spider|slurp|headless|lighthouse|preview|facebookexternalhit|monitor|curl|wget|python|axios/i;
const TYPES = new Set(['pageview', 'engagement', 'admin_signin']);

// Page types the report groups by; a route not listed here counts as "other".
function pageOf(path) {
  const clean = String(path || '').split(/[?#]/)[0];
  if (!clean.startsWith('/') || clean.length > 200) return null;
  if (/^\/admin(\/|$)/.test(clean)) return null; // admins don't count as visitors
  if (clean === '/') return { page: 'home' };
  const course = clean.match(/^\/courses\/([^/]+)\/?$/);
  if (course) {
    let code;
    try {
      code = decodeURIComponent(course[1]).replace(/\s+/g, '');
    } catch {
      code = '';
    }
    return { page: 'course', course: COURSE.test(code) ? code.toUpperCase().replace(/^([A-Z]+):/, (m) => m.toLowerCase()) : null };
  }
  if (/^\/professors\/[^/]+\/?$/.test(clean)) return { page: 'professor' };
  const known = { '/professors': 'professors', '/search': 'search', '/upload': 'upload', '/privacy': 'privacy' };
  return { page: known[clean.replace(/\/$/, '')] || 'other' };
}

function isBot(userAgent) {
  return !userAgent || BOT.test(userAgent);
}

// Returns a clean event, or null when it should be ignored.
function parseEvent(body, { userAgent = '', siteHosts = [] } = {}) {
  if (!body || typeof body !== 'object' || isBot(userAgent)) return null;
  const type = String(body.type || '');
  if (!TYPES.has(type) || !UUID.test(String(body.visitor || ''))) return null;
  const visitor = String(body.visitor).toLowerCase();

  if (type === 'admin_signin') return { type, visitor };

  if (type === 'engagement') {
    const seconds = Number(body.seconds);
    if (!Number.isFinite(seconds) || seconds <= 0) return null;
    return { type, visitor, seconds };
  }

  const page = pageOf(body.path);
  if (!page) return null;
  let referrer = String(body.referrer || '').toLowerCase().replace(/^www\./, '');
  if (referrer.length > 253 || !HOST.test(referrer) || siteHosts.some((h) => referrer === h || referrer.endsWith(`.${h}`))) referrer = null;
  return {
    type,
    visitor,
    page: page.page,
    course: page.course || null,
    newSession: body.newSession === true,
    newVisitor: body.newVisitor === true,
    referrer,
  };
}

module.exports = { parseEvent, pageOf, isBot };
