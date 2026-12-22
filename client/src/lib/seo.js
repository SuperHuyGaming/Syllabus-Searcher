import { useEffect } from 'react';
import { DEFAULT_SCHOOL, deptOf, deptPath, displayCourse, schoolOf, withoutSchool } from './courses';
import { pluralize } from './plural';
import { professorPath } from './professors';

export const SITE_NAME = 'findmysyllabus';
export const SITE_URL = 'https://findmysyllabus.bentruong.dev';
// The share image for every page (1200 x 630), always an absolute URL so link previews can fetch it.
export const SHARE_IMAGE = `${SITE_URL}/og-image.png`;
export const DEFAULT_TITLE = SITE_NAME;
export const DEFAULT_DESCRIPTION =
  'Find past GMU and university course syllabi by course, term, and professor, or search inside syllabi.';

const JSONLD_ATTR = 'data-seo-jsonld';

function truncate(text, max = 160) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[.,;:!?-]+$/, '')}…`;
}

// Escape "<" so a course description containing "</script>" can never break out of the script tag.
export function serializeJsonLd(data) {
  return JSON.stringify(data).replace(/</g, '\\u003c');
}

function resolveUrl(canonical, origin) {
  if (!canonical) {
    if (typeof window !== 'undefined' && window.location?.href) return window.location.href;
    return '';
  }
  if (/^https?:\/\//i.test(canonical)) return canonical;
  const base = (origin || (typeof window !== 'undefined' ? window.location?.origin : '') || '').replace(/\/$/, '');
  const path = canonical.startsWith('/') ? canonical : `/${canonical}`;
  return base ? `${base}${path}` : path;
}

function setMeta(attr, key, content) {
  if (typeof document === 'undefined') return;
  let el = document.head.querySelector(`meta[${attr}="${key}"]`);
  if (!content) {
    if (el) el.remove();
    return;
  }
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function setCanonical(href) {
  if (typeof document === 'undefined') return;
  let el = document.head.querySelector('link[rel="canonical"]');
  if (!href) {
    if (el) el.remove();
    return;
  }
  if (!el) {
    el = document.createElement('link');
    el.setAttribute('rel', 'canonical');
    document.head.appendChild(el);
  }
  el.setAttribute('href', href);
}

function setJsonLd(serialized) {
  if (typeof document === 'undefined') return;
  let el = document.head.querySelector(`script[${JSONLD_ATTR}="true"]`);
  if (!serialized) {
    if (el) el.remove();
    return;
  }
  if (!el) {
    el = document.createElement('script');
    el.setAttribute('type', 'application/ld+json');
    el.setAttribute(JSONLD_ATTR, 'true');
    document.head.appendChild(el);
  }
  el.textContent = serialized;
}

// The robots value for a page whose data failed to load: only an address the API says doesn't exist
// is kept out of search engines. A server or network error says nothing about the page.
export const robotsForError = (error) => (error?.status === 404 || error?.status === 400 ? 'noindex' : undefined);

/**
 * Updates document <title>, meta description, Open Graph, Twitter Card,
 * canonical <link>, and optional JSON-LD <script> tags.
 */
export function usePageMeta({ title, description, canonical, type = 'website', robots, jsonLd } = {}) {
  const jsonLdText = jsonLd ? serializeJsonLd(jsonLd) : '';

  useEffect(() => {
    const resolvedTitle = title || DEFAULT_TITLE;
    const resolvedDesc = description ? truncate(description) : DEFAULT_DESCRIPTION;
    const resolvedUrl = resolveUrl(canonical);

    document.title = resolvedTitle;
    setMeta('name', 'description', resolvedDesc);
    setMeta('name', 'robots', robots);
    setMeta('property', 'og:site_name', SITE_NAME);
    setMeta('property', 'og:type', type);
    setMeta('property', 'og:title', resolvedTitle);
    setMeta('property', 'og:description', resolvedDesc);
    setMeta('property', 'og:url', resolvedUrl);
    setMeta('property', 'og:image', SHARE_IMAGE);
    setMeta('name', 'twitter:card', 'summary_large_image');
    setMeta('name', 'twitter:title', resolvedTitle);
    setMeta('name', 'twitter:description', resolvedDesc);
    setMeta('name', 'twitter:image', SHARE_IMAGE);
    setCanonical(resolvedUrl);
    setJsonLd(jsonLdText);

    return () => {
      if (jsonLdText) setJsonLd('');
    };
  }, [title, description, canonical, type, robots, jsonLdText]);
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

/**
 * Builds page metadata for a course page, e.g.
 * "CS 310 Data Structures syllabus – George Mason University | findmysyllabus".
 */
export function courseMeta(course, school) {
  if (!course) return { title: DEFAULT_TITLE, description: DEFAULT_DESCRIPTION };
  const schoolName = school?.name || 'George Mason University';
  const display = course.display || displayCourse(course.code || '');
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
    const lead = `${count} ${display} ${pluralize(count, 'syllabus', 'syllabi')}${termsPart}${profsPart}.`;
    description = course.description ? `${lead} ${course.description}` : `${lead} Filter by term and professor at ${schoolName}.`;
  } else {
    const named = `${display}${course.title ? ` ${course.title}` : ''} at ${schoolName}${course.credits ? ` (${course.credits} credits)` : ''}.`;
    description = course.description ? `${named} ${course.description}` : `${named} View course details, prerequisites, or upload a syllabus.`;
  }

  return {
    title,
    description: truncate(description),
    canonical: course.code ? `/courses/${course.code}` : undefined,
    type: 'website',
    robots: count === 0 ? 'noindex,follow' : undefined,
  };
}

/**
 * Builds page metadata for a professor page.
 * Accepts either a professor object ({ name, slug, courses, offerings }) or a name string.
 */
export function professorMeta(professor, school) {
  if (!professor) return { title: DEFAULT_TITLE, description: DEFAULT_DESCRIPTION };
  const schoolName = school?.name || 'George Mason University';
  const schoolKey = school?.key || DEFAULT_SCHOOL;
  const isObj = typeof professor === 'object';
  const name = isObj ? professor.name : String(professor);
  const title = `${name} syllabi – ${schoolName} | ${SITE_NAME}`;

  let description;
  if (isObj && Array.isArray(professor.offerings)) {
    const syllabi = professor.offerings.length;
    const courseCodes = Array.isArray(professor.courses) ? professor.courses : [];
    const courses = courseCodes.length;
    const courseList = courses > 0
      ? ` (${courseCodes.slice(0, 4).map(displayCourse).join(', ')}${courses > 4 ? ', …' : ''})`
      : '';
    description = `View ${syllabi} past ${pluralize(syllabi, 'syllabus', 'syllabi')} taught by ${name}${
      courses > 0 ? ` across ${courses} ${pluralize(courses, 'course')}${courseList}` : ''
    } at ${schoolName}.`;
  } else {
    description = `View past course syllabi taught by ${name} at ${schoolName}.`;
  }

  return {
    title,
    description: truncate(description),
    canonical: isObj && professor.slug ? professorPath(professor.slug, schoolKey) : undefined,
    type: 'profile',
  };
}

/**
 * Builds Schema.org BreadcrumbList JSON-LD for a professor page.
 */
export function professorJsonLd(professor, school, origin) {
  if (!professor?.name) return null;
  const schoolKey = school?.key || DEFAULT_SCHOOL;
  const schoolName = school?.name || 'George Mason University';
  const base = (origin || (typeof window !== 'undefined' ? window.location?.origin : '') || '').replace(/\/$/, '');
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

/**
 * Builds Schema.org Course + BreadcrumbList JSON-LD for a course page.
 * Intentionally omits any AggregateRating, Review, or Rating markup.
 */
export function courseJsonLd(course, school, origin) {
  if (!course || !course.code) return null;
  const schoolKey = school?.key || schoolOf(course.code);
  const schoolName = school?.name || 'George Mason University';
  const display = course.display || displayCourse(course.code);
  const dept = course.dept || deptOf(course.code);
  const deptBare = withoutSchool(dept);
  const base = (origin || (typeof window !== 'undefined' ? window.location?.origin : '') || '').replace(/\/$/, '');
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
      300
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
      {
        '@type': 'ListItem',
        position: 1,
        name: schoolName,
        item: `${base}${homeHref}`,
      },
      {
        '@type': 'ListItem',
        position: 2,
        name: `${deptBare} courses`,
        item: `${base}${deptHref}`,
      },
      {
        '@type': 'ListItem',
        position: 3,
        name: display,
        item: `${base}${courseHref}`,
      },
    ],
  };

  return {
    '@context': 'https://schema.org',
    '@graph': [courseNode, breadcrumbNode],
  };
}
