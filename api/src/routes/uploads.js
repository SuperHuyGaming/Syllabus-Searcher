const crypto = require('node:crypto');
const config = require('../config');
const { json, HttpError, bodyBuffer, clientIp } = require('../lib/http');
const { analyzeSyllabus } = require('../lib/azure');
const { parseUploadDetails, requireDepartment } = require('../lib/details');
const { sanitizePdf, PdfRejected } = require('../lib/pdfcheck');
const { checkUpload: aiCheck } = require('../lib/ai');
const { fileText } = require('../lib/text');
const { aiReview } = require('../lib/review');
const { scanUpload } = require('../lib/virusscan');
const { detectSyllabusFields } = require('../lib/detect');
const { DEFAULT_SCHOOL } = require('../lib/terms');

// What kind of file the body is, by its first bytes: a PDF, or an HTML page
// (some professors post their syllabus as a web page). Anything else is refused.
function fileKind(buffer) {
  if (buffer.subarray(0, 5).toString('latin1') === '%PDF-') return { type: 'application/pdf', ext: 'pdf' };
  let start = buffer.subarray(0, 1024).toString('utf8').trimStart().toLowerCase();
  while (start.startsWith('<!--')) {
    const end = start.indexOf('-->', 4);
    if (end < 0) return null;
    start = start.slice(end + 3).trimStart();
  }
  return /^<(!doctype html|html)[\s>]/.test(start) ? { type: 'text/html; charset=utf-8', ext: 'html' } : null;
}

async function prepareUploadFile({ event, catalog, virusScan, ratePrefix = '', rateLimit = config.uploadsPerHour }) {
  const file = bodyBuffer(event);
  if (file.length === 0) throw new HttpError(400, 'Attach a PDF or HTML file');
  if (file.length > config.maxFileBytes) throw new HttpError(413, 'File must be under 4 MB');
  const kind = fileKind(file);
  if (!kind) throw new HttpError(415, 'Only PDF or HTML files are accepted');

  const ipHash = crypto.createHash('sha256').update(config.ipHashSalt + clientIp(event, config.proxySecret)).digest('hex');
  if (!(await catalog.hitRateLimit(`${ratePrefix}${ipHash}`, rateLimit))) {
    throw new HttpError(429, ratePrefix ? 'Too many files checked. Try again in an hour.' : 'Too many uploads. Try again in an hour.');
  }

  // The student's original bytes are scanned, before anything is rebuilt or stored.
  const scan = await virusScan(file);
  if (scan.status === 'infected') {
    console.error('Upload refused by the virus scan', scan.signature);
    throw new HttpError(422, 'The virus scanner flagged this file, so it was not uploaded.');
  }

  // A PDF is rebuilt from its pages with scripts and attachments removed.
  let stored = file;
  let fileCheck = { status: 'html' };
  if (kind.ext === 'pdf') {
    try {
      ({ buffer: stored, check: fileCheck } = await sanitizePdf(file));
    } catch (err) {
      if (err instanceof PdfRejected) throw new HttpError(422, err.message);
      throw err;
    }
  }

  return { kind, ipHash, scan, stored, fileCheck };
}

module.exports = ({ catalog, departments, files, uploads, analyze = analyzeSyllabus, checkUpload = aiCheck, readText = fileText, virusScan = scanUpload }) => [
  {
    // Reads a dropped/picked syllabus without storing it and suggests course, term,
    // section and instructor for the upload form.
    method: 'POST',
    path: /^\/api\/uploads\/detect$/,
    async handler({ event, query }) {
      const { kind, stored } = await prepareUploadFile({
        event,
        catalog,
        virusScan,
        ratePrefix: 'detect:',
        rateLimit: config.detectsPerHour,
      });
      let text = '';
      try {
        text = await readText(stored, kind.type);
      } catch (err) {
        console.error('Detect text extraction failed', err);
      }

      const school = String(query.school || DEFAULT_SCHOOL).toLowerCase();
      const detected = await detectSyllabusFields({
        text,
        filename: String(query.filename || ''),
        school,
        preferredCourse: String(query.course || ''),
        departments,
        catalog,
      });
      return json(200, detected);
    },
  },
  {
    // The PDF is the raw request body; course details ride in the query string.
    method: 'POST',
    path: /^\/api\/uploads$/,
    async handler({ event, query }) {
      const details = parseUploadDetails(query);
      await requireDepartment(departments, details.code);

      const { kind, ipHash, scan, stored, fileCheck } = await prepareUploadFile({ event, catalog, virusScan });

      const fileId = await files.save('pending', stored, {
        filename: `${details.code}_${details.term.key}_${details.section}.${kind.ext}`,
        contentType: kind.type,
        metadata: { course: details.code, termKey: details.term.key, section: details.section },
      });

      // Azure reads PDFs only; the AI check reads both. They run side by side, and
      // neither can fail the upload: the admin reviews by hand without them.
      const [found, ai] = await Promise.all([
        kind.ext === 'pdf' ? analyze(stored) : null,
        aiReview({ catalog, departments, buffer: stored, contentType: kind.type, details, readText, checkUpload }).catch((err) => {
          console.error('AI check failed', err);
          return { unavailable: 'The AI check failed.', checkedAt: new Date().toISOString() };
        }),
      ]);
      const row = await uploads.create({
        course_code: details.code,
        term_key: details.term.key,
        section: details.section,
        instructor: details.instructor,
        file_id: fileId,
        file_size: stored.length,
        uploader_ip_hash: ipHash,
        detected: { ...found, fileCheck, virusScan: scan, ai },
      });

      return json(201, { id: row.id, status: row.status });
    },
  },
];
