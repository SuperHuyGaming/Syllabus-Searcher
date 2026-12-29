import { expect, test } from '@playwright/test';
import { FILE_A, FILE_B, FILE_C, mockApi } from './mockApi';

test.beforeEach(async ({ page }) => {
  await mockApi(page);
});

const box = (page, school = 'GMU') => page.getByLabel(`Subject, course or professor at ${school}`);

test('a first visit starts on GMU and searches its courses', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Find a syllabus at George Mason University' })).toBeVisible();
  await expect(page.getByText('At a glance', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('region', { name: /All .* courses/ })).toHaveCount(0);

  await box(page).fill('cs 310');
  await page.getByRole('option', { name: /CS 310/ }).click();

  await expect(page).toHaveURL(/\/courses\/CS310$/);
  await expect(page.getByRole('heading', { name: 'CS 310' })).toBeVisible();

  // The logo goes back to the start.
  await page.getByRole('link', { name: 'findmysyllabus home' }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { name: 'Find a syllabus at George Mason University' })).toBeVisible();
});

test('search matches course titles too', async ({ page }) => {
  await page.goto('/?school=gmu');
  await box(page).fill('algorithms');
  await expect(page.getByRole('option')).toHaveText([/CS 483/]);
});

test('search finds courses in other departments', async ({ page }) => {
  await page.goto('/?school=gmu');
  await box(page).fill('calculus');
  await expect(page.getByRole('option')).toHaveText([/MATH 113.*no syllabi yet/]);
});

test('a school page shows only the search until a subject is picked', async ({ page }, testInfo) => {
  await page.goto('/?school=gmu');
  await expect(page.getByRole('heading', { name: 'Find a syllabus at George Mason University' })).toBeVisible();
  await expect(page.getByText(/At a glance/)).toHaveCount(0);
  await expect(page.getByRole('region', { name: /All .* courses/ })).toHaveCount(0);

  // Clicking the empty box lists subjects on desktop, and Popular subjects with a hint on phones.
  await box(page).click();
  if (testInfo.project.name === 'phone') {
    await expect(page.getByRole('listbox')).toContainText(/Type a course like CS 310, a subject, or a professor.*Popular subjects.*Software Engineering.*Computer Science.*2 with syllabi/);
  } else {
    await expect(page.getByRole('listbox')).toContainText(/Subjects.*Computer Science.*2 with syllabi.*Mathematics.*no syllabi yet/);
  }
  await box(page).fill('math');
  await page.getByRole('option', { name: /^Mathematics/ }).click();

  await expect(page).toHaveURL(/\/\?school=gmu&dept=MATH$/);
  await expect(page.getByRole('heading', { name: 'At a glance: Mathematics' })).toBeVisible();
  const mathCatalog = page.getByRole('region', { name: /All Mathematics courses/ });
  await expect(mathCatalog).toContainText('0 of 1 have syllabi');
  await mathCatalog.getByRole('link', { name: /MATH 113/ }).click();
  await expect(page).toHaveURL(/\/courses\/MATH113$/);
});

test('the search box finds professors by name', async ({ page }) => {
  await page.goto('/?school=gmu');
  await box(page).fill('david');
  await expect(page.getByRole('listbox')).toContainText('Professors');
  await page.getByRole('option', { name: /Gonzalez Samudio, David/ }).click();
  await expect(page).toHaveURL(/\/professors\/gonzalez-samudio-david$/);
});

test('pressing / focuses the home search box and accepts compact or hyphenated course codes', async ({ page }) => {
  await page.goto('/?school=gmu');
  await page.getByText(/See who taught a course each term/).click();
  await expect(box(page)).not.toBeFocused();
  await page.keyboard.press('/');
  await expect(box(page)).toBeFocused();
  await expect(box(page)).toHaveValue('');

  await box(page).fill('cs-310');
  const first = page.getByRole('option').first();
  await expect(first).toContainText('CS 310');
  await first.click();
  await expect(page).toHaveURL(/\/courses\/CS310$/);
});

test('a course page links back to its department', async ({ page }) => {
  await page.goto('/courses/CS310');
  await page.getByRole('link', { name: 'All CS courses' }).click();
  await expect(page).toHaveURL(/\/\?dept=CS$/);
  await expect(page.getByRole('heading', { name: /All Computer Science courses/ })).toBeVisible();
});

