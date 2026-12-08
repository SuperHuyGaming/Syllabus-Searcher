// Page title and description for a course page, built before the page reaches the browser, so
// link previews (Discord, iMessage, GroupMe) and search engines see the course instead of the
// site's generic title. Same wording as the site's own courseMeta (client/src/lib/seo.js).

const MAX_DESCRIPTION = 160;
const SCHOOL_NAMES = {
	gmu: 'George Mason University',
	gatech: 'Georgia Institute of Technology',
	odu: 'Old Dominion University',
	unc: 'University of North Carolina at Chapel Hill',
};

function truncate(text, max = MAX_DESCRIPTION) {
	const clean = String(text || '').replace(/\s+/g, ' ').trim();
	if (clean.length <= max) return clean;
	const cut = clean.slice(0, max - 1);
	const space = cut.lastIndexOf(' ');
	return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s.,;:]+$/, '')}…`;
}

// "/courses/CS310" or "/courses/gatech%3ACS1301" -> the code as the API takes it, else null.
export function courseFromPath(pathname) {
	const match = /^\/courses\/([^/]+)\/?$/.exec(pathname);
	if (!match) return null;
	let code;
	try {
		code = decodeURIComponent(match[1]);
	} catch {
		return null;
	}
	return /^(?:[a-z]{2,12}:)?[A-Za-z]{2,5}\s*-?\s*\d{3,4}[A-Za-z]?$/.test(code) ? code : null;
}

// Query parameters that pick different content (a school's or department's page); everything else
// (search text, filters, tracking tags) is dropped from the page's own address.
const PAGE_PARAMS = ['school', 'dept'];

// The path and query a page's og:url and canonical link should use, e.g. "/?school=gatech&dept=CS".
export function pagePath(url) {
	const path = url.pathname.replace(/\/+$/, '') || '/';
	const keep = new URLSearchParams();
	for (const name of PAGE_PARAMS) {
		const value = url.searchParams.get(name);
		if (value && /^[A-Za-z0-9:_-]{1,40}$/.test(value)) keep.set(name, value);
	}
	const query = keep.toString();
	return query ? `${path}?${query}` : path;
}

// Search engine and link-preview crawlers. They get the same page as everyone else; the proxy only
// waits longer for its course title, since a crawler that gets the generic title files the page
// under it. Visitors never wait more than the short timeout.
const CRAWLER = /googlebot|google-inspectiontool|bingbot|duckduckbot|applebot|yandex|baiduspider|slurp|facebookexternalhit|twitterbot|linkedinbot|slackbot|discordbot/i;

export function isCrawler(userAgent) {
	return CRAWLER.test(userAgent || '');
}

export function courseMeta(course) {
	if (!course || !course.code) return null;
	const schoolName = SCHOOL_NAMES[course.school] || SCHOOL_NAMES.gmu;
	const display = course.display || course.code;
	const title = course.title ? `${display} ${course.title} syllabus · ${schoolName}` : `${display} syllabus · ${schoolName}`;
	const count = Array.isArray(course.offerings) ? course.offerings.length : 0;
	let description;
	if (count > 0) {
		const lead = `Browse ${count} past ${display} ${count === 1 ? 'syllabus' : 'syllabi'} at ${schoolName}.`;
		description = course.description ? `${lead} ${course.description}` : `${lead} Filter by term and professor.`;
	} else {
		const named = `${display}${course.title ? ` ${course.title}` : ''} at ${schoolName}.`;
		description = course.description ? `${named} ${course.description}` : `${named} View course details or upload a syllabus.`;
	}
	return { title, description: truncate(description), canonical: `/courses/${course.code}` };
}
