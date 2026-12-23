import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  courseFromPath,
  courseJsonLd,
  courseMeta,
  isCrawler,
  isKnownPath,
  pagePath,
  professorFromPath,
  professorJsonLd,
  professorMeta,
  serializeJsonLd,
  staticPageMeta,
} from '../src/meta.js';

test('reads course codes from course page paths only', () => {
  assert.equal(courseFromPath('/courses/CS310'), 'CS310');
  assert.equal(courseFromPath('/courses/gatech%3ACS1301'), 'gatech:CS1301');
  assert.equal(courseFromPath('/courses/gatech:CS1301/'), 'gatech:CS1301');
  assert.equal(courseFromPath('/courses/%ZZ'), null);
  assert.equal(courseFromPath('/courses/<script>'), null);
  assert.equal(courseFromPath('/professors'), null);
  assert.equal(courseFromPath('/courses/CS310/extra'), null);
});

test('reads professor slug and school from professor page paths', () => {
  assert.deepEqual(professorFromPath('/professors/zhu-ziwei', new URLSearchParams()), { slug: 'zhu-ziwei', school: 'gmu' });
  assert.deepEqual(
    professorFromPath('/professors/jordan-kris/', new URLSearchParams('school=unc')),
    { slug: 'jordan-kris', school: 'unc' },
  );
  assert.equal(professorFromPath('/professors/Zhu-Ziwei', new URLSearchParams()).slug, 'zhu-ziwei');
  assert.equal(professorFromPath('/professors', new URLSearchParams()), null);
  assert.equal(professorFromPath('/professors/<script>', new URLSearchParams()), null);
});

test('titles name the course and its school and descriptions include terms and professors', () => {
  const meta = courseMeta({
    code: 'gatech:JAPN1001',
    display: 'JAPN 1001',
    title: 'Elementary Japanese I',
    school: 'gatech',
    description: 'Introduction to Japanese.',
    offerings: [{ termKey: '2026-3', termLabel: 'Fall 2026', instructors: ['Sato, Yuki'] }],
  });
  assert.equal(meta.title, 'JAPN 1001 Elementary Japanese I syllabus – Georgia Institute of Technology | findmysyllabus');
  assert.equal(
    meta.description,
    '1 JAPN 1001 syllabus from Fall 2026 (professor Sato, Yuki). Introduction to Japanese.',
  );
  assert.equal(meta.canonical, '/courses/gatech:JAPN1001');
  assert.equal(meta.robots, undefined);
});

test('courses without syllabi invite an upload, get noindex,follow, and long descriptions are cut', () => {
  const meta = courseMeta({ code: 'CS310', display: 'CS 310', title: 'Data Structures', school: 'gmu', offerings: [] });
  assert.equal(meta.description, 'CS 310 Data Structures at George Mason University. View course details, prerequisites, or upload a syllabus.');
  assert.equal(meta.robots, 'noindex,follow');
  const long = courseMeta({ code: 'CS310', display: 'CS 310', description: 'word '.repeat(100), offerings: [] });
  assert.ok(long.description.length <= 160 && long.description.endsWith('…'));
  assert.equal(courseMeta(null), null);
});

test('builds Course + BreadcrumbList JSON-LD and escapes script tags', () => {
  const ld = courseJsonLd(
    {
      code: 'CS310',
      dept: 'CS',
      display: 'CS 310',
      title: 'Data Structures',
      description: 'Trees </script> graphs.',
      credits: '3',
    },
    'https://findmysyllabus.bentruong.dev',
  );
  assert.equal(ld['@graph'][0]['@type'], 'Course');
  assert.equal(ld['@graph'][0].provider.name, 'George Mason University');
  assert.equal(ld['@graph'][1]['@type'], 'BreadcrumbList');
  const json = serializeJsonLd(ld);
  assert.ok(!json.includes('</script>'));
  assert.ok(json.includes('\\u003c/script>'));
});

