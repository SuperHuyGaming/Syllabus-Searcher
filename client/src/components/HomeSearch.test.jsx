import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import HomeSearch from './HomeSearch';
import { SchoolProvider } from './School';
import { api } from '../api';

globalThis.React = React;

vi.mock('../api', () => ({
  api: {
    schools: vi.fn().mockResolvedValue({
      schools: [{ key: 'gmu', name: 'George Mason University', short: 'GMU', city: 'Fairfax, VA' }],
    }),
    findCourses: vi.fn().mockResolvedValue({ courses: [] }),
    professors: vi.fn().mockResolvedValue({ professors: [] }),
    professorNames: vi.fn().mockResolvedValue({ professors: [] }),
  },
}));

const departments = [
  { code: 'CS', display: 'CS', name: 'Computer Science', courses: 3, withSyllabi: 2 },
  { code: 'MATH', display: 'MATH', name: 'Mathematics', courses: 1, withSyllabi: 0 },
];

function LocationEcho() {
  const { pathname, search } = useLocation();
  return <div data-testid="location">{pathname + search}</div>;
}

function renderSearch(extra = null, onSubject = vi.fn(), customDepartments = departments, onPhoneFocusChange = undefined) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    onSubject,
    ...render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/?school=gmu']}>
          <SchoolProvider>
            <HomeSearch departments={customDepartments} onSubject={onSubject} onPhoneFocusChange={onPhoneFocusChange} />
            <LocationEcho />
            {extra}
          </SchoolProvider>
        </MemoryRouter>
      </QueryClientProvider>
    ),
  };
}

