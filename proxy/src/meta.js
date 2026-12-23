// Page title, description, and JSON-LD built before the page reaches the browser, so
// link previews (Discord, iMessage, GroupMe) and search engines see per-page metadata
// instead of the site's generic title. Mirrors client/src/lib/seo.js.

const SITE_NAME = 'findmysyllabus';
const DEFAULT_SCHOOL = 'gmu';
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

export function serializeJsonLd(data) {
	return JSON.stringify(data).replace(/</g, '\\u003c');
}

function schoolOf(code) {
	const match = String(code || '').match(/^([a-z]+):/);
	return match ? match[1] : DEFAULT_SCHOOL;
}

function withoutSchool(code) {
	return String(code || '').replace(/^[a-z]+:/, '');
}

function displayCourse(code) {
	const bare = withoutSchool(code);
	const match = bare.match(/^([A-Z]+)(\d.*)$/);
	return match ? `${match[1]} ${match[2]}` : bare;
}

function deptOf(code) {
	return (String(code || '').match(/^(?:[a-z]+:)?[A-Z]*/) || [''])[0];
}

function deptPath(dept) {
	const school = schoolOf(dept);
	const query = new URLSearchParams({ ...(school !== DEFAULT_SCHOOL && { school }), dept: withoutSchool(dept) });
	return `/?${query}`;
}

function professorPath(slug, school = DEFAULT_SCHOOL) {
	const base = `/professors/${encodeURIComponent(slug)}`;
	return school && school !== DEFAULT_SCHOOL ? `${base}?school=${encodeURIComponent(school)}` : base;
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
	// Same rule as the API's normalizeCourse (api/src/lib/terms.js).
	return /^\s*(?:[A-Za-z]{2,12}\s*:\s*)?[A-Za-z]{2,5}\s*-?\s*\d{3,4}[A-Za-z]?\s*$/.test(code) ? code : null;
}

// "/professors/zhu-ziwei" (+ ?school=unc) -> { slug, school }, else null.
export function professorFromPath(pathname, searchParams) {
	const match = /^\/professors\/([^/]+)\/?$/.exec(pathname);
	if (!match) return null;
	let slug;
	try {
		slug = decodeURIComponent(match[1]);
	} catch {
		return null;
	}
	if (!/^[a-z0-9-]{1,300}$/i.test(slug)) return null;
	return { slug: slug.toLowerCase(), school: schoolParam(searchParams) };
}

function schoolParam(searchParams) {
	const school = searchParams?.get('school')?.toLowerCase() || DEFAULT_SCHOOL;
	return /^[a-z]{2,12}$/.test(school) ? school : DEFAULT_SCHOOL;
}

// "/topics/Node.js" (+ ?school=unc) -> { tag, school }, else null.
export function topicFromPath(pathname, searchParams) {
	const match = /^\/topics\/([^/]+)\/?$/.exec(pathname);
	if (!match) return null;
	try {
		return { tag: decodeURIComponent(match[1]), school: schoolParam(searchParams) };
	} catch {
		return null;
	}
}

// Query parameters that pick different content (a school's or department's page); everything else
// (search text, filters, tracking tags) is dropped from the page's own address.
const PAGE_PARAMS = ['school', 'dept'];

// The path and query a page's og:url and canonical link should use, e.g. "/?school=gatech&dept=CS".
// The default school (gmu) is omitted so "/?school=gmu" canonicalizes to "/"; other schools are lowercased.
// Paths the app has a page for (client/src/App.jsx routes). Anything else is the app's "not found"
// page, which must answer 404 so Google doesn't index it as a copy of the home page.
const KNOWN_PATHS = /^\/(?:|courses\/[^/]+|professors|professors\/[^/]+|topics|topics\/[^/]+|search|upload|privacy|copyright|admin(?:\/.*)?)\/?$/;

export function isKnownPath(pathname) {
	return KNOWN_PATHS.test(pathname);
}

