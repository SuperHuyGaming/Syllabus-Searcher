const { json, binary, header, bodyJson, HttpError } = require('../lib/http');
const { termOf, displayCourse, deptOf, schoolOf } = require('../lib/terms');
const {
  parseReviewDetails,
  parseCourse,
  courseFromPath,
  requireDepartment,
  parseTermInput,
  parseSection,
  parseInstructors,
} = require('../lib/details');
const { checkUpload: aiCheck } = require('../lib/ai');
const { fileText } = require('../lib/text');
const { aiReview } = require('../lib/review');
const { renameProfessor } = require('../lib/rename');
const { summarize: aiSummarize, cleanSummary } = require('../lib/ai');
const { summarizeFile } = require('../lib/summary');
const { createScrapeTrigger } = require('../lib/github');

const UUID = '([0-9a-f-]{36})';
const FILE_ID = '([a-f0-9]{24})';
const NO_STORE = { 'Cache-Control': 'no-store' };
// Uploaded HTML is untrusted: if it's ever opened directly, its scripts can't run.
const HTML_SANDBOX = { 'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:" };

module.exports = ({
  catalog,
  departments,
  files,
  uploads,
  search,
  coverage,
  checkUpload = aiCheck,
  readText = fileText,
  summarize = aiSummarize,
  scrape = createScrapeTrigger(),
}) => {
  const coverageRepo = coverage || departments;
  async function requireAdmin(event) {
    const token = (header(event, 'authorization') || '').replace(/^Bearer\s+/i, '');
    if (!token) throw new HttpError(401, 'Sign in first');
    const email = await uploads.adminEmail(token);
    if (!email) throw new HttpError(403, 'This account is not an admin');
    return email;
  }

  // GitHub errors (bad token, rate limit) become a 502 the admin page can show.
  async function githubCall(fn) {
    try {
      return await fn();
    } catch (err) {
      throw new HttpError(502, err.message);
    }
  }

  async function pendingUpload(id) {
    const upload = await uploads.get(id);
    if (!upload) throw new HttpError(404, 'Upload not found');
    if (upload.status !== 'pending') throw new HttpError(409, `Upload was already ${upload.status}`);
    return upload;
  }

  // A new course needs a title; an existing one keeps its stored title unless one is given.
  // A catalog course's first syllabus takes the catalog's title.
  async function courseTitle(code, title) {
    const meta = title ? null : await catalog.getCourseMeta(code);
    const official = title || meta?.title ? null : await departments.course(code);
    const courseTitle = String(title || meta?.title || official?.title || '').trim();
    if (!courseTitle) throw new HttpError(400, `Add a course title for ${displayCourse(code)}`);
    if (courseTitle.length > 120) throw new HttpError(400, 'Course title is too long');
    return courseTitle;
  }

  // A missing summary never blocks the admin, so errors are logged and reported, not thrown.
  async function trySummary(fileId, timeoutMs) {
    try {
      return await summarizeFile({ catalog, files, fileId, readText, summarize, timeoutMs });
    } catch (err) {
      console.error('summary failed', err);
      return { unavailable: 'The summary could not be saved.' };
    }
  }

  async function offering(code, id) {
    const found = typeof id === 'string' && (await catalog.getOffering(parseCourse(code), id));
    if (!found) throw new HttpError(404, 'Syllabus not found');
    return found;
  }

  async function fileCodes(fileId, extra = []) {
    try {
      const fromSearch = (await search?.codesForFile?.(fileId)) || [];
      return [...new Set([...extra, ...fromSearch].filter(Boolean))];
    } catch {
      return [...new Set(extra.filter(Boolean))];
    }
  }

  // A file's offerings, looked up by course; if the hinted courses list none, the slow full
  // scan makes sure (a just-approved upload whose course the admin changed has no search entry).
  async function fileOfferings(fileId, extra = []) {
    const codes = await fileCodes(fileId, extra);
    const found = codes.length ? await catalog.offeringsForFile(fileId, codes) : [];
    return found.length ? found : catalog.offeringsForFile(fileId);
  }

  // Keeps full-text search in step with the catalog. Search is a convenience,
  // so a failure here is logged rather than undoing the admin's change.
  async function refreshSearch(fileId, codes) {
    if (!search) return;
    try {
      const targetCodes = codes ?? (await fileCodes(fileId));
      await search.refresh(fileId, await catalog.offeringsForFile(fileId, targetCodes));
    } catch (err) {
      console.error('search refresh failed', err);
    }
  }

  return [
    {
      method: 'GET',
      path: /^\/api\/admin\/uploads$/,
      async handler({ event }) {
        await requireAdmin(event);
        return json(200, { uploads: await uploads.listPending() }, NO_STORE);
      },
    },
    {
      method: 'GET',
      path: new RegExp(`^/api/admin/uploads/${UUID}/file$`),
      async handler({ event, params }) {
        await requireAdmin(event);
        const upload = await uploads.get(params[0]);
        const file = upload && (await files.read('pending', upload.file_id));
        if (!file || !file.buffer) throw new HttpError(404, 'File not found');
        // The admin page draws the file itself, so it is never meant to run as a page:
        // any file type gets the sandbox, and it's shown inline rather than saved.
        return binary(file.buffer, file.contentType, {
          ...NO_STORE,
          ...HTML_SANDBOX,
          'Content-Disposition': `inline; filename="${(file.filename || 'upload').replace(/"/g, '')}"`,
          'X-Content-Type-Options': 'nosniff',
        });
      },
    },
    {
      // Runs the AI check again, e.g. after the free quota ran out at upload time.
      // It checks the details as currently typed on the card, if any are sent.
      method: 'POST',
      path: new RegExp(`^/api/admin/uploads/${UUID}/ai-check$`),
      async handler({ event, params }) {
        await requireAdmin(event);
        const upload = await pendingUpload(params[0]);
        const body = bodyJson(event);
        const details = parseReviewDetails({
          course: body.course ?? upload.course_code,
          school: schoolOf(upload.course_code),
          term: body.term ?? upload.term_key,
          section: body.section ?? upload.section,
          instructor: body.instructor ?? upload.instructor,
        });
        const file = await files.read('pending', upload.file_id);
        if (!file || !file.buffer) throw new HttpError(404, 'The uploaded file is missing');
        const ai = await aiReview({ catalog, departments, buffer: file.buffer, contentType: file.contentType, details, readText, checkUpload });
        // The AI takes seconds, and the virus scan may have saved its result meanwhile.
        const detected = { ...(await uploads.get(upload.id))?.detected, ai };
        const saved = await uploads.saveDetected(upload.id, detected);
        return json(200, saved || { ...upload, detected }, NO_STORE);
      },
    },
    {
      method: 'POST',
      path: new RegExp(`^/api/admin/uploads/${UUID}/approve$`),
      async handler({ event, params }) {
        const reviewer = await requireAdmin(event);
        const upload = await pendingUpload(params[0]);
        const body = bodyJson(event);

        // The admin can correct what the student typed before publishing.
        const details = parseReviewDetails({
          course: body.course ?? upload.course_code,
          school: schoolOf(upload.course_code),
          term: body.term ?? upload.term_key,
          section: body.section ?? upload.section,
          instructor: body.instructor ?? upload.instructor,
        });
        const dept = await requireDepartment(departments, details.code);
        const title = await courseTitle(details.code, body.title);
        if (upload.detected?.virusScan?.status === 'infected') {
          throw new HttpError(409, 'The virus scanner flagged this file. Reject it instead.');
        }

        const moved = await files.move('pending', 'syllabi', upload.file_id);
        if (!moved) throw new HttpError(404, 'The uploaded file is missing');
        const { firstSyllabus } = await catalog.putOffering({
          dept,
          code: details.code,
          title,
          term: details.term,
          section: details.section,
          instructors: details.instructors,
          fileId: upload.file_id,
          contentType: moved.contentType,
          source: 'upload',
        });
        await catalog.markUploaded();
        if (firstSyllabus) {
          // Only a count on the department list, so a failure doesn't undo the approve.
          await departments.addCourseWithSyllabi(dept).catch((err) => console.error('department count failed', err));
        }
        const changes = {
          course_code: details.code,
          term_key: details.term.key,
          section: details.section,
          instructor: details.instructor,
        };
        const corrected = Object.keys(changes).some((key) => changes[key] !== upload[key]);
        const reviewed = await uploads.review(upload.id, {
          status: 'approved',
          reviewer,
          ...(corrected && { changes }),
        });
        // The summary is not made here: waiting for the AI made approving take 10+ seconds.
        // The admin page asks for it next (the regenerate route); if that fails, the weekly job fills it in.
        return json(200, { ...reviewed, file_id: upload.file_id, summary: 'pending' }, NO_STORE);
      },
    },
    {
      method: 'POST',
      path: new RegExp(`^/api/admin/uploads/${UUID}/reject$`),
      async handler({ event, params }) {
        const reviewer = await requireAdmin(event);
        const upload = await pendingUpload(params[0]);
        const { note } = bodyJson(event);
        await files.remove('pending', upload.file_id);
        const reviewed = await uploads.review(upload.id, { status: 'rejected', reviewer, note });
        return json(200, reviewed, NO_STORE);
      },
    },
    {
      // Published syllabi for one course, uncached so edits show up right away.
      method: 'GET',
      path: /^\/api\/admin\/courses\/([^/]+)$/,
      async handler({ event, params }) {
        await requireAdmin(event);
        const code = courseFromPath(params[0]);
        const course = await catalog.getCourse(code);
        if (!course) throw new HttpError(404, `No syllabi found for ${displayCourse(code)}`);
        const linked =
          course.offerings?.length && files?.linkedIds
            ? await files.linkedIds(course.offerings.map((o) => o.fileId))
            : new Set();
        const enriched = linked.size
          ? { ...course, offerings: course.offerings.map((o) => (linked.has(o.fileId) ? { ...o, linked: true } : o)) }
          : course;
        return json(200, enriched, NO_STORE);
      },
    },
    {
      // Fixes a published syllabus: move it to another course, or change its term, section or professors.
      method: 'POST',
      path: /^\/api\/admin\/offerings\/update$/,
      async handler({ event }) {
        const reviewer = await requireAdmin(event);
        const body = bodyJson(event);
        const old = await offering(body.code, body.id);
        const code = parseCourse(body.course ?? old.code, schoolOf(old.code));
        const next = {
          dept: code === old.code ? deptOf(old.code) : await requireDepartment(departments, code),
          code,
          title: await courseTitle(code, code === old.code ? body.title || old.title : body.title),
          term: body.term === undefined || body.term === old.termKey ? termOf(old) : parseTermInput(body.term),
          section: body.section === undefined ? old.section : parseSection(body.section),
          instructors: body.instructors === undefined ? old.instructors : parseInstructors(body.instructors),
        };
        const updated = await catalog.updateOffering(old, next);
        if (code === old.code && next.title !== old.title) await catalog.putCourse(next);
        await catalog.markCurated(old.sourceUrl, { action: 'edited', by: reviewer });
        await refreshSearch(old.fileId, await fileCodes(old.fileId, [old.code, code]));
        return json(200, { code: updated.code, id: updated.SK }, NO_STORE);
      },
    },
    {
      // Every professor name as it's stored, one entry per spelling, so the admin can
      // spot two spellings of one person. The public list groups some of these together.
      method: 'GET',
      path: /^\/api\/admin\/professors$/,
      // One school's names (?school=unc, GMU by default).
      async handler({ event, query }) {
        await requireAdmin(event);
        const school = String(query.school || 'gmu');
        const byName = new Map();
        for (const o of (await catalog.listOfferings()).filter((x) => schoolOf(x.code) === school)) {
          for (const name of o.instructors || []) {
            if (!byName.has(name)) byName.set(name, { name, count: 0, courses: new Set() });
            const entry = byName.get(name);
            entry.count += 1;
            entry.courses.add(o.display || displayCourse(o.code));
          }
        }
        const professors = [...byName.values()]
          .map((p) => ({ ...p, courses: [...p.courses].sort() }))
          .sort((a, b) => a.name.localeCompare(b.name));
        return json(200, { professors }, NO_STORE);
      },
    },
    {
      // Merges one spelling of a professor into another on every syllabus that lists it.
      // Without "apply" it only lists what would change, so the admin can check first.
      method: 'POST',
      path: /^\/api\/admin\/professors\/merge$/,
      async handler({ event }) {
        const reviewer = await requireAdmin(event);
        const { from, into, apply, school = 'gmu' } = bodyJson(event);
        let changes;
        try {
          changes = await renameProfessor({ catalog, search }, from, into, { apply: apply === true, by: reviewer, school });
        } catch (err) {
          if (err instanceof HttpError) throw err;
          throw new HttpError(400, err.message);
        }
        if (changes.length === 0) throw new HttpError(404, `No syllabi list "${String(from).trim()}"`);
        return json(200, { applied: apply === true, changes }, NO_STORE);
      },
    },
    {
      // Saves an admin's corrections to a summary. Kept until someone presses "Regenerate".
      method: 'POST',
      path: new RegExp(`^/api/admin/summaries/${FILE_ID}$`),
      async handler({ event, params }) {
        const reviewer = await requireAdmin(event);
        const fileId = params[0];
        if ((await fileOfferings(fileId)).length === 0) {
          throw new HttpError(404, 'Syllabus not found');
        }
        const summary = cleanSummary(bodyJson(event).summary);
        if (!summary.overview && summary.topics.length === 0) {
          throw new HttpError(400, 'Add an overview or at least one topic');
        }
        const old = (await catalog.getSummaries([fileId])).get(fileId) || {};
        const record = { ...old, summary, editedBy: reviewer, editedAt: new Date().toISOString() };
        await catalog.putSummary(fileId, record);
        return json(200, record, NO_STORE);
      },
    },
    {
      // Asks the AI for a fresh summary, replacing any edits.
      method: 'POST',
      path: new RegExp(`^/api/admin/summaries/${FILE_ID}/regenerate$`),
      async handler({ event, params }) {
        await requireAdmin(event);
        const fileId = params[0];
        // Just approved uploads have no search entry yet; the admin page names their course.
        const hint = String(bodyJson(event).code || '').trim();
        if ((await fileOfferings(fileId, hint ? [hint] : [])).length === 0) {
          throw new HttpError(404, 'Syllabus not found');
        }
        const record = await trySummary(fileId, 15000);
        if (record.unavailable) throw new HttpError(503, `AI summary unavailable: ${record.unavailable}`);
        return json(200, record, NO_STORE);
      },
    },
    {
      // Takes a syllabus off the site. The file is deleted once no course points at it.
      method: 'POST',
      path: /^\/api\/admin\/offerings\/delete$/,
      async handler({ event }) {
        const reviewer = await requireAdmin(event);
        const body = bodyJson(event);
        const old = await offering(body.code, body.id);
        // Compute known codes before deleting so refreshSearch still has them if it deletes the search doc.
        let codes = [...new Set([old.code, ...(await fileCodes(old.fileId))])];
        await catalog.markCurated(old.sourceUrl, { action: 'deleted', by: reviewer });
        await catalog.deleteOffering(old);
        let remaining = await catalog.offeringsForFile(old.fileId, codes);
        if (remaining.length === 0) {
          // Search may be down, or not know yet of a course that started using this file later. Before the
          // file is gone for good, ask the offerings list, which names every course that uses it.
          const listed = (await catalog.listOfferings()).filter((o) => o.fileId === old.fileId).map((o) => o.code);
          codes = [...new Set([...codes, ...listed])];
          remaining = await catalog.offeringsForFile(old.fileId, codes);
        }
        if (remaining.length === 0) {
          await files.remove('syllabi', old.fileId);
          if (old.pdfFileId) await files.remove('syllabi', old.pdfFileId);
          await catalog.deleteSummary(old.fileId);
        }
        await refreshSearch(old.fileId, codes);
        return json(200, { deleted: true, fileDeleted: remaining.length === 0 }, NO_STORE);
      },
    },
    {
      // Coverage report and online syllabus hints (Studocu, Course Hero, etc.) for one school.
      method: 'GET',
      path: /^\/api\/admin\/coverage$/,
      async handler({ event, query }) {
        await requireAdmin(event);
        const school = String(query.school || 'gmu').toLowerCase();
        const [report, hints] = await Promise.all([
          coverageRepo?.getCoverage ? coverageRepo.getCoverage(school) : null,
          coverageRepo?.listHints ? coverageRepo.listHints(school) : [],
        ]);
        return json(200, { school, coverage: report, hints }, NO_STORE);
      },
    },
    {
      // "Refresh now": the latest Scrape syllabi run for this site, if the token is set.
      method: 'GET',
      path: /^\/api\/admin\/refresh$/,
      async handler({ event }) {
        await requireAdmin(event);
        return json(200, await githubCall(() => scrape.latest()), NO_STORE);
      },
    },
    {
      // Starts the Scrape syllabi workflow for this site, unless one is already running.
      method: 'POST',
      path: /^\/api\/admin\/refresh$/,
      async handler({ event }) {
        const reviewer = await requireAdmin(event);
        if (!scrape.enabled) throw new HttpError(503, 'Refresh is not set up on this site (GITHUB_DISPATCH_TOKEN)');
        const { run } = await githubCall(() => scrape.latest());
        if (run?.running) throw new HttpError(409, 'A scrape is already running');
        await githubCall(() => scrape.start());
        console.log(`Scrape started by ${reviewer}`);
        return json(202, { started: true }, NO_STORE);
      },
    },
  ];
};