function mockMatchMedia(isPhone) {
  window.matchMedia = vi.fn().mockImplementation((query) => ({
    matches: isPhone && /max-width:\s*599/.test(query),
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

const originalMatchMedia = window.matchMedia;

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  window.matchMedia = originalMatchMedia;
  api.schools.mockResolvedValue({
    schools: [{ key: 'gmu', name: 'George Mason University', short: 'GMU', city: 'Fairfax, VA' }],
  });
  api.findCourses.mockResolvedValue({ courses: [] });
  api.professors.mockResolvedValue({ professors: [] });
  api.professorNames.mockResolvedValue({ professors: [] });
});

afterEach(() => {
  cleanup();
  window.matchMedia = originalMatchMedia;
});

describe('HomeSearch "/" keyboard shortcut', () => {
  test('focuses the search box from anywhere on the page without typing "/"', () => {
    renderSearch(<button type="button">Other</button>);
    const input = screen.getByLabelText('Subject, course or professor at GMU');
    const other = screen.getByRole('button', { name: 'Other' });
    other.focus();
    expect(document.activeElement).toBe(other);

    fireEvent.keyDown(other, { key: '/' });
    expect(document.activeElement).toBe(input);
    expect(input).toHaveValue('');
  });

  test('does not hijack "/" when a text input, textarea or contentEditable is focused', () => {
    renderSearch(
      <>
        <input aria-label="Text field" type="text" />
        <textarea aria-label="Notes" />
        <div aria-label="Rich editor" contentEditable tabIndex={0} suppressContentEditableWarning />
      </>
    );
    const search = screen.getByLabelText('Subject, course or professor at GMU');

    for (const label of ['Text field', 'Notes', 'Rich editor']) {
      const el = screen.getByLabelText(label);
      el.focus();
      expect(document.activeElement).toBe(el);
      const notCancelled = fireEvent.keyDown(el, { key: '/' });
      expect(notCancelled).toBe(true);
      expect(document.activeElement).toBe(el);
      expect(document.activeElement).not.toBe(search);
    }
  });

  test('focuses the search box when a checkbox (like a filter switch) is focused', () => {
    renderSearch(<input aria-label="Only with syllabi" type="checkbox" />);
    const search = screen.getByLabelText('Subject, course or professor at GMU');
    const checkbox = screen.getByLabelText('Only with syllabi');
    checkbox.focus();

    fireEvent.keyDown(checkbox, { key: '/' });
    expect(document.activeElement).toBe(search);
  });

  test('ignores "/" when modifier keys are held', () => {
    renderSearch(<button type="button">Other</button>);
    const search = screen.getByLabelText('Subject, course or professor at GMU');
    const other = screen.getByRole('button', { name: 'Other' });
    other.focus();

    for (const mod of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
      fireEvent.keyDown(other, { key: '/', ...mod });
      expect(document.activeElement).toBe(other);
      expect(document.activeElement).not.toBe(search);
    }
  });
});

describe('HomeSearch exact course code and missing course handling', () => {
  test('Enter on an exact course code opens /courses/CS999 even if the subject option appeared first', async () => {
    api.findCourses.mockImplementation(async (q) => {
      if (/^cs\s*-?\s*999$/i.test(q)) {
        return {
          courses: [{ code: 'CS999', display: 'CS 999', title: 'Special Topics', hasSyllabi: false }],
        };
      }
      return { courses: [] };
    });

    const { onSubject } = renderSearch();
    const input = screen.getByLabelText('Subject, course or professor at GMU');

    // Type the department prefix first so the Subjects option appears and is highlighted first.
    fireEvent.change(input, { target: { value: 'CS' } });
    const subjectOption = await screen.findByRole('option', { name: /Computer Science/ });
    expect(subjectOption).toHaveClass('Mui-focused');

    // Complete the exact course code and wait for async course results to load.
    fireEvent.change(input, { target: { value: 'CS 999' } });
    const courseOption = await screen.findByRole('option', { name: /CS 999 – Special Topics/ });
    expect(courseOption).toHaveTextContent('no syllabi yet');
    expect(courseOption).toHaveClass('Mui-focused');
    expect(screen.getByRole('option', { name: /Computer Science/ })).not.toHaveClass('Mui-focused');

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByTestId('location')).toHaveTextContent('/courses/CS999');
    expect(onSubject).not.toHaveBeenCalled();
  });

  test('lowercase compact course code submits to /courses/CS999 via Search button', async () => {
    api.findCourses.mockImplementation(async (q) => ({
      courses: /^cs999$/i.test(q) ? [{ code: 'CS999', display: 'CS 999', title: 'Special Topics', hasSyllabi: false }] : [],
    }));

    const { onSubject } = renderSearch();
    const input = screen.getByLabelText('Subject, course or professor at GMU');

    fireEvent.change(input, { target: { value: 'cs999' } });
    await screen.findByRole('option', { name: /CS 999 – Special Topics/ });

    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/courses/CS999');
    expect(onSubject).not.toHaveBeenCalled();
  });

  test("a code that isn't in the catalog shows the isn't in message and does not navigate on Enter", async () => {
    api.findCourses.mockResolvedValue({ courses: [] });

    const { onSubject } = renderSearch();
    const input = screen.getByLabelText('Subject, course or professor at GMU');

    fireEvent.change(input, { target: { value: 'CS 123' } });

    const missing = await screen.findByRole('option', { name: /CS 123 isn't in GMU's catalog/ });
    expect(missing).toHaveAttribute('aria-disabled', 'true');
    expect(missing).toHaveTextContent('Check the number, or open CS to see every course.');
    const subjectOption = screen.getByRole('option', { name: /Computer Science/ });
    expect(subjectOption).toBeInTheDocument();

    // Pressing Enter or Search keeps the list open and does not navigate.
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByTestId('location')).toHaveTextContent('/?school=gmu');
    expect(onSubject).not.toHaveBeenCalled();
    expect(screen.getByText("CS 123 isn't in GMU's catalog")).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/?school=gmu');
    expect(onSubject).not.toHaveBeenCalled();
    expect(screen.getByText("CS 123 isn't in GMU's catalog")).toBeInTheDocument();

    // Clicking the non-selectable notice does nothing, while the subject option below it still works.
    fireEvent.click(missing);
    expect(onSubject).not.toHaveBeenCalled();
    fireEvent.click(subjectOption);
    expect(onSubject).toHaveBeenCalledWith(departments[0]);
  });
});

