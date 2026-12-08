// First-party site analytics: anonymous counters for the admin Analytics tab and advertiser reports.
//
// Nothing personal is stored: no name, email, IP address or user agent. The browser sends a random
// visitor id (localStorage) and session id (sessionStorage); they are only used to count unique
// visitors, and those records expire on their own. Everything else is a counter.
//
// MongoDB collections:
//   analytics_daily    { _id: 'YYYY-MM-DD', pageViews, visits, visitors, newVisitors, engagedSeconds,
//                        adminSignins, pages: { home: n, course: n, ... }, courses: { CS310: n },
//                        referrers: { 'google_com': n } }       (keys encoded by encodeKey)
//   analytics_monthly  { _id: 'YYYY-MM', same counters }
//   analytics_visitors { _id: 'd:YYYY-MM-DD:<id>' or 'm:YYYY-MM:<id>', expiresAt }  (TTL index)
// Days and months are in New York time (GMU's time zone).
const { getDb } = require('./files');

const TIME_ZONE = 'America/New_York';
const DAY_VISITOR_TTL_DAYS = 3;
const MONTH_VISITOR_TTL_DAYS = 40;
const MAX_ENGAGED_SECONDS = 30 * 60; // one report per page; longer than this is a tab left open
const TOP = 20;
const COUNTERS = ['pageViews', 'visits', 'visitors', 'newVisitors', 'engagedSeconds', 'adminSignins'];

function dayOf(date) {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

const monthOf = (day) => day.slice(0, 7);

// Field names can't contain "." or start with "$".
const encodeKey = (key) => String(key).replace(/%/g, '%25').replace(/\./g, '%2E').replace(/^\$/, '%24');
const decodeKey = (key) => String(key).replace(/%24/g, '$').replace(/%2E/g, '.').replace(/%25/g, '%');

function addDays(day, n) {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + n);
  return date.toISOString().slice(0, 10);
}

// Sums a map of counters over several documents and returns the top entries.
function top(docs, field, limit = TOP) {
  const totals = new Map();
  for (const doc of docs) {
    for (const [key, n] of Object.entries(doc[field] || {})) {
      totals.set(decodeKey(key), (totals.get(decodeKey(key)) || 0) + (n || 0));
    }
  }
  return [...totals.entries()]
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
    .slice(0, limit);
}

function counters(doc = {}) {
  return Object.fromEntries(COUNTERS.map((name) => [name, doc[name] || 0]));
}

// Averages advertisers ask for: time per visit and pages per visit.
function withAverages(row) {
  return {
    ...row,
    avgSecondsPerVisit: row.visits ? Math.round(row.engagedSeconds / row.visits) : 0,
    pagesPerVisit: row.visits ? Math.round((row.pageViews / row.visits) * 10) / 10 : 0,
  };
}

