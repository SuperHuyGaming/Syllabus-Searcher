async function request(path, { token, ...options } = {}) {
  const res = await fetch(`/api${path}`, {
    ...options,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...options.headers },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const error = new Error(body.error || `Request failed (${res.status})`);
    error.status = res.status;
    throw error;
  }
  return res;
}

const json = (path, options) => request(path, options).then((res) => res.json());
const post = (path, body, token) =>
  json(path, { method: 'POST', token, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });

export const syllabusUrl = (fileId) => `/api/syllabi/${fileId}`;

// GMU is the API's default, so it's left out of addresses (and CloudFront caches one copy).
const withSchool = (params, school) => new URLSearchParams({ ...(school && school !== 'gmu' && { school }), ...params });

export const api = {
  schools: () => json('/schools'),
  departments: (school) => json(`/departments?${withSchool({}, school)}`),
  // `dept` is the full key ("CS", "unc:COMP"), so it names its own school.
  courses: (dept = 'CS') => json(`/courses?${new URLSearchParams({ dept })}`),
  // One school's courses whose code or title matches, e.g. "math 2" or "data struct".
  findCourses: (q, school) => json(`/courses?${withSchool({ q }, school)}`),
  course: (code) => json(`/courses/${encodeURIComponent(code)}`),
  // The parts of a course's syllabi that best fit a question.
  passages: (code, q) => json(`/courses/${encodeURIComponent(code)}/passages?${new URLSearchParams({ q })}`),
  professors: (school) => json(`/professors?${withSchool({}, school)}`),
  // Names, links and course codes only, for search suggestions.
  // One professor's page: just that professor, not the whole list.
  professor: (slug, school) => json(`/professors?${withSchool({ slug }, school)}`),
  popularCourses: (school) => json(`/popular-courses?${withSchool({}, school)}`),
  topics: (school) => json(`/topics?${withSchool({}, school)}`),
  topic: (tag, school) => json(`/topics/${encodeURIComponent(tag)}?${withSchool({}, school)}`),
  requestedCourses: (school) => json(`/requests?${withSchool({}, school)}`),
  professorNames: (school) => json(`/professors?${withSchool({ brief: '1' }, school)}`),
  status: () => json('/status'),
  search: (q, school, course) => json(`/search?${withSchool({ q, ...(course && { course }) }, school)}`),

  detectUpload: ({ file, school, course }) => {
    const params = { ...(file?.name ? { filename: file.name } : {}), ...(course ? { course } : {}) };
    const query = withSchool(params, school);
    const type = /\.html?$/i.test(file.name) ? 'text/html' : 'application/pdf';
    return json(`/uploads/detect?${query}`, { method: 'POST', headers: { 'Content-Type': type }, body: file });
  },

  upload: ({ course, term, section, instructor, file, school }) => {
    const query = withSchool({ course, term, section, instructor }, school);
    const type = /\.html?$/i.test(file.name) ? 'text/html' : 'application/pdf';
    return json(`/uploads?${query}`, { method: 'POST', headers: { 'Content-Type': type }, body: file });
  },

  // A problem with one syllabus, a site-wide bug report, and a request for a missing course (api/src/routes/feedback.js).
  report: (details) => post('/reports', details),
  reportBug: (details) => post('/bug-reports', details),
  requestCount: (code) => json(`/requests/${encodeURIComponent(code)}`),
  requestSyllabus: (code) => post('/requests', { code }),
  adminFeedback: (token) => json('/admin/feedback', { token }),
  resolveReport: (id, token) => post(`/admin/reports/${id}/resolve`, {}, token),

  pendingUploads: (token) => json('/admin/uploads', { token }),
  pendingFile: (id, token) => request(`/admin/uploads/${id}/file`, { token }).then((res) => res.blob()),
  // `details` may correct course, term, section and instructor before publishing.
  approve: (id, details, token) => post(`/admin/uploads/${id}/approve`, details, token),
  reject: (id, note, token) => post(`/admin/uploads/${id}/reject`, { note }, token),
  aiCheck: (id, details, token) => post(`/admin/uploads/${id}/ai-check`, details, token),
  adminCourse: (code, token) => json(`/admin/courses/${encodeURIComponent(code)}`, { token }),
  updateOffering: (changes, token) => post('/admin/offerings/update', changes, token),
  deleteOffering: ({ code, id }, token) => post('/admin/offerings/delete', { code, id }, token),
  saveSummary: (fileId, summary, token) => post(`/admin/summaries/${fileId}`, { summary }, token),
  // `code` (optional) names a course the file is listed under, so the API can look it up directly.
  regenerateSummary: (fileId, token, code) => post(`/admin/summaries/${fileId}/regenerate`, code ? { code } : {}, token),
  adminProfessors: (token, school) => json(`/admin/professors?${withSchool({}, school)}`, { token }),
  adminCoverage: (token, school) => json(`/admin/coverage?${withSchool({}, school)}`, { token }),
  adminAnalytics: (token, days = 30) => json(`/admin/analytics?${new URLSearchParams({ days })}`, { token }),
  // Without `apply` this is a preview: it lists what would change and writes nothing.
  scrapeStatus: (token) => json('/admin/refresh', { token }),
  startScrape: (token) => post('/admin/refresh', {}, token),
  mergeProfessors: ({ from, into, apply, school }, token) =>
    post('/admin/professors/merge', { from, into, apply, school: school || 'gmu' }, token),
};