describe('HomeSearch phone empty state and mobile input attributes', () => {
  const manyDepartments = [
    { code: 'ACCT', display: 'ACCT', name: 'Accounting', courses: 10, withSyllabi: 0 },
    { code: 'BIOL', display: 'BIOL', name: 'Biology', courses: 12, withSyllabi: 3 },
    { code: 'CHEM', display: 'CHEM', name: 'Chemistry', courses: 8, withSyllabi: 1 },
    { code: 'CS', display: 'CS', name: 'Computer Science', courses: 30, withSyllabi: 42 },
    { code: 'ECE', display: 'ECE', name: 'Electrical and Computer Engineering', courses: 18, withSyllabi: 7 },
    { code: 'ENGH', display: 'ENGH', name: 'English', courses: 14, withSyllabi: 2 },
    { code: 'HIST', display: 'HIST', name: 'History', courses: 11, withSyllabi: 4 },
    { code: 'IT', display: 'IT', name: 'Information Technology', courses: 16, withSyllabi: 9 },
    { code: 'MATH', display: 'MATH', name: 'Mathematics', courses: 20, withSyllabi: 6 },
    { code: 'SWE', display: 'SWE', name: 'Software Engineering', courses: 12, withSyllabi: 15 },
  ];

  test('sets mobile keyboard and autocorrect attributes on the search input', () => {
    renderSearch();
    const input = screen.getByLabelText('Subject, course or professor at GMU');
    expect(input).toHaveAttribute('enterkeyhint', 'search');
    expect(input).toHaveAttribute('inputmode', 'search');
    expect(input).toHaveAttribute('autocomplete', 'off');
    expect(input).toHaveAttribute('autocorrect', 'off');
    expect(input).toHaveAttribute('autocapitalize', 'off');
    expect(input).toHaveAttribute('spellcheck', 'false');
  });

  test('shows hint row and top 8 Popular subjects when empty on phones', async () => {
    mockMatchMedia(true);
    const onPhoneFocus = vi.fn();
    renderSearch(null, vi.fn(), manyDepartments, onPhoneFocus);
    const input = screen.getByLabelText('Subject, course or professor at GMU');

    fireEvent.mouseDown(input);
    const listbox = await screen.findByRole('listbox');
    expect(listbox).toHaveTextContent('Popular subjects');
    expect(screen.queryByText('Subjects')).not.toBeInTheDocument();

    const hint = screen.getByRole('option', { name: 'Type a course like CS 310, a subject, or a professor' });
    expect(hint).toHaveAttribute('aria-disabled', 'true');

    // Top 8 by withSyllabi: CS (42), SWE (15), IT (9), ECE (7), MATH (6), HIST (4), BIOL (3), ENGH (2).
    // CHEM (1) and ACCT (0) are excluded from the empty-input list.
    const subjectOptions = screen.getAllByRole('option').slice(1);
    expect(subjectOptions).toHaveLength(8);
    expect(subjectOptions[0]).toHaveTextContent('Computer Science');
    expect(subjectOptions[1]).toHaveTextContent('Software Engineering');
    expect(subjectOptions[7]).toHaveTextContent('English');
    expect(screen.queryByRole('option', { name: /Accounting/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Chemistry/ })).not.toBeInTheDocument();

    // Pressing down alone must not collapse the hero: moving the field mid-tap makes iOS drop
    // the focus and skip the keyboard. Focus mode starts on focus and restores on empty blur.
    fireEvent.pointerDown(input);
    expect(onPhoneFocus).not.toHaveBeenCalledWith(true);
    fireEvent.focus(input);
    expect(onPhoneFocus).toHaveBeenLastCalledWith(true);
    fireEvent.blur(input);
    expect(onPhoneFocus).toHaveBeenLastCalledWith(false);
  });

  test('still shows the full A-Z Subjects list when empty on desktop', async () => {
    mockMatchMedia(false);
    renderSearch(null, vi.fn(), manyDepartments);
    const input = screen.getByLabelText('Subject, course or professor at GMU');

    fireEvent.mouseDown(input);
    const listbox = await screen.findByRole('listbox');
    expect(listbox).toHaveTextContent('Subjects');
    expect(screen.queryByText('Popular subjects')).not.toBeInTheDocument();
    expect(screen.queryByText('Type a course like CS 310, a subject, or a professor')).not.toBeInTheDocument();

    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(10);
    expect(options[0]).toHaveTextContent('Accounting');
    expect(options[9]).toHaveTextContent('Software Engineering');
  });
});