test('builds professor metadata and BreadcrumbList JSON-LD', () => {
  const prof = { name: 'Zhu, Ziwei', slug: 'zhu-ziwei', courses: ['CS310', 'CS483'], offerings: [{}, {}] };
  const meta = professorMeta(prof, 'gmu');
  assert.equal(meta.title, 'Zhu, Ziwei syllabi – George Mason University | findmysyllabus');
  assert.ok(meta.description.includes('CS 310, CS 483'));
  assert.equal(meta.canonical, '/professors/zhu-ziwei');
  assert.equal(meta.type, 'profile');

  const ld = professorJsonLd(prof, 'gmu', 'https://findmysyllabus.bentruong.dev');
  assert.equal(ld['@graph'][0]['@type'], 'BreadcrumbList');
  assert.equal(ld['@graph'][0].itemListElement[2].name, 'Zhu, Ziwei');
});

test('builds metadata for school, department, and directory pages', () => {
  const dept = staticPageMeta(new URL('https://findmysyllabus.bentruong.dev/?school=gatech&dept=CS'));
  assert.equal(dept.title, 'CS syllabi – Georgia Institute of Technology | findmysyllabus');
  assert.equal(dept.canonical, '/?school=gatech&dept=CS');

  const profs = staticPageMeta(new URL('https://findmysyllabus.bentruong.dev/professors?school=unc'));
  assert.equal(profs.title, 'Professors – University of North Carolina at Chapel Hill | findmysyllabus');
  assert.equal(profs.canonical, '/professors?school=unc');

  const topics = staticPageMeta(new URL('https://findmysyllabus.bentruong.dev/topics?school=unc'));
  assert.equal(topics.title, 'Topics and tools – University of North Carolina at Chapel Hill | findmysyllabus');
  assert.equal(topics.canonical, '/topics?school=unc');

  const privacy = staticPageMeta(new URL('https://findmysyllabus.bentruong.dev/privacy'));
  assert.equal(privacy.title, 'Privacy · findmysyllabus');
  assert.equal(privacy.canonical, '/privacy');

  assert.equal(staticPageMeta(new URL('https://findmysyllabus.bentruong.dev/')), null);
});

test('a page keeps only the query that picks its content', () => {
  const at = (u) => pagePath(new URL(u, 'https://findmysyllabus.bentruong.dev'));
  assert.equal(at('/'), '/');
  assert.equal(at('/copyright/'), '/copyright');
  assert.equal(at('/?school=gmu'), '/');
  assert.equal(at('/?school=GMU'), '/');
  assert.equal(at('/?school=gmu&dept=CS'), '/?dept=CS');
  assert.equal(at('/?school=GaTech'), '/?school=gatech');
  assert.equal(at('/?school=gatech&dept=CS&utm_source=x'), '/?school=gatech&dept=CS');
  assert.equal(at('/search?q=data'), '/search');
  assert.equal(at('/?school=%22%3E%3Cscript%3E'), '/');
  assert.equal(staticPageMeta(new URL('https://findmysyllabus.bentruong.dev/?school=gmu')).canonical, '/');
  assert.equal(staticPageMeta(new URL('https://findmysyllabus.bentruong.dev/?school=GaTech')).canonical, '/?school=gatech');
});

test('recognizes search engine and link-preview crawlers, not browsers', () => {
  assert.equal(isCrawler('Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'), true);
  assert.equal(isCrawler('Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36 (compatible; Googlebot/2.1)'), true);
  assert.equal(isCrawler('Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)'), true);
  assert.equal(isCrawler('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'), false);
  assert.equal(isCrawler(''), false);
  assert.equal(isCrawler(null), false);
});

test('knows which paths the app has pages for', () => {
  for (const ok of ['/', '/courses/CS310', '/courses/CS310/', '/professors', '/professors/zhu-ziwei', '/topics',
    '/topics/python', '/search', '/upload/', '/privacy', '/copyright', '/admin', '/admin/review']) {
    assert.equal(isKnownPath(ok), true, ok);
  }
  for (const bad of ['/gmu', '/requests', '/does-not-exist', '/courses', '/courses/CS310/extra', '/index.php']) {
    assert.equal(isKnownPath(bad), false, bad);
  }
});