// One course's, professor's or topic's page, which only exists when the API knows it.
export function isEntityPath(pathname) {
	return /^\/(?:courses|professors|topics)\/[^/]+\/?$/.test(pathname);
}

export function pagePath(url) {
	const path = url.pathname.replace(/\/+$/, '') || '/';
	const keep = new URLSearchParams();
	for (const name of PAGE_PARAMS) {
		const value = url.searchParams.get(name);
		if (!value || !/^[A-Za-z0-9:_-]{1,40}$/.test(value)) continue;
		if (name === 'school') {
			const normalized = value.toLowerCase();
			if (normalized !== DEFAULT_SCHOOL) keep.set(name, normalized);
		} else {
			keep.set(name, value);
		}
	}
	const query = keep.toString();
	return query ? `${path}?${query}` : path;
}

// Search engine and link-preview crawlers. They get the same page as everyone else; the proxy only
// waits longer for its course/professor title, since a crawler that gets the generic title files
// the page under it. Visitors never wait more than the short timeout.
const CRAWLER = /googlebot|google-inspectiontool|bingbot|duckduckbot|applebot|yandex|baiduspider|slurp|facebookexternalhit|twitterbot|linkedinbot|slackbot|discordbot/i;

export function isCrawler(userAgent) {
	return CRAWLER.test(userAgent || '');
}

function summarizeOfferings(offerings) {
	const termMap = new Map();
	const profs = [];
	const seenProfs = new Set();
	for (const o of offerings) {
		if (o?.termLabel && !termMap.has(o.termKey || o.termLabel)) {
			termMap.set(o.termKey || o.termLabel, o.termLabel);
		}
		for (const name of o?.instructors || []) {
			const clean = String(name || '').trim();
			if (clean && !seenProfs.has(clean)) {
				seenProfs.add(clean);
				profs.push(clean);
			}
		}
	}
	const terms = [...termMap.entries()]
		.sort((a, b) => String(b[0]).localeCompare(String(a[0])))
		.slice(0, 2)
		.map(([, label]) => label);
	return { terms, profs: profs.slice(0, 2) };
}

export function courseMeta(course) {
	if (!course || !course.code) return null;
	const schoolName = SCHOOL_NAMES[course.school] || SCHOOL_NAMES[schoolOf(course.code)] || SCHOOL_NAMES.gmu;
	const display = course.display || displayCourse(course.code);
	const title = course.title
		? `${display} ${course.title} syllabus – ${schoolName} | ${SITE_NAME}`
		: `${display} syllabus – ${schoolName} | ${SITE_NAME}`;
	const offerings = Array.isArray(course.offerings) ? course.offerings : [];
	const count = offerings.length;
	let description;
	if (count > 0) {
		const { terms, profs } = summarizeOfferings(offerings);
		const termsPart = terms.length ? ` from ${terms.join(', ')}` : '';
		const profsPart = profs.length ? ` (${profs.length === 1 ? 'professor' : 'professors'} ${profs.join(', ')})` : '';
		const lead = `${count} ${display} ${count === 1 ? 'syllabus' : 'syllabi'}${termsPart}${profsPart}.`;
		description = course.description ? `${lead} ${course.description}` : `${lead} Filter by term and professor at ${schoolName}.`;
	} else {
		const named = `${display}${course.title ? ` ${course.title}` : ''} at ${schoolName}${course.credits ? ` (${course.credits} credits)` : ''}.`;
		description = course.description ? `${named} ${course.description}` : `${named} View course details, prerequisites, or upload a syllabus.`;
	}
	return {
		title,
		description: truncate(description),
		canonical: `/courses/${course.code}`,
		type: 'website',
		robots: count === 0 ? 'noindex,follow' : undefined,
	};
}