test('course page groups syllabi by term, newest first', async ({ page }, testInfo) => {
  await page.goto('/courses/CS310');
  const terms = page.getByRole('heading', { level: 2 });
  await expect(terms).toHaveText(['Ask about this course', 'Fall 2024', 'Spring 2023']);

  const views = page.getByRole('link', { name: 'View syllabus' });
  await expect(views.first()).toHaveAttribute('href', `/api/syllabi/${FILE_A}`);
  if (testInfo.project.name === 'phone') {
    // Phones open in the same tab (Back returns here), and a web-page syllabus opens its PDF copy.
    await expect(views.first()).not.toHaveAttribute('target', '_blank');
    await expect(views.nth(1)).toHaveAttribute('href', `/api/syllabi/${FILE_C}`);
  } else {
    await expect(views.first()).toHaveAttribute('target', '_blank');
    await expect(views.nth(1)).toHaveAttribute('href', `/api/syllabi/${FILE_B}`);
  }
});

test('a question about a course shows what its syllabi say', async ({ page }, testInfo) => {
  await page.goto('/courses/CS310');
  await page.getByRole('textbox', { name: 'Your question about CS 310' }).fill('Is there a final exam?');
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(page.getByText('The final exam is on December 12 and counts for 30%.')).toBeVisible();
  const open = page.getByLabel('Open the syllabus: Russell, K · Fall 2024 · Section 001');
  if (testInfo.project.name === 'phone') expect((await open.boundingBox()).height).toBeGreaterThanOrEqual(44);
});

test('a syllabus summary opens under its card', async ({ page }) => {
  await page.goto('/courses/CS310');
  // Only the first syllabus has a summary.
  const toggle = page.getByRole('button', { name: 'Summary' });
  await expect(toggle).toHaveCount(1);
  await expect(page.getByTestId('syllabus-summary')).toHaveCount(0);

  await toggle.click();
  const summary = page.getByTestId('syllabus-summary');
  await expect(summary).toContainText('Lists, trees and hash tables');
  await expect(summary.getByText('Binary search trees')).toBeVisible();
  await expect(summary.getByTestId('grading-mix')).toContainText('Projects');
  await expect(summary.getByTestId('grading-mix')).toContainText('40%');
  await expect(summary.getByTestId('grading-mix')).toContainText('Not listed');
  await expect(summary.getByTestId('grading-mix')).toContainText('60%');
  await expect(summary).toContainText('AI tools: Not allowed on projects.');
  await expect(summary).toContainText('AI summary by Gemini, Nov 2, 2026');

  await toggle.click();
  await expect(summary).toHaveCount(0);
});

test('the course rollup leads the page, then the catalog prerequisites; details open on request', async ({ page }) => {
  await page.goto('/courses/CS310');
  const rollup = page.getByTestId('course-rollup');
  await expect(rollup).toContainText('Across all syllabi for CS 310');
  await expect(rollup).toContainText('usually covers lists, trees and hashing');
  await expect(page.getByTestId('course-rollup-details')).toHaveCount(0);
  // Our summary replaces the catalog description; the official link stays.
  await expect(page.getByRole('link', { name: /Official GMU catalog entry/ })).toBeVisible();

  await rollup.getByRole('button', { name: 'More details' }).click();
  const details = page.getByTestId('course-rollup-details');
  await expect(details.getByText('Hash tables')).toBeVisible();
  await expect(details.getByRole('cell', { name: '30-40%' })).toBeVisible();
  await expect(details).toContainText('Masri, W gives weekly quizzes');
  await expect(details).toContainText('AI summary of 2 syllabi by Gemini, Nov 9, 2026');
});

test('a course without a rollup shows no rollup card', async ({ page }) => {
  await page.goto('/courses/CS105');
  await expect(page.getByText('No syllabus yet.')).toBeVisible();
  await expect(page.getByTestId('course-rollup')).toHaveCount(0);
});

