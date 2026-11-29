const { json, header, bodyJson, HttpError } = require('../lib/http');
const { parseEvent } = require('../lib/analytics');

const NO_STORE = { 'Cache-Control': 'no-store' };
// Our own hosts never count as referrers.
const SITE_HOSTS = ['bentruong.dev', 'cloudfront.net', 'onrender.com', 'localhost'];

module.exports = ({ analytics, uploads }) => {
  if (!analytics) return [];

  async function requireAdmin(event) {
    const token = (header(event, 'authorization') || '').replace(/^Bearer\s+/i, '');
    if (!token) throw new HttpError(401, 'Sign in first');
    const email = await uploads.adminEmail(token);
    if (!email) throw new HttpError(403, 'This account is not an admin');
    return email;
  }

  return [
    {
      // Sent by the browser (often with navigator.sendBeacon, as text/plain JSON). Always 204, so a
      // dropped or ignored event never shows an error to the visitor.
      method: 'POST',
      path: /^\/api\/analytics$/,
      async handler({ event }) {
        let body;
        try {
          body = bodyJson(event);
        } catch {
          body = null;
        }
        const clean = parseEvent(body, { userAgent: header(event, 'user-agent') || '', siteHosts: SITE_HOSTS });
        if (clean) {
          try {
            await analytics.record(clean);
          } catch (err) {
            console.error('analytics', err.message);
          }
        }
        return { statusCode: 204, headers: NO_STORE, body: '' };
      },
    },
    {
      method: 'GET',
      path: /^\/api\/admin\/analytics$/,
      async handler({ event, query }) {
        await requireAdmin(event);
        const days = Math.min(365, Math.max(1, parseInt(query.days, 10) || 30));
        return json(200, await analytics.report({ days }), NO_STORE);
      },
    },
  ];
};