export function courseJsonLd(course, site) {
	if (!course || !course.code) return null;
	const schoolKey = course.school || schoolOf(course.code);
	const schoolName = SCHOOL_NAMES[schoolKey] || SCHOOL_NAMES.gmu;
	const display = course.display || displayCourse(course.code);
	const dept = course.dept || deptOf(course.code);
	const deptBare = withoutSchool(dept);
	const base = String(site || '').replace(/\/$/, '');
	const homeHref = schoolKey === DEFAULT_SCHOOL ? '/' : `/?school=${schoolKey}`;
	const deptHref = deptPath(dept);
	const courseHref = `/courses/${course.code}`;

	const courseNode = {
		'@type': 'Course',
		name: course.title ? `${display} ${course.title}` : display,
		courseCode: display,
		url: `${base}${courseHref}`,
		description: truncate(
			course.description || `${display}${course.title ? ` ${course.title}` : ''} syllabi and course details at ${schoolName}.`,
			300,
		),
		provider: {
			'@type': 'CollegeOrUniversity',
			name: schoolName,
		},
	};
	if (course.credits && /^\d+(\.\d+)?$/.test(String(course.credits).trim())) {
		courseNode.numberOfCredits = Number(String(course.credits).trim());
	}
	if (course.prereqs) {
		courseNode.coursePrerequisites = course.prereqs;
	}

	const breadcrumbNode = {
		'@type': 'BreadcrumbList',
		itemListElement: [
			{ '@type': 'ListItem', position: 1, name: schoolName, item: `${base}${homeHref}` },
			{ '@type': 'ListItem', position: 2, name: `${deptBare} courses`, item: `${base}${deptHref}` },
			{ '@type': 'ListItem', position: 3, name: display, item: `${base}${courseHref}` },
		],
	};

	return { '@context': 'https://schema.org', '@graph': [courseNode, breadcrumbNode] };
}

export function professorMeta(professor, school = DEFAULT_SCHOOL) {
	if (!professor || !professor.name) return null;
	const schoolKey = SCHOOL_NAMES[school] ? school : DEFAULT_SCHOOL;
	const schoolName = SCHOOL_NAMES[schoolKey];
	const name = professor.name;
	const title = `${name} syllabi – ${schoolName} | ${SITE_NAME}`;
	const syllabi = Array.isArray(professor.offerings) ? professor.offerings.length : 0;
	const courseCodes = Array.isArray(professor.courses) ? professor.courses : [];
	const courses = courseCodes.length;
	const courseList = courses > 0
		? ` (${courseCodes.slice(0, 4).map(displayCourse).join(', ')}${courses > 4 ? ', …' : ''})`
		: '';
	const description = syllabi > 0
		? `View ${syllabi} past ${syllabi === 1 ? 'syllabus' : 'syllabi'} taught by ${name}${
				courses > 0 ? ` across ${courses} ${courses === 1 ? 'course' : 'courses'}${courseList}` : ''
			} at ${schoolName}.`
		: `View past course syllabi taught by ${name} at ${schoolName}.`;
	return {
		title,
		description: truncate(description),
		canonical: professor.slug ? professorPath(professor.slug, schoolKey) : undefined,
		type: 'profile',
	};
}

export function professorJsonLd(professor, school = DEFAULT_SCHOOL, site = '') {
	if (!professor?.name) return null;
	const schoolKey = SCHOOL_NAMES[school] ? school : DEFAULT_SCHOOL;
	const schoolName = SCHOOL_NAMES[schoolKey];
	const base = String(site || '').replace(/\/$/, '');
	const homeHref = schoolKey === DEFAULT_SCHOOL ? '/' : `/?school=${schoolKey}`;
	const profsHref = schoolKey === DEFAULT_SCHOOL ? '/professors' : `/professors?school=${schoolKey}`;
	const profHref = professor.slug ? professorPath(professor.slug, schoolKey) : profsHref;

	return {
		'@context': 'https://schema.org',
		'@graph': [
			{
				'@type': 'BreadcrumbList',
				itemListElement: [
					{ '@type': 'ListItem', position: 1, name: schoolName, item: `${base}${homeHref}` },
					{ '@type': 'ListItem', position: 2, name: 'Professors', item: `${base}${profsHref}` },
					{ '@type': 'ListItem', position: 3, name: professor.name, item: `${base}${profHref}` },
				],
			},
		],
	};
}

