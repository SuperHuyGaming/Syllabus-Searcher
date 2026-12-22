import { expect, test } from '@playwright/test';
import { FILE_A, mockApi } from './mockApi';

test.beforeEach(async ({ page }) => {
  await mockApi(page);
});

test('home and header link to /search, and the search page finds syllabus text', async ({ page }, testInfo) => {
  await page.goto('/?school=gmu');
  await expect(page.getByRole('link', { name: 'Search inside syllabi' })).toHaveAttribute('href', /\/search/);
  if (testInfo.project.name !== 'phone') {
    await expect(page.getByRole('banner').getByRole('link', { name: 'Search syllabi' })).toHaveAttribute('href', /\/search/);
  }

  await page.goto('/search?school=gmu');
  await page.getByLabel('Search syllabus text').fill('python');
  await page.getByRole('button', { name: 'Search' }).click();

  await expect(page).toHaveURL(/\/search\?school=gmu&q=python$/);
  await expect(page.getByText('1 syllabus mentions python')).toBeVisible();
  await expect(page.locator('mark')).toHaveText('Python');
  await expect(page.getByRole('link', { name: 'View syllabus' })).toHaveAttribute('href', `/api/syllabi/${FILE_A}`);
});

test('search results link to the course', async ({ page }) => {
  await page.goto('/search?school=gmu&q=python');
  await page.getByRole('link', { name: 'CS 310' }).click();
  await expect(page.getByRole('heading', { name: 'CS 310' })).toBeVisible();
});

test('says when nothing matches', async ({ page }) => {
  await page.goto('/search?school=gmu&q=cobol');
  await expect(page.getByText('No syllabi mention cobol')).toBeVisible();
});

test('visiting /search without a school sends the user to landing', async ({ page }) => {
  await page.goto('/search?q=python');
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { name: 'Find a syllabus at your school' })).toBeVisible();
});
