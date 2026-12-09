const { json, HttpError } = require('../lib/http');
const { DEFAULT_SCHOOL } = require('../lib/terms');
const { buildTopicIndex, normalizeTag } = require('../lib/topics');

const TOPICS_CACHE = { 'Cache-Control': 'public, max-age=300, s-maxage=600, stale-while-revalidate=86400' };
const INDEX_TTL_MS = 5 * 60 * 1000;

module.exports = ({ catalog, departments }) => {
  const indexCache = new Map(); // school -> { at, index }

  async function schoolParam(query) {
    const school = String(query.school || DEFAULT_SCHOOL).toLowerCase();
    if (!/^[a-z]{2,12}$/.test(school) || !(await departments.schoolExists(school))) {
      throw new HttpError(404, `No school called "${school}" on the site`);
    }
    return school;
  }

  async function topicIndex(school) {
    const cached = indexCache.get(school);
    if (cached && Date.now() - cached.at < INDEX_TTL_MS) return cached.index;
    const [offerings, summaries] = await Promise.all([
      catalog.listOfferings(),
      catalog.listSummaries ? catalog.listSummaries() : [],
    ]);
    const index = buildTopicIndex(offerings, summaries, school);
    indexCache.set(school, { at: Date.now(), index });
    return index;
  }

  return [
    {
      method: 'GET',
      path: /^\/api\/topics$/,
      async handler({ query }) {
        const school = await schoolParam(query);
        const { tags } = await topicIndex(school);
        return json(200, { school, topics: tags }, TOPICS_CACHE);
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
        const { byKey } = await topicIndex(school);
        const entry = byKey.get(key);
        if (!entry) throw new HttpError(404, 'No courses found for this topic');
        return json(200, { school, tag: entry.tag, count: entry.count, courses: entry.courses }, TOPICS_CACHE);
      },
    },
  ];
};