// Same title and description as client/src/pages/Topic.jsx. Null while the topic list is being built.
export function topicMeta(topic, school = DEFAULT_SCHOOL) {
	if (!topic?.tag || topic.building) return null;
	const schoolKey = SCHOOL_NAMES[school] ? school : DEFAULT_SCHOOL;
	const schoolName = SCHOOL_NAMES[schoolKey];
	const path = `/topics/${encodeURIComponent(topic.tag)}`;
	return {
		title: `${topic.tag} – ${schoolName} | ${SITE_NAME}`,
		description: truncate(`Courses covering ${topic.tag} at ${schoolName}.`),
		canonical: schoolKey === DEFAULT_SCHOOL ? path : `${path}?school=${schoolKey}`,
		type: 'website',
	};
}

export function staticPageMeta(url) {
	const path = url.pathname.replace(/\/+$/, '') || '/';
	const rawSchool = url.searchParams.get('school')?.toLowerCase();
	const schoolKey = rawSchool && SCHOOL_NAMES[rawSchool] ? rawSchool : DEFAULT_SCHOOL;
	const schoolName = SCHOOL_NAMES[schoolKey];
	const canonical = pagePath(url);

	if (path === '/') {
		const rawDept = url.searchParams.get('dept');
		const dept = rawDept && /^[A-Za-z]{2,5}$/.test(rawDept) ? rawDept.toUpperCase() : null;
		if (dept) {
			return {
				title: `${dept} syllabi – ${schoolName} | ${SITE_NAME}`,
				description: truncate(`Browse ${dept} courses and past syllabi at ${schoolName} by term and professor.`),
				canonical,
				type: 'website',
			};
		}
		if (rawSchool && SCHOOL_NAMES[rawSchool]) {
			return {
				title: schoolKey === DEFAULT_SCHOOL ? `${SITE_NAME} · Past GMU Course Syllabi` : `${schoolName} Syllabi | ${SITE_NAME}`,
				description: truncate(`Find past ${schoolName} course syllabi by course, department, term, and professor.`),
				canonical,
				type: 'website',
			};
		}
		return null;
	}

	if (path === '/professors') {
		return {
			title: `Professors – ${schoolName} | ${SITE_NAME}`,
			description: truncate(`Browse ${schoolName} professors with a syllabus on file and the courses they have taught.`),
			canonical,
			type: 'website',
		};
	}

	if (path === '/search') {
		return {
			title: `Search inside syllabi – ${schoolName} | ${SITE_NAME}`,
			description: truncate(`Search inside past ${schoolName} course syllabi by topic, textbook, grading policy, or keyword.`),
			canonical,
			type: 'website',
		};
	}

	if (path === '/upload') {
		return {
			title: `Upload a syllabus – ${schoolName} | ${SITE_NAME}`,
			description: truncate(`Share a past ${schoolName} syllabus to help students see course topics, grading, and expectations before registering.`),
			canonical,
			type: 'website',
		};
	}

	if (path === '/topics') {
		return {
			title: `Topics and tools – ${schoolName} | ${SITE_NAME}`,
			description: truncate('Browse courses by the topics, programming languages and tools covered in their syllabi.'),
			canonical,
			type: 'website',
		};
	}

	if (path === '/privacy') {
		return {
			title: `Privacy · ${SITE_NAME}`,
			description: truncate('What findmysyllabus counts about how the site is used, and how to turn it off in your browser.'),
			canonical,
			type: 'website',
		};
	}

	if (path === '/copyright') {
		return {
			title: `Copyright & removal · ${SITE_NAME}`,
			description: truncate('Copyright policy and syllabus removal requests for findmysyllabus.'),
			canonical,
			type: 'website',
		};
	}

	return null;
}
