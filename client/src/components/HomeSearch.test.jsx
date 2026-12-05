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

function renderSearch(extra = null, onSubject = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    onSubject,
    ...render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/?school=gmu']}>
          <SchoolProvider>
            <HomeSearch departments={departments} onSubject={onSubject} />
            <LocationEcho />
            {extra}
          </SchoolProvider>
        </MemoryRouter>
      </QueryClientProvider>
    ),
  };
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  api.schools.mockResolvedValue({
    schools: [{ key: 'gmu', name: 'George Mason University', short: 'GMU', city: 'Fairfax, VA' }],
  });
  api.findCourses.mockResolvedValue({ courses: [] });
  api.professors.mockResolvedValue({ professors: [] });
  api.professorNames.mockResolvedValue({ professors: [] });
});

afterEach(() => {
  cleanup();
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
