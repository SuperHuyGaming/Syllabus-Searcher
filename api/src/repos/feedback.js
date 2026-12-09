// Visitor feedback on the site and catalog: problem reports about one syllabus, site-wide bug
// reports (reason 'site-bug'), and requests for courses that have no syllabus yet. Nothing
// personal is stored (no IP, name or account); a reporter may leave an email only so the admin
// can reply to a removal request or bug report.
//
// MongoDB collections:
//   reports           { _id, code, offeringId, fileId, reason, note, email, page, device,
//                       status: 'open'|'resolved', createdAt, resolvedAt, resolvedBy }
//   syllabus_requests { _id: course code, school, count, firstAt, lastAt }
const { ObjectId } = require('mongodb');
const { getDb } = require('./files');

const REASONS = ['wrong-course', 'not-a-syllabus', 'broken-link', 'wrong-details', 'removal', 'other'];
const MAX_OPEN_REPORTS = 2000; // a flood stops being stored long before it fills the database

function createFeedback({ db, now = () => new Date() } = {}) {
  const database = () => (db ? Promise.resolve(db) : getDb());
  const collection = async (name) => (await database()).collection(name);

  async function insertReport(doc) {
    const reports = await collection('reports');
    if ((await reports.countDocuments({ status: 'open' })) >= MAX_OPEN_REPORTS) return false;
    await reports.insertOne({ ...doc, status: 'open', createdAt: now().toISOString() });
    return true;
  }

  return {
    report({ code, offeringId = '', fileId = '', reason, note = '', email = '' }) {
      return insertReport({ code, offeringId, fileId, reason, note, email });
    },

    bugReport({ note, page = '', device = null, email = '' }) {
      return insertReport({ code: '', reason: 'site-bug', note, page, device, email });
    },

    // Oldest first, so a burst of new reports never hides older ones.
    async openReports() {
      const reports = await collection('reports');
      const [docs, total] = await Promise.all([
        reports.find({ status: 'open' }).sort({ createdAt: 1 }).limit(200).toArray(),
        reports.countDocuments({ status: 'open' }),
      ]);
      return { total, reports: docs.map(({ _id, ...rest }) => ({ id: String(_id), ...rest })) };
    },

    async resolve(id, by) {
      if (!/^[a-f0-9]{24}$/i.test(String(id))) return false;
      const reports = await collection('reports');
      const res = await reports.updateOne(
        { _id: new ObjectId(id), status: 'open' },
        { $set: { status: 'resolved', resolvedAt: now().toISOString(), resolvedBy: by } }
      );
      return res.matchedCount > 0;
    },

    // One more student wants this course's syllabus. Returns the new count.
    async request(code, school) {
      const requests = await collection('syllabus_requests');
      const at = now().toISOString();
      await requests.updateOne(
        { _id: code },
        { $inc: { count: 1 }, $set: { lastAt: at, school }, $setOnInsert: { firstAt: at } },
        { upsert: true }
      );
      const doc = await requests.findOne({ _id: code });
      return doc?.count || 1;
    },

    async requestCount(code) {
      const requests = await collection('syllabus_requests');
      const doc = await requests.findOne({ _id: code });
      return doc?.count || 0;
    },

    // Most-wanted courses first.
    async topRequests({ school, limit = 100 } = {}) {
      const requests = await collection('syllabus_requests');
      const docs = await requests.find(school ? { school: String(school) } : {}).sort({ count: -1, lastAt: -1 }).limit(limit).toArray();
      return docs.map(({ _id, ...rest }) => ({ code: _id, ...rest }));
    },

    // Link-only URLs that failed 2 or more consecutive checks (written by scraper/syllabus_scraper/linkcheck.py).
    async brokenLinks({ minFailures = 2, limit = 200 } = {}) {
      const checks = await collection('link_checks');
      const docs = await checks.find({ failures: { $gte: minFailures } }).sort({ checkedAt: -1 }).limit(limit).toArray();
      if (docs.length === 0) return [];
      const urls = docs.map((d) => d._id);
      const filesCol = await collection('stored_files');
      const fileDocs = await filesCol
        .find({ link: { $in: urls }, storage: { $exists: false } }, { projection: { _id: 1, link: 1 } })
        .toArray();
      const fileIdsByUrl = new Map();
      for (const f of fileDocs) {
        if (!fileIdsByUrl.has(f.link)) fileIdsByUrl.set(f.link, []);
        fileIdsByUrl.get(f.link).push(String(f._id));
      }
      return docs.map((d) => ({
        url: d._id,
        status: d.status ?? 0,
        checkedAt: d.checkedAt || '',
        failures: d.failures || 0,
        fileIds: fileIdsByUrl.get(d._id) || [],
      }));
    },
  };
}

module.exports = { createFeedback, REASONS };