test('filter a course by professor', async ({ page }, testInfo) => {
  if (testInfo.project.name === 'phone') {
    await page.goto('/courses/CS310');
    await expect(page.getByText('3 syllabi across 2 terms')).toBeVisible();
    await expect(page.getByLabel('Term')).toBeHidden();
    await expect(page.getByLabel('Professor', { exact: true })).toBeHidden();

    // When a course has more than 3 syllabi, Term and Professor appear side by side on phones.
    await page.route('**/api/courses/CS310', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          code: 'CS310',
          display: 'CS 310',
          title: 'Data Structures',
          credits: '3',
          offerings: [
            { termKey: '2024-3', termLabel: 'Fall 2024', section: '001', instructors: ['Russell, K'], fileId: FILE_A, source: 'gmu-cs' },
            { termKey: '2024-3', termLabel: 'Fall 2024', section: '002', instructors: ['Masri, W'], fileId: FILE_B, pdfFileId: FILE_C, source: 'gmu-cs' },
            { termKey: '2023-1', termLabel: 'Spring 2023', section: 'All', instructors: ['Russell, K'], fileId: FILE_C, source: 'gmu-cs-filename' },
            { termKey: '2022-3', termLabel: 'Fall 2022', section: '001', instructors: ['Russell, K'], fileId: FILE_A, source: 'gmu-cs' },
          ],
        }),
      })
    );
    await page.goto('/courses/CS310');
    const termBox = await page.getByLabel('Term').boundingBox();
    const profBox = await page.getByLabel('Professor', { exact: true }).boundingBox();
    expect(Math.abs(termBox.y - profBox.y)).toBeLessThan(4);
  } else {
    await page.goto('/courses/CS310');
  }
  await page.getByLabel('Professor', { exact: true }).click();
  await page.getByRole('option', { name: 'Masri, W' }).click();

  await expect(page.getByRole('heading', { level: 2 })).toHaveText(['Ask about this course', 'Fall 2024']);
  await expect(page.getByRole('link', { name: 'View syllabus' })).toHaveCount(1);
});

test('unknown course offers an upload', async ({ page }) => {
  await page.goto('/courses/CS999');
  await expect(page.getByText('No syllabi found for CS999')).toBeVisible();
  await page.getByRole('main').getByRole('link', { name: 'Upload', exact: true }).click();
  await expect(page.getByLabel('Course code')).toHaveValue('CS 999');
});

test('professor name on a course links to their page', async ({ page }) => {
  await page.goto('/courses/CS310');
  await page.getByRole('link', { name: 'Russell, K' }).first().click();

  await expect(page).toHaveURL(/\/professors\/russell-k$/);
  await expect(page.getByRole('heading', { name: 'Russell, K' })).toBeVisible();
  await expect(page.getByText('2 syllabi across 2 courses')).toBeVisible();
});

test('search professors by name', async ({ page }) => {
  await page.goto('/professors?school=gmu');
  await page.getByRole('combobox', { name: 'Search by first or last name' }).fill('mas');
  await expect(page.getByRole('link', { name: /Masri, W/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /Russell, K/ })).toHaveCount(0);
});

test('find a professor by first name and open them from the suggestions', async ({ page }) => {
  await page.goto('/professors?school=gmu');
  const search = page.getByRole('combobox', { name: 'Search by first or last name' });
  await search.fill('david');
  const option = page.getByRole('option', { name: /Gonzalez Samudio, David/ });
  await expect(option).toContainText('CS 211');
  await option.hover();
  await option.click();
  await expect(page).toHaveURL(/\/professors\/gonzalez-samudio-david$/);
  await expect(page.getByRole('heading', { name: 'Gonzalez Samudio, David' })).toBeVisible();
});

test('search by second surname and pick with the keyboard', async ({ page }) => {
  await page.goto('/professors?school=gmu');
  const search = page.getByRole('combobox', { name: 'Search by first or last name' });
  await search.fill('samudio');
  await search.press('ArrowDown');
  await search.press('Enter');
  await expect(page).toHaveURL(/\/professors\/gonzalez-samudio-david$/);
});

