const config = require('../config');
const { json, xml, binary, redirect, HttpError } = require('../lib/http');
const { isAllowedLink, readFileBuffer } = require('../repos/files');
const { normalizeCourse, courseInText, displayCourse, schoolOf, deptOf, deptKey, withoutSchool, DEFAULT_SCHOOL } = require('../lib/terms');
const { courseFromPath } = require('../lib/details');
const { mergeCourses, mergeCourse } = require('../lib/courselist');
const { groupByProfessor, professorSlug } = require('../lib/professors');
const { buildSitemap, newerIso, resolveSiteUrl } = require('../lib/sitemap');
const { topPassages } = require('../lib/passages');
const { limitVisitor } = require('../lib/visitorlimit');

// Browsers re-check every time (max-age=0), so an admin's approve or edit shows up
// on the next page load. CloudFront shares one copy for up to a minute, which keeps
// Lambda calls to about one per page per minute.
const CATALOG_CACHE = { 'Cache-Control': 'public, max-age=0, s-maxage=60' };
// The home search's professor names: CloudFront keeps a copy for 10 minutes and serves the old one
// for up to a day while it fetches a new one, so a visitor rarely waits for the full table scan.
const NAMES_CACHE = { 'Cache-Control': 'public, max-age=300, s-maxage=600, stale-while-revalidate=86400' };
// Sitemap changes only on scrapes or approved uploads; CloudFront caches it for an hour.
// Popular courses change slowly; an hour at the edge keeps the analytics and catalog reads rare.
const POPULAR_MIN_VIEWS = 1;
const POPULAR_LIMIT = 6;
const POPULAR_CACHE = { 'Cache-Control': 'public, max-age=600, s-maxage=3600, stale-while-revalidate=86400' };
const SITEMAP_CACHE = { 'Cache-Control': 'public, max-age=0, s-maxage=3600' };
// The quick sitemap (no professor pages) is replaced by the full one soon.
const QUICK_SITEMAP_CACHE = { 'Cache-Control': 'public, max-age=0, s-maxage=300' };
// Reading every syllabus record can take ~20 s on a cold start, past the function's limit, which
// made Google's sitemap fetch fail. The sitemap waits this long, then uses the quick list.
const SITEMAP_WAIT_MS = 8000;
// A campus shares a few addresses, so this is generous. Questions already answered this hour don't count:
// Cloudflare keeps those (proxy/src/rerank.js).
const QUESTIONS_PER_HOUR = 150;
// Everyone together. A question costs the model about two neurons, so a full day at this rate stays under
// Cloudflare's 10,000 free ones whatever plan the account is on.
const ALL_QUESTIONS_PER_HOUR = 200;
// File ids never get reused, so a syllabus file can be cached forever.
const FILE_CACHE = { 'Cache-Control': 'public, max-age=31536000, immutable' };
// Link-only redirects use a short cache so removals or link changes take effect quickly.
const LINK_CACHE = { 'Cache-Control': 'public, max-age=300' };
// Scraped HTML syllabi are untrusted: sandbox them so their scripts can't run on our domain.
const HTML_SANDBOX = {
  'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src * data:",
};

