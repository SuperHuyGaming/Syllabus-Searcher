import { test } from 'node:test';
import assert from 'node:assert/strict';
import { courseFromPath, courseMeta, isCrawler, pagePath } from '../src/meta.js';

test('reads course codes from course page paths only', () => {
  assert.equal(courseFromPath('/courses/CS310'), 'CS310');
  assert.equal(courseFromPath('/courses/gatech%3ACS1301'), 'gatech:CS1301');
  assert.equal(courseFromPath('/courses/gatech:CS1301/'), 'gatech:CS1301');
  assert.equal(courseFromPath('/courses/%ZZ'), null);
  assert.equal(courseFromPath('/courses/<script>'), null);
  assert.equal(courseFromPath('/professors'), null);
  assert.equal(courseFromPath('/courses/CS310/extra'), null);
});

test('titles name the course and its school', () => {
  const meta = courseMeta({
    code: 'gatech:JAPN1001', display: 'JAPN 1001', title: 'Elementary Japanese I', school: 'gatech',
    description: 'Introduction to Japanese.', offerings: [{}],
  });
  assert.equal(meta.title, 'JAPN 1001 Elementary Japanese I syllabus · Georgia Institute of Technology');
  assert.equal(meta.description, 'Browse 1 past JAPN 1001 syllabus at Georgia Institute of Technology. Introduction to Japanese.');
  assert.equal(meta.canonical, '/courses/gatech:JAPN1001');
});

test('courses without syllabi invite an upload, and long descriptions are cut', () => {
  const meta = courseMeta({ code: 'CS310', display: 'CS 310', title: 'Data Structures', school: 'gmu', offerings: [] });
  assert.equal(meta.description, 'CS 310 Data Structures at George Mason University. View course details or upload a syllabus.');
  const long = courseMeta({ code: 'CS310', display: 'CS 310', description: 'word '.repeat(100), offerings: [] });
  assert.ok(long.description.length <= 160 && long.description.endsWith('…'));
  assert.equal(courseMeta(null), null);
});

test('a page keeps only the query that picks its content', () => {
	const at = (u) => pagePath(new URL(u, 'https://findmysyllabus.bentruong.dev'));
	assert.equal(at('/'), '/');
	assert.equal(at('/copyright/'), '/copyright');
	assert.equal(at('/?school=gatech&dept=CS&utm_source=x'), '/?school=gatech&dept=CS');
	assert.equal(at('/search?q=data'), '/search');
	assert.equal(at('/?school=%22%3E%3Cscript%3E'), '/');
});

test('recognizes search engine and link-preview crawlers, not browsers', () => {
  assert.equal(isCrawler('Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'), true);
  assert.equal(isCrawler('Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36 (compatible; Googlebot/2.1)'), true);
  assert.equal(isCrawler('Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)'), true);
  assert.equal(isCrawler('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'), false);
  assert.equal(isCrawler(''), false);
  assert.equal(isCrawler(null), false);
});