test('a catalog course with no syllabi shows its details and asks for one', async ({ page }) => {
  await page.goto('/courses/CS105');
  await expect(page.getByRole('heading', { name: 'CS 105' })).toBeVisible();
  await expect(page.getByText('1 credit', { exact: true })).toBeVisible();
  await expect(page.getByText(/legal, social, and ethical issues/)).toBeVisible();
  await expect(page.getByText('No syllabus yet.')).toBeVisible();
  await expect(page.getByLabel('Term')).toHaveCount(0);
  // It still leads somewhere: nearby CS courses that do have syllabi.
  const nearby = page.getByRole('region', { name: 'Other CS courses with syllabi' });
  await expect(nearby.getByRole('link')).toHaveText([/CS 310/, /CS 483/]);
  await expect(page.getByRole('button', { name: 'Request the CS 105 syllabus' })).toBeVisible();
  await page.getByRole('main').getByRole('link', { name: 'Upload a syllabus' }).click();
  await expect(page).toHaveURL(/\/upload\?course=CS\+105$/);
  await expect(page.getByLabel('Course code')).toHaveValue('CS 105');
});

test('a syllabus posted as a web page also offers a PDF', async ({ page }, testInfo) => {
  await page.goto('/courses/CS310');
  if (testInfo.project.name === 'phone') {
    await expect(page.getByRole('link', { name: 'Download as PDF' })).toHaveCount(0);
    await page.getByRole('button', { name: 'More options' }).nth(1).click();
    const pdfItem = page.getByRole('menuitem', { name: 'Download as PDF' });
    await expect(pdfItem).toBeVisible();
    await expect(pdfItem).toHaveAttribute('href', '/api/syllabi/cccccccccccccccccccccccc');
    return;
  }
  const pdf = page.getByRole('link', { name: 'Download as PDF' });
  await expect(pdf).toHaveCount(1);
  await expect(pdf).toHaveAttribute('href', '/api/syllabi/cccccccccccccccccccccccc');
});

test('course page shows credits and prerequisites', async ({ page }) => {
  await page.goto('/courses/CS310');
  await expect(page.getByText('3 credits')).toBeVisible();
  await expect(page.getByText('CS 211 (C) and MATH 113 (C)')).toBeVisible();
});

test('a subject lists every course and can hide ones without syllabi', async ({ page }) => {
  await page.goto('/?school=gmu&dept=CS');
  const catalog = page.getByRole('region', { name: /All Computer Science courses/ });
  await expect(catalog.getByText('2 of 3 have syllabi')).toBeVisible();
  await expect(catalog.getByRole('link', { name: /CS 105/ })).toContainText('No syllabi yet');
  await page.getByLabel('Only with syllabi').check();
  await expect(catalog.getByRole('link', { name: /CS 105/ })).toHaveCount(0);
  await expect(catalog.getByRole('link', { name: /CS 310/ })).toBeVisible();
});

test('unknown pages show not found', async ({ page }) => {
  await page.goto('/no/such/page');
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
});

test('no horizontal scrolling', async ({ page }) => {
  for (const path of ['/', '/?school=gmu', '/courses/CS310', '/courses/MATH113', '/professors?school=gmu', '/upload?school=gmu', '/copyright']) {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `${path} scrolls sideways`).toBeLessThanOrEqual(0);
  }
});

test('the footer says when the data was last updated, and home links to uploads', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('contentinfo')).toContainText('Data last updated Nov 1, 2026.');
  await page.goto('/?school=gmu&dept=CS');
  await page.getByRole('link', { name: "Upload one that's missing" }).click();
  await expect(page).toHaveURL(/\/upload$/);
  await page.goto('/?school=gmu&dept=CS');
  await page.getByRole('link', { name: "Upload a syllabus that's missing" }).click();
  await expect(page).toHaveURL(/\/upload$/);
});

test('landing page Browse George Mason University link selects GMU', async ({ page }) => {
  // The landing asks for the school when the address names one the site doesn't know.
  await page.goto('/?school=nowhere');
  await expect(page.getByLabel('Your school')).toBeVisible();
  await expect(page.getByTestId('landing-course-preview')).toHaveCount(0);

  await page.getByRole('link', { name: 'Browse George Mason University' }).click();
  await expect(page).toHaveURL(/\/\?school=gmu$/);
  await expect(page.getByRole('heading', { name: 'Find a syllabus at George Mason University' })).toBeVisible();
  await expect(page.getByText(/At a glance/)).toHaveCount(0);
  await expect(page.getByText('Try:')).toHaveCount(0);

  // Picking a subject brings in its panel and list; Change subject puts them away again.
  await box(page).fill('computer');
  await page.getByRole('option', { name: /^Computer Science/ }).click();
  await expect(page.getByRole('heading', { name: 'At a glance: Computer Science' })).toBeVisible();
  await expect(page.getByRole('region', { name: /All Computer Science courses/ })).toBeVisible();
  await page.getByRole('button', { name: 'Change subject' }).click();
  await expect(page.getByText(/At a glance/)).toHaveCount(0);
  await expect(box(page)).toBeFocused();
});