function createAnalytics({ db, now = () => new Date() } = {}) {
  const database = () => (db ? Promise.resolve(db) : getDb());
  const collection = async (name) => (await database()).collection(name);
  let indexed = null;

  function ensureIndexes() {
    indexed ||= collection('analytics_visitors')
      .then((c) => c.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }))
      .catch((err) => {
        indexed = null;
        throw err;
      });
    return indexed;
  }

  // True the first time this key is seen (until it expires).
  async function firstSeen(key, ttlDays) {
    const visitors = await collection('analytics_visitors');
    const expiresAt = new Date(now().getTime() + ttlDays * 86400 * 1000);
    const result = await visitors.updateOne({ _id: key }, { $setOnInsert: { expiresAt } }, { upsert: true });
    return Boolean(result.upsertedCount);
  }

  async function bump(day, inc) {
    if (!Object.keys(inc).length) return;
    const [daily, monthly] = await Promise.all([collection('analytics_daily'), collection('analytics_monthly')]);
    await Promise.all([
      daily.updateOne({ _id: day }, { $inc: inc }, { upsert: true }),
      monthly.updateOne({ _id: monthOf(day) }, { $inc: inc }, { upsert: true }),
    ]);
  }

  return {
    dayOf,

    // `event` is already validated by the route (lib/analytics.js parseEvent).
    async record(event) {
      await ensureIndexes();
      const day = dayOf(now());
      const inc = {};
      if (event.type === 'pageview') {
        inc.pageViews = 1;
        inc[`pages.${encodeKey(event.page)}`] = 1;
        if (event.course) inc[`courses.${encodeKey(event.course)}`] = 1;
        if (event.newSession) {
          inc.visits = 1;
          if (event.referrer) inc[`referrers.${encodeKey(event.referrer)}`] = 1;
        }
        if (event.newVisitor) inc.newVisitors = 1;
        const [dayFirst, monthFirst] = await Promise.all([
          firstSeen(`d:${day}:${event.visitor}`, DAY_VISITOR_TTL_DAYS),
          firstSeen(`m:${monthOf(day)}:${event.visitor}`, MONTH_VISITOR_TTL_DAYS),
        ]);
        // "visitors" means unique visitors in that day (daily doc) or month (monthly doc).
        if (dayFirst || monthFirst) {
          const [daily, monthly] = await Promise.all([collection('analytics_daily'), collection('analytics_monthly')]);
          await Promise.all([
            dayFirst && daily.updateOne({ _id: day }, { $inc: { visitors: 1 } }, { upsert: true }),
            monthFirst && monthly.updateOne({ _id: monthOf(day) }, { $inc: { visitors: 1 } }, { upsert: true }),
          ]);
        }
      } else if (event.type === 'engagement') {
        inc.engagedSeconds = Math.min(MAX_ENGAGED_SECONDS, Math.max(0, Math.round(event.seconds)));
      } else if (event.type === 'admin_signin') {
        inc.adminSignins = 1;
      }
      await bump(day, inc);
    },

    // Last `days` days (one row per day, zeros where nothing happened) and the last 12 months.
    // Course page views summed over the last `days`, most viewed first: [{ key: 'CS310', count }].
    async courseViews({ days = 30 } = {}) {
      const today = dayOf(now());
      const daily = await collection('analytics_daily');
      const dayDocs = await daily.find({ _id: { $gte: addDays(today, -(days - 1)), $lte: today } }, { projection: { courses: 1 } }).toArray();
      return top(dayDocs, 'courses', 200);
    },

    async report({ days = 30 } = {}) {
      const today = dayOf(now());
      const from = addDays(today, -(days - 1));
      const [daily, monthly] = await Promise.all([collection('analytics_daily'), collection('analytics_monthly')]);
      const dayDocs = await daily.find({ _id: { $gte: from, $lte: today } }).toArray();
      const byDay = new Map(dayDocs.map((d) => [d._id, d]));
      const series = [];
      for (let day = from; day <= today; day = addDays(day, 1)) {
        series.push(withAverages({ day, ...counters(byDay.get(day)) }));
      }
      const firstMonth = monthOf(addDays(`${monthOf(today)}-15`, -330));
      const monthDocs = await monthly.find({ _id: { $gte: firstMonth, $lte: monthOf(today) } }).toArray();
      const months = monthDocs
        .sort((a, b) => b._id.localeCompare(a._id))
        .map((m) => withAverages({ month: m._id, ...counters(m) }));

      const totals = counters();
      for (const row of series) for (const name of COUNTERS) totals[name] += row[name];
      // Unique visitors over the range can't be summed from days (one person visits many days);
      // the visitor count for the range is the sum of daily uniques, labeled as such in the UI.
      return {
        from,
        to: today,
        days: series,
        totals: withAverages(totals),
        months,
        pages: top(dayDocs, 'pages'),
        courses: top(dayDocs, 'courses'),
        referrers: top(dayDocs, 'referrers'),
      };
    },
  };
}

module.exports = { createAnalytics, dayOf, encodeKey, decodeKey, addDays, MAX_ENGAGED_SECONDS };
