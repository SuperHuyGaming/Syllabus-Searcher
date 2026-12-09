const { json, HttpError } = require('../lib/http');
const { DEFAULT_SCHOOL } = require('../lib/terms');
const { buildTopicIndex, normalizeTag } = require('../lib/topics');

const TOPICS_CACHE = { 'Cache-Control': 'public, max-age=300, s-maxage=600, stale-while-revalidate=86400' };
const INDEX_TTL_MS = 5 * 60 * 1000;
// Building the index scans every offering and summary; on a cold Lambda that can pass the
// API's time limit. Wait this long, then answer "building" and let the scan finish for the
// next request (the same way the sitemap does).
const INDEX_WAIT_MS = 8000;
const BUILDING_CACHE = { 'Cache-Control': 'no-store' };

module.exports = ({ catalog, departments }) => {
  const indexCache = new Map(); // school -> { at, index }

  async function schoolParam(query) {
    const school = String(query.school || DEFAULT_SCHOOL).toLowerCase();
    if (!/^[a-z]{2,12}$/.test(school) || !(await departments.schoolExists(school))) {
      throw new HttpError(404, `No school called "${school}" on the site`);
    }
    return school;
  }

  const building = new Map(); // school -> in-flight build promise

  function startBuild(school) {
    if (!building.has(school)) {
      const job = Promise.all([catalog.listOfferings(), catalog.listSummaries ? catalog.listSummaries() : []])
        .then(([offerings, summaries]) => {
          const index = buildTopicIndex(offerings, summaries, school);
          indexCache.set(school, { at: Date.now(), index });
          return index;
        })
        .finally(() => building.delete(school));
      job.catch(() => {});
      building.set(school, job);
    }
    return building.get(school);
  }

  // Returns the index, a stale one while a fresh one builds, or null if none is ready in time.
  async function topicIndex(school) {
    const cached = indexCache.get(school);
    if (cached && Date.now() - cached.at < INDEX_TTL_MS) return cached.index;
    const job = startBuild(school);
    if (cached) return cached.index;
    let timer;
    const wait = new Promise((resolve) => {
      timer = setTimeout(() => resolve(null), INDEX_WAIT_MS);
    });
    return Promise.race([job, wait]).finally(() => clearTimeout(timer));
  }

  return [
    {
      method: 'GET',
      path: /^\/api\/topics$/,
      async handler({ query }) {
        const school = await schoolParam(query);
        const index = await topicIndex(school);
        if (!index) return json(200, { school, building: true, topics: [] }, BUILDING_CACHE);
        return json(200, { school, topics: index.tags }, TOPICS_CACHE);
      },
    },
    {
      method: 'GET',
      path: /^\/api\/topics\/([^/]+)$/,
      async handler({ params, query }) {
        const school = await schoolParam(query);
        let rawTag;
        try {
          rawTag = decodeURIComponent(params[0]);
        } catch {
          throw new HttpError(400, 'Invalid topic tag');
        }
        const key = normalizeTag(rawTag);
        if (!key) throw new HttpError(400, 'Invalid topic tag');
        const index = await topicIndex(school);
        if (!index) return json(200, { school, building: true, tag: rawTag, count: 0, courses: [] }, BUILDING_CACHE);
        const entry = index.byKey.get(key);
        if (!entry) throw new HttpError(404, 'No courses found for this topic');
        return json(200, { school, tag: entry.tag, count: entry.count, courses: entry.courses }, TOPICS_CACHE);
      },
    },
  ];
};