test('theme menu persists Dark across reload and System follows OS preference', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Theme' }).click();
  await expect(page.getByRole('menuitemradio', { name: 'System' })).toHaveAttribute('aria-checked', 'true');

  await page.getByRole('menuitemradio', { name: 'Dark' }).click();
  await expect(page.locator('html')).toHaveClass(/\bdark\b/);

  await page.reload();
  await expect(page.locator('html')).toHaveClass(/\bdark\b/);

  await page.getByRole('button', { name: 'Theme' }).click();
  await expect(page.getByRole('menuitemradio', { name: 'Dark' })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('menuitemradio', { name: 'System' }).click();

  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveClass(/\bdark\b/);
});

test('the footer Copyright & removal link opens /copyright', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('contentinfo').getByRole('link', { name: 'Copyright & removal' }).click();
  await expect(page).toHaveURL(/\/copyright$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Copyright & removal' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Requesting removal' })).toBeVisible();
});

test('the page has standard site and social tags, and their files load', async ({ page, request }) => {
  await page.goto('/');
  const content = (selector) => page.locator(selector).first().getAttribute('content');
  expect(await content('meta[property="og:image"]')).toBe('https://findmysyllabus.bentruong.dev/og-image.png');
  expect(await content('meta[name="twitter:card"]')).toBe('summary_large_image');
  expect(await content('meta[property="og:url"]')).toBeTruthy();
  expect(await page.locator('link[rel="canonical"]').count()).toBe(1);
  const ld = JSON.parse(await page.locator('script[type="application/ld+json"]:not([data-seo-jsonld])').textContent());
  expect(ld['@graph'].map((n) => n['@type'])).toEqual(['WebSite', 'Organization']);
  for (const file of ['/favicon.svg', '/favicon-32.png', '/apple-touch-icon.png', '/icon-192.png', '/icon-512.png', '/og-image.png', '/site.webmanifest', '/robots.txt']) {
    expect((await request.get(file)).status(), file).toBe(200);
  }
  const manifest = await (await request.get('/site.webmanifest')).json();
  expect(manifest.icons.length).toBeGreaterThan(1);
});

test('phone search enters focus mode near the top and keeps 5+ options visible above a simulated keyboard', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'phone', 'phone viewport only');
  await page.setViewportSize({ width: 390, height: 844 });
  // Simulate an iPhone visualViewport shrinking when the soft keyboard opens.
  await page.addInitScript(() => {
    const target = new EventTarget();
    const vv = {
      width: 390,
      height: 844,
      offsetTop: 0,
      offsetLeft: 0,
      pageTop: 0,
      pageLeft: 0,
      scale: 1,
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
    };
    window.__setKeyboardHeight = (height) => {
      vv.height = height;
      target.dispatchEvent(new Event('resize'));
    };
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv });
  });

  await page.goto('/?school=gmu');
  const searchInput = box(page);
  await searchInput.click();

  // Hero collapses smoothly (~180ms) and search sits just under the sticky header (<100px from top).
  await page.waitForTimeout(260);
  const inputBox = await searchInput.boundingBox();
  expect(inputBox.y).toBeLessThan(100);
  await expect(page.getByRole('heading', { name: 'Find a syllabus at George Mason University' })).toBeHidden();

  // Simulate keyboard taking the bottom 320px (524px visible above keyboard).
  await page.evaluate(() => window.__setKeyboardHeight(524));
  await page.waitForTimeout(50);

  const listbox = page.getByRole('listbox');
  await expect(listbox).toBeVisible();
  const listboxMetrics = await listbox.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const options = Array.from(el.querySelectorAll('[role="option"]'));
    const visibleOptions = options.filter((o) => {
      const r = o.getBoundingClientRect();
      return r.top >= rect.top - 1 && r.bottom <= rect.bottom + 1;
    }).length;
    return {
      maxHeight: parseFloat(getComputedStyle(el).maxHeight),
      bottom: rect.bottom,
      visibleOptions,
    };
  });
  expect(listboxMetrics.maxHeight).toBeLessThan(450);
  expect(listboxMetrics.bottom).toBeLessThanOrEqual(524);
  expect(listboxMetrics.visibleOptions).toBeGreaterThanOrEqual(5);

  // The suggestions panel sits in the page flow and reaches down to the keyboard, so the page
  // behind never peeks between the list and the keyboard.
  const paper = await page.locator('.MuiAutocomplete-paper').boundingBox();
  expect(paper.y + paper.height).toBeGreaterThan(524 - 20);
  expect(paper.y + paper.height).toBeLessThanOrEqual(524);
  expect(await page.locator('.MuiAutocomplete-popper').evaluate((el) => getComputedStyle(el).position)).toBe('static');

  // Blurring while empty restores the hero heading.
  await page.evaluate(() => document.getElementById('home-search')?.blur());
  await expect(page.getByRole('heading', { name: 'Find a syllabus at George Mason University' })).toBeVisible();
});

