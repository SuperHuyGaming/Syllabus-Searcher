import { expect, test } from '@playwright/test';
import { mockApi } from './mockApi';

const PAGES = [
  { path: '/', heading: 'Find a syllabus at George Mason University' },
  { path: '/?school=gmu', heading: 'Find a syllabus at George Mason University' },
  { path: '/?school=gmu&dept=CS', heading: 'At a glance: Computer Science' },
  { path: '/courses/CS310', heading: 'CS 310' },
  { path: '/courses/MATH113', heading: 'MATH 113' },
  { path: '/professors?school=gmu', heading: 'Professors' },
  { path: '/professors/russell-k?school=gmu', heading: 'Russell, K' },
  { path: '/search?q=data', heading: 'Search inside syllabi', seedSchool: 'gmu' },
  { path: '/upload?school=gmu', heading: 'Upload a syllabus' },
  { path: '/privacy', heading: 'Privacy' },
  { path: '/copyright', heading: 'Copyright & removal' },
  { path: '/this-page-does-not-exist', heading: 'Page not found' },
];

function watchErrors(page, { allowStatus = [] } = {}) {
  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    const isExpectedNetwork = allowStatus.some((code) => text.includes(`status of ${code}`));
    if (!isExpectedNetwork) consoleErrors.push(text);
  });
  page.on('pageerror', (err) => pageErrors.push(err.message || String(err)));
  return { consoleErrors, pageErrors };
}

test('every demo page renders without console errors, page errors, blank screens, or sideways scrolling', async ({
  page,
}, testInfo) => {
  const width = testInfo.project.name === 'phone' ? 375 : 1440;
  await page.setViewportSize({ width, height: 900 });
  await mockApi(page);

  const { consoleErrors, pageErrors } = watchErrors(page);

  for (const entry of PAGES) {
    if (entry.seedSchool) {
      await page.evaluate((s) => localStorage.setItem('school', s), entry.seedSchool);
    } else {
      await page.evaluate(() => localStorage.clear()).catch(() => {});
    }
    await page.goto(entry.path);
    await expect(page.getByRole('heading', { name: entry.heading })).toBeVisible();
    await page.waitForLoadState('networkidle');

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `${entry.path} at ${width}px scrolls sideways`).toBeLessThanOrEqual(0);
    const bodyText = await page.evaluate(() => document.body.innerText.trim());
    expect(bodyText.length, `${entry.path} rendered blank`).toBeGreaterThan(0);
  }

  expect(consoleErrors, `Unexpected console errors: ${consoleErrors.join('; ')}`).toEqual([]);
  expect(pageErrors, `Unexpected page errors: ${pageErrors.join('; ')}`).toEqual([]);
});

test('missing courses show a friendly message without uncaught errors or blank screens', async ({ page }, testInfo) => {
  const width = testInfo.project.name === 'phone' ? 375 : 1440;
  await page.setViewportSize({ width, height: 900 });
  await mockApi(page);

  const { consoleErrors, pageErrors } = watchErrors(page, { allowStatus: [404] });

  for (const path of ['/courses/NOPE999', '/courses/bogus:CS101']) {
    await page.goto(path);
    await expect(page.getByRole('alert').first()).toContainText('No syllabi found');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `${path} at ${width}px scrolls sideways`).toBeLessThanOrEqual(0);
  }

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('unknown routes show Page not found with a working link home', async ({ page }) => {
  await mockApi(page);
  const { consoleErrors, pageErrors } = watchErrors(page);

  await page.goto('/this-page-does-not-exist');
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  await expect(page.getByText('The page you requested could not be found.')).toBeVisible();

  await page.getByRole('main').getByRole('link', { name: 'Search syllabi' }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { name: 'Find a syllabus at George Mason University' })).toBeVisible();

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('API 500 failures show a short error message instead of a blank screen', async ({ page }) => {
  await mockApi(page);
  const { consoleErrors, pageErrors } = watchErrors(page, { allowStatus: [500] });

  await page.route('**/api/courses/CS310**', (route) =>
    route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Database unavailable' }) })
  );
  await page.goto('/courses/CS310');
  await expect(page.getByRole('alert').first()).toContainText('Database unavailable');

  await page.route('**/api/departments**', (route) =>
    route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Subjects unavailable' }) })
  );
  await page.goto('/?school=gmu');
  await expect(page.getByRole('alert').first()).toContainText("Couldn't load subjects. Refresh the page to try again.");

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});