module.exports = ({ catalog, departments, files, search, coverage, analytics }) => {
  const hintsRepo = coverage || departments;
  // ?school=unc picks a school; GMU when it's left out, so old links keep working.
  async function schoolParam(query) {
    const school = String(query.school || DEFAULT_SCHOOL).toLowerCase();
    if (!/^[a-z]{2,12}$/.test(school) || !(await departments.schoolExists(school))) {
      throw new HttpError(404, `No school called "${school}" on the site`);
    }
    return school;
  }

  return [
    {
      method: 'GET',
      path: /^\/api\/popular-courses$/,
      // The school's most viewed course pages over the last 30 days that have syllabi,
      // falling back to the courses with the most syllabi when views are too few.
      async handler({ query }) {
        const school = await schoolParam(query);
        const courses = [];
        const seen = new Set();

        if (analytics?.courseViews) {
          const views = (await analytics.courseViews({ days: 30 }))
            .filter(({ key, count }) => count >= POPULAR_MIN_VIEWS && schoolOf(key) === school)
            .slice(0, 20);
          const titles = await catalog.titlesWithSyllabi(views.map((v) => v.key));
          for (const v of views) {
            if (!titles.has(v.key) || seen.has(v.key)) continue;
            seen.add(v.key);
            courses.push({ code: v.key, display: displayCourse(v.key), title: titles.get(v.key) });
            if (courses.length >= POPULAR_LIMIT) break;
          }
        }

        if (courses.length < POPULAR_LIMIT) {
          if (typeof catalog.listOfferings === 'function') {
            const counts = new Map();
            for (const o of await catalog.listOfferings()) {
              if (schoolOf(o.code) !== school || seen.has(o.code)) continue;
              const entry = counts.get(o.code) || { code: o.code, title: o.title || '', count: 0 };
              entry.count += 1;
              if (!entry.title && o.title) entry.title = o.title;
              counts.set(o.code, entry);
            }
            const topBySyllabi = [...counts.values()]
              .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code))
              .slice(0, POPULAR_LIMIT - courses.length);
            for (const c of topBySyllabi) {
              seen.add(c.code);
              courses.push({ code: c.code, display: displayCourse(c.code), title: c.title });
            }
          } else if (typeof departments.list === 'function' && typeof catalog.listCourses === 'function') {
            const topDepts = (await departments.list(school))
              .filter((d) => (d.withSyllabi ?? 0) > 0)
              .sort((a, b) => (b.withSyllabi ?? 0) - (a.withSyllabi ?? 0))
              .slice(0, 3);
            for (const d of topDepts) {
              if (courses.length >= POPULAR_LIMIT) break;
              const deptCourses = await catalog.listCourses(d.code);
              for (const c of deptCourses) {
                if (!c.hasSyllabi || seen.has(c.code)) continue;
                seen.add(c.code);
                courses.push({ code: c.code, display: c.display || displayCourse(c.code), title: c.title || '' });
                if (courses.length >= POPULAR_LIMIT) break;
              }
            }
          }
        }

        return json(200, { school, courses }, POPULAR_CACHE);
      },
    },
    {
      method: 'GET',
      path: /^\/api\/search$/,
      async handler({ query }) {
        const q = String(query.q || '').trim();
        if (q.length < 2) throw new HttpError(400, 'Type at least 2 characters');
        if (q.length > 100) throw new HttpError(400, 'Search is limited to 100 characters');
        const school = await schoolParam(query);
        let course;
        if (query.course) {
          course = normalizeCourse(String(query.course), school);
          if (!course) throw new HttpError(400, 'Course code should look like "CS 310"');
        }
        return json(
          200,
          {
            query: q,
            school,
            ...(course && { course }),
            results: await (course ? search.search(q, school, { course }) : search.search(q, school)),
          },
          CATALOG_CACHE
        );
      },
    },
    {
      method: 'GET',
      path: /^\/api\/schools$/,
      async handler() {
        return json(200, { schools: await departments.schools() }, CATALOG_CACHE);
      },
    },
    {
      method: 'GET',
      path: /^\/api\/departments$/,
      async handler({ query }) {
        const school = await schoolParam(query);
        return json(200, { school, departments: await departments.list(school) }, CATALOG_CACHE);
      },
    },
    {
      method: 'GET',
      path: /^\/api\/courses$/,
      // ?dept=MATH lists one department; ?q=data struct finds courses in any department.
      // Both take ?school=unc; "dept" may also be the full key ("unc:COMP").
      async handler({ query }) {
        if (query.q !== undefined) {
          const q = String(query.q).trim();
          if (q.length < 2) throw new HttpError(400, 'Type at least 2 characters');
          if (q.length > 60) throw new HttpError(400, 'Search is limited to 60 characters');
          const school = await schoolParam(query);
          const found = await departments.search(q, school);
          // The catalog drops old courses, but their syllabi are still here ("KINE 400").
          const named = courseInText(q, school);
          const old = named && !found.some((c) => c.code === named) ? await catalog.getCourseMeta(named) : null;
          const listed = old ? [{ code: named, dept: deptOf(named), display: displayCourse(named), title: old.title || '' }, ...found] : found;
          const withSyllabi = await catalog.coursesWithSyllabi(listed.map((c) => c.code));
          const courses = listed
            .map((c) => ({ ...c, hasSyllabi: withSyllabi.has(c.code) }))
            .filter((c) => c.hasSyllabi || !old || c.code !== named);
          return json(200, { query: q, courses }, CATALOG_CACHE);
        }
        const raw = String(query.dept || 'CS');
        const school = raw.includes(':') ? schoolOf(raw) : await schoolParam(query);
        const bare = withoutSchool(raw).toUpperCase();
        const dept = deptKey(bare, school);
        const known = /^[A-Z]{2,5}$/.test(bare) && (await departments.exists(dept));
        if (!known) throw new HttpError(404, `${bare} isn't a department at ${await departments.schoolName(school)}`);
        const [listed, official, info, allOfferings] = await Promise.all([
          catalog.listCourses(dept),
          departments.courses(dept),
          departments.get(dept),
          // Only for the 'Latest:' labels: a failed scan must not break the list.
          catalog.listOfferings ? catalog.listOfferings().catch(() => []) : Promise.resolve([]),
        ]);
        const latestByCode = new Map();
        for (const o of allOfferings || []) {
          if (!o.termKey || !o.code) continue;
          const prev = latestByCode.get(o.code);
          if (!prev || o.termKey > prev) latestByCode.set(o.code, o.termKey);
        }
        return json(
          200,
          { dept, display: bare, school, name: info?.name || bare, courses: mergeCourses(listed, official, latestByCode) },
          CATALOG_CACHE
        );
      },
    },
    {
      method: 'GET',
      path: /^\/api\/courses\/([^/]+)\/passages$/,
      async handler({ event, params, query }) {
        const code = courseFromPath(params[0]);
        const q = String(query.q || '').trim();
        if (q.length < 3) throw new HttpError(400, 'Type at least 3 characters');
        if (q.length > 200) throw new HttpError(400, 'Question is limited to 200 characters');
        await limitVisitor(catalog, event, 'ask', QUESTIONS_PER_HOUR);
        if (!(await catalog.hitRateLimit('ask:all', ALL_QUESTIONS_PER_HOUR))) {
          throw new HttpError(429, 'Many students are asking right now. Try again in a while.');
        }
        return json(200, { code, query: q, passages: topPassages(q, await search.courseTexts(code)) }, CATALOG_CACHE);
      },
    },
    {
      method: 'GET',
      path: /^\/api\/courses\/([^/]+)$/,
      async handler({ params }) {
        const code = courseFromPath(params[0]);
        const [course, official, hasOnlineHint] = await Promise.all([
          catalog.getCourse(code),
          departments.course(code),
          hintsRepo?.hasOnlineHint ? hintsRepo.hasOnlineHint(code) : false,
        ]);
        if (!course && !official) {
          throw new HttpError(404, `${displayCourse(code)} isn't in the ${await departments.schoolName(schoolOf(code))} catalog`);
        }
        const merged = mergeCourse(course, official);
        const links =
          merged.offerings?.length && files?.storedLinks
            ? await files.storedLinks(merged.offerings.flatMap((o) => [o.fileId, o.pdfFileId]))
            : new Map();
        // `noPreview`: the PDF is on another address, which the site's Content-Security-Policy keeps
        // the page from reading. It can only be opened.
        const offerings = links.size
          ? merged.offerings.map((o) => ({
              ...o,
              ...(links.get(o.fileId) === 'external' && { linked: true }),
              ...(links.has(o.pdfFileId || o.fileId) && { noPreview: true }),
            }))
          : merged.offerings;
        return json(
          200,
          { ...merged, offerings, hasOnlineHint: Boolean(hasOnlineHint), school: schoolOf(code), dept: deptOf(code) },
          CATALOG_CACHE
        );
      },
    },
    {
      method: 'GET',
      path: /^\/api\/status$/,
      // When the data last changed: the last full scrape or the last approved upload, whichever is newer.
      async handler() {
        const { scrapedAt = null, uploadedAt = null } = await catalog.getStatus();
        const times = [scrapedAt, uploadedAt].filter((t) => t && !Number.isNaN(Date.parse(t)));
        const lastUpdated = times.length ? new Date(Math.max(...times.map(Date.parse))).toISOString() : null;
        return json(200, { lastUpdated, scrapedAt, uploadedAt }, CATALOG_CACHE);
      },
    },
    {
      method: 'GET',
      path: /^\/api\/professors$/,
      // One school's professors: the same name at two schools is two people.
      async handler({ query }) {
        const school = await schoolParam(query);
        const offerings = (await catalog.listOfferings()).filter((o) => schoolOf(o.code) === school);
        const professors = groupByProfessor(offerings);
        // ?slug=: one professor's page. An exact slug wins; otherwise a slug that only one longer
        // name extends ("smith-j" for "Smith, John", "smith" for "smith-john"), so older links keep working.
        if (query.slug) {
          const slug = String(query.slug).toLowerCase();
          const initial = (name) => {
            const [last, first = ''] = name.split(',');
            return professorSlug(`${last} ${first.trim().charAt(0)}`);
          };
          const only = (list) => (list.length === 1 ? list[0] : null);
          const professor =
            professors.find((p) => p.slug === slug) ||
            // "gonzalez" is Ana Gonzalez, not David Gonzalez Samudio.
            only(professors.filter((p) => professorSlug(p.name.split(',')[0]) === slug)) ||
            only(professors.filter((p) => p.slug.startsWith(`${slug}-`) || initial(p.name) === slug));
          if (!professor) throw new HttpError(404, 'No professor found. They may be listed under a slightly different name.');
          return json(200, { school, professor }, CATALOG_CACHE);
        }
        // ?brief=1: what the home search and the directory list need (name, link, courses and how
        // many syllabi), about 1/10 of the full list's size.
        if (query.brief === '1') {
          const brief = professors.map(({ name, slug, courses, offerings: list }) => ({ name, slug, courses, syllabi: list.length }));
          return json(200, { school, professors: brief }, NAMES_CACHE);
        }
        return json(200, { school, professors }, CATALOG_CACHE);
      },
    },
    {
      method: 'GET',
      path: /^\/api\/sitemap\.xml$/,
      async handler({ event }) {
        let timer;
        const wait = new Promise((resolve) => {
          timer = setTimeout(() => resolve(null), SITEMAP_WAIT_MS);
        });
        const [schools, offerings, status] = await Promise.all([
          departments.schools(),
          Promise.race([catalog.listOfferings().catch(() => null), wait]).finally(() => clearTimeout(timer)),
          catalog.getStatus(),
        ]);
        const lastUpdated = newerIso(status?.scrapedAt, status?.uploadedAt);
        const baseUrl = resolveSiteUrl(event, config.siteUrl);
        if (offerings) return xml(buildSitemap({ baseUrl, schools, offerings, lastUpdated }), SITEMAP_CACHE);
        // The full list isn't ready (it keeps loading for the next request): course pages only.
        const keys = [...new Set([DEFAULT_SCHOOL, ...schools.map((s) => (typeof s === 'string' ? s : s?.key)).filter(Boolean)])];
        const codes = (await Promise.all(keys.map((key) => departments.codesWithSyllabi(key)))).flat();
        const quick = codes.map((code) => ({ code, instructors: [] }));
        return xml(buildSitemap({ baseUrl, schools, offerings: quick, lastUpdated }), QUICK_SITEMAP_CACHE);
      },
    },
    {
      method: 'GET',
      path: /^\/api\/syllabi\/([a-f0-9]{24})$/,
      async handler({ params }) {
        let file = await files.read('syllabi', params[0]);
        if (!file) throw new HttpError(404, 'Syllabus not found');
        // The file host can't add the sandbox a web page needs, so pages kept there are sent from here.
        if (file.storage === 'r2' && file.contentType.startsWith('text/html')) {
          const buffer = await readFileBuffer(file);
          if (!buffer) throw new HttpError(503, 'This syllabus could not be loaded. Try again in a minute.');
          file = { buffer, contentType: file.contentType, filename: file.filename };
        }
        if (file.link) {
          if (!isAllowedLink(file.link)) throw new HttpError(404, 'Syllabus not found');
          // Encode spaces and other unsafe characters (Georgia Tech file names have spaces); already
          // encoded ones like %20 stay as they are.
          return redirect(new URL(file.link).href, LINK_CACHE);
        }
        const isDoc = file.contentType === 'application/msword';
        const rawName = (file.filename || 'syllabus').replace(/"/g, '');
        const filename = isDoc && !/\.doc$/i.test(rawName) ? `${rawName}.doc` : rawName;
        const disposition = isDoc ? 'attachment' : 'inline';
        const extra = file.contentType.startsWith('text/html') ? HTML_SANDBOX : {};
        return binary(file.buffer, file.contentType, {
          ...FILE_CACHE,
          ...extra,
          'Content-Disposition': `${disposition}; filename="${filename}"`,
          'X-Content-Type-Options': 'nosniff',
        });
      },
    },
  ];
};