test('phone subject page course list renders separate cards', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'phone', 'phone viewport only');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?school=gmu&dept=CS');

  const catalog = page.getByRole('region', { name: /All Computer Science courses/ });
  const cards = catalog.locator('.MuiCard-root');
  await expect(cards).toHaveCount(3);

  const rects = await cards.evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return { top: r.top, bottom: r.bottom, borderWidth: parseFloat(s.borderTopWidth), boxShadow: s.boxShadow };
    })
  );
  // Separate cards with spacing={2} (16px gap) and their own border and shadow.
  expect(rects[1].top - rects[0].bottom).toBeGreaterThanOrEqual(12);
  expect(rects[2].top - rects[1].bottom).toBeGreaterThanOrEqual(12);
  for (const r of rects) {
    expect(r.borderWidth).toBeGreaterThanOrEqual(1);
    expect(r.boxShadow).not.toBe('none');
  }
});

test('footer Report a bug opens the dialog, submits a report, and shows thanks', async ({ page }) => {
  await page.goto('/?school=gmu');
  await page.getByRole('contentinfo').getByRole('button', { name: 'Report a bug' }).click();

  const dialog = page.getByRole('dialog', { name: 'Report a bug' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("We'll include this page (/?school=gmu) and your screen size.");

  await dialog.getByLabel('What went wrong?').fill('Search results stayed blank after clicking Computer Science.');
  await dialog.getByLabel('Your email, if you want a reply').fill('student@gmu.edu');
  await dialog.getByRole('button', { name: 'Send' }).click();

  await expect(dialog.getByText('Thanks! We read every report.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toBeHidden();
});

test('course rows say "All sections", professor names are links, and the grade marks are explained', async ({ page }) => {
  await page.goto('/courses/CS310');
  await expect(page.getByText('CS 211 (C) and MATH 113 (C)')).toBeVisible();
  await expect(page.getByText('A letter in parentheses is the minimum grade needed, like (C) for a C or better.')).toBeVisible();
  await expect(page.getByText('All sections')).toBeVisible();
  await expect(page.getByText('Section All')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Russell, K' }).first()).toHaveCSS('text-decoration-line', 'underline');
});

test('a school page lists the subjects with the most syllabi under the search', async ({ page }) => {
  await page.goto('/?school=gmu');
  const list = page.getByRole('region', { name: 'Subjects with the most syllabi' });
  await expect(list.getByRole('link', { name: /Computer Science/ })).toContainText('2 courses with syllabi');
  // Subjects without any syllabi aren't offered as a starting point.
  await expect(list.getByRole('link', { name: /Mathematics/ })).toHaveCount(0);
  await list.getByRole('link', { name: /Computer Science/ }).click();
  await expect(page).toHaveURL(/dept=CS/);
  await expect(page.getByRole('region', { name: 'Subjects with the most syllabi' })).toHaveCount(0);
});

test('a school page lists the courses students open most, linking to each course', async ({ page }) => {
  await page.goto('/?school=gmu');
  const list = page.getByRole('region', { name: 'Courses students open most' });
  await expect(list.getByRole('link')).toHaveCount(3);
  await list.getByRole('link', { name: /CS 310/ }).click();
  await expect(page).toHaveURL(/\/courses\/CS310$/);
});