test('a missing course is announced to screen readers', async () => {
  renderSearch();
  const status = screen.getByRole('status');
  const input = screen.getByRole('combobox');
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: 'CS 123' } });
  await vi.waitFor(() => expect(status).toHaveTextContent("CS 123 isn't in GMU's catalog"));
});

describe('HomeSearch when the course search fails', () => {
  const type = (value) => {
    const input = screen.getByRole('combobox');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value } });
    return input;
  };

  test('says the search failed instead of "Nothing matches"', async () => {
    api.findCourses.mockRejectedValue(Object.assign(new Error('Something went wrong'), { status: 500 }));
    renderSearch();
    type('algorithms');
    expect(await screen.findByText("Search isn't working right now. Try again in a moment.")).toBeInTheDocument();
    expect(screen.queryByText(/Nothing at GMU matches/)).not.toBeInTheDocument();
  });

  test('shows why a search was refused', async () => {
    api.findCourses.mockRejectedValue(Object.assign(new Error('Search is limited to 60 characters'), { status: 400 }));
    renderSearch();
    type('x'.repeat(61));
    expect(await screen.findByText('Search is limited to 60 characters')).toBeInTheDocument();
  });

  test.each(['Enter', 'Search button'])('%s still opens a full course code', async (how) => {
    api.findCourses.mockRejectedValue(Object.assign(new Error('Something went wrong'), { status: 500 }));
    renderSearch();
    const input = type('CS 310');
    await vi.waitFor(() => {
      if (how === 'Enter') fireEvent.keyDown(input, { key: 'Enter' });
      else fireEvent.click(screen.getByRole('button', { name: 'Search' }));
      expect(screen.getByTestId('location')).toHaveTextContent('/courses/CS310');
    });
  });
});

test('links to the topics page, which phones have no header link for', async () => {
  renderSearch();
  expect(await screen.findByRole('link', { name: 'Browse topics' })).toHaveAttribute('href', '/topics');
});

describe('HomeSearch flexible queries and trusting API course matches', () => {
  test('never hides a course that the API returned for the current query', async () => {
    api.findCourses.mockImplementation(async (q) => ({
      courses:
        q === 'orgo'
          ? [{ code: 'CHEM313', display: 'CHEM 313', title: 'Organic Chemistry', hasSyllabi: true }]
          : [],
    }));
    renderSearch();
    const input = screen.getByLabelText('Subject, course or professor at GMU');
    fireEvent.change(input, { target: { value: 'orgo' } });
    expect(await screen.findByRole('option', { name: /CHEM 313 – Organic Chemistry/ })).toBeInTheDocument();
  });

  test('offers STAT 344 for "stat 344 fall 2024" and Calculus I for "calc 1"', async () => {
    api.findCourses.mockImplementation(async (q) => {
      if (q === 'stat 344 fall 2024') {
        return { courses: [{ code: 'STAT344', display: 'STAT 344', title: 'Probability and Statistics I', hasSyllabi: true }] };
      }
      if (q === 'calc 1') {
        return { courses: [{ code: 'MATH113', display: 'MATH 113', title: 'Analytic Geometry and Calculus I', hasSyllabi: true }] };
      }
      return { courses: [] };
    });
    renderSearch();
    const input = screen.getByLabelText('Subject, course or professor at GMU');

    fireEvent.change(input, { target: { value: 'stat 344 fall 2024' } });
    expect(await screen.findByRole('option', { name: /STAT 344 – Probability and Statistics I/ })).toBeInTheDocument();

    fireEvent.change(input, { target: { value: 'calc 1' } });
    expect(await screen.findByRole('option', { name: /MATH 113 – Analytic Geometry and Calculus I/ })).toBeInTheDocument();
  });
});
