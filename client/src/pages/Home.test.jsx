import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import Home from './Home';
import { SchoolProvider } from '../components/School';
import { api } from '../api';

globalThis.React = React;

vi.mock('../api', () => ({
  api: {
    schools: vi.fn(),
    departments: vi.fn(),
    courses: vi.fn(),
    course: vi.fn(),
    findCourses: vi.fn().mockResolvedValue({ courses: [] }),
    professors: vi.fn().mockResolvedValue({ professors: [] }),
    popularCourses: vi.fn().mockResolvedValue({ courses: [] }),
    requestedCourses: vi.fn().mockResolvedValue({ requests: [] }),
  },
  syllabusUrl: (id) => `/api/syllabi/${id}`,
}));

function LocationDisplay() {
  const { search } = useLocation();
  return <div data-testid="location-search">{search}</div>;
}

function renderHome(initialEntry = '/') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <SchoolProvider>
          <Routes>
            <Route
              path="/"
              element={
                <>
                  <Home />
                  <LocationDisplay />
                </>
              }
            />
          </Routes>
        </SchoolProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  api.schools.mockResolvedValue({
    schools: [
      { key: 'gmu', name: 'George Mason University', short: 'GMU', city: 'Fairfax, VA' },
      { key: 'unc', name: 'University of North Carolina at Chapel Hill', short: 'UNC', city: 'Chapel Hill, NC' },
    ],
  });
  api.departments.mockResolvedValue({
    school: 'gmu',
    departments: [{ code: 'CS', display: 'CS', name: 'Computer Science', courses: 1, withSyllabi: 1 }],
  });
  api.courses.mockResolvedValue({
    dept: 'CS',
    display: 'CS',
    name: 'Computer Science',
    courses: [{ code: 'CS310', display: 'CS 310', title: 'Data Structures', hasSyllabi: true }],
  });
  api.popularCourses.mockResolvedValue({ courses: [] });
  api.requestedCourses.mockResolvedValue({ requests: [] });
  api.course.mockResolvedValue({
    code: 'CS310',
    display: 'CS 310',
    title: 'Data Structures',
    credits: '3',
    offerings: [
      {
        termKey: '2024-3',
        termLabel: 'Fall 2024',
        section: '001',
        instructors: ['Russell, K'],
        fileId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
        summary: {
          summary: {
            overview: 'Lists, trees and hash tables.',
            topics: ['Linked lists'],
            tools: ['Java'],
            grading: [{ item: 'Projects', weight: '40%' }],
          },
          provider: 'Gemini',
          generatedAt: '2026-11-02T12:00:00Z',
        },
      },
    ],
  });
});

afterEach(() => {
  cleanup();
});

describe('Home landing state', () => {
  test('a first visit opens on GMU', async () => {
    renderHome('/');
    expect(await screen.findByRole('heading', { name: /Find a syllabus at George Mason University/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'I want a different school' })).toBeInTheDocument();
    expect(document.head.querySelector('link[rel="canonical"]').getAttribute('href')).toBe(`${window.location.origin}/`);
  });

  test('asks for the school, with no course preview and no catalog, when the site does not know the one in the address', async () => {
    renderHome('/?school=nowhere');
    expect(await screen.findByRole('heading', { name: 'Find a syllabus at your school' })).toBeInTheDocument();
    expect(screen.getByLabelText('Your school')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Browse George Mason University' })).toHaveAttribute('href', '/?school=gmu');
    // The landing is for every school, so it shows no GMU course.
    expect(screen.queryByTestId('landing-course-preview')).not.toBeInTheDocument();
    expect(api.course).not.toHaveBeenCalled();
    expect(screen.queryByText(/At a glance/)).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: /All .* courses/ })).not.toBeInTheDocument();
  });

  test('picking GMU shows only the search; the At a glance panel waits for a subject', async () => {
    renderHome('/?school=nowhere');
    fireEvent.click(await screen.findByRole('link', { name: 'Browse George Mason University' }));

    expect(await screen.findByRole('heading', { name: /Find a syllabus at George Mason University/ })).toBeInTheDocument();
    await waitFor(() => expect(localStorage.getItem('school')).toBe('gmu'));
    expect(screen.getByLabelText('Subject, course or professor at GMU')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'I want a different school' })).toBeInTheDocument();
    expect(screen.queryByText(/At a glance/)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /CS 310.*Data Structures/ })).not.toBeInTheDocument();
    expect(screen.queryByText('Try:')).not.toBeInTheDocument();
  });

  test('a picked subject shows At a glance and its courses; Change subject hides them and focuses the search', async () => {
    renderHome('/?school=gmu&dept=CS');

    expect(await screen.findByRole('heading', { name: 'At a glance: Computer Science' })).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: /CS 310.*Data Structures/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Search inside syllabi' })).toHaveAttribute('href', '/search');
    expect(screen.getByRole('link', { name: 'Help fill this department' })).toHaveAttribute(
      'href',
      '/?school=gmu&dept=CS&missing=1'
    );
    expect(screen.getByRole('link', { name: "Upload a syllabus that's missing" })).toHaveAttribute('href', '/upload');

    fireEvent.click(screen.getByRole('button', { name: 'Change subject' }));
    await vi.waitFor(() => expect(screen.queryByText(/At a glance/)).not.toBeInTheDocument());
    expect(screen.queryByRole('link', { name: /CS 310.*Data Structures/ })).not.toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByLabelText('Subject, course or professor at GMU'));
  });

  test('the landing school search tags schools that are not live yet as Coming soon', async () => {
    renderHome('/?school=nowhere');
    fireEvent.change(await screen.findByLabelText('Your school'), { target: { value: 'u' } });
    const unc = await screen.findByRole('option', { name: /University of North Carolina/ });
    expect(unc).toHaveTextContent('Coming soon');
    fireEvent.change(screen.getByLabelText('Your school'), { target: { value: 'mason' } });
    expect(await screen.findByRole('option', { name: /George Mason University/ })).not.toHaveTextContent('Coming soon');
  });

  test('a school that is not live yet says it is coming soon and invites an upload; GMU does not', async () => {
    renderHome('/?school=unc');
    expect(await screen.findByText('UNC is coming soon.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Upload it' })).toHaveAttribute('href', '/upload?school=unc');
    cleanup();
    renderHome('/?school=gmu');
    expect(await screen.findByRole('heading', { name: /Find a syllabus at George Mason University/ })).toBeInTheDocument();
    expect(screen.queryByText(/is coming soon/)).not.toBeInTheDocument();
  });

  test('choosing a different school hides the subject panel', async () => {
    renderHome('/?school=gmu&dept=CS');
    expect(await screen.findByRole('heading', { name: 'At a glance: Computer Science' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'I want a different school' }));
    await vi.waitFor(() => expect(screen.queryByText(/At a glance/)).not.toBeInTheDocument());
  });

  test('shows an error message when departments fail to load', async () => {
    api.departments.mockRejectedValue(new Error('Server error'));
    renderHome('/?school=gmu');
    expect(await screen.findByText("Couldn't load subjects. Refresh the page to try again.")).toBeInTheDocument();
  });

  test('canonicalizes default school (gmu) to "/" and other schools to lowercase "?school=..."', async () => {
    renderHome('/?school=gmu');
    await screen.findByRole('heading', { name: /Find a syllabus at George Mason University/ });
    expect(document.head.querySelector('link[rel="canonical"]').getAttribute('href')).toBe(`${window.location.origin}/`);

    cleanup();
    renderHome('/?school=unc');
    await screen.findByText('UNC is coming soon.');
    expect(document.head.querySelector('link[rel="canonical"]').getAttribute('href')).toBe(`${window.location.origin}/?school=unc`);
  });

  test('shows Courses students open most even with fewer than 3 courses, and Most requested syllabi linking to upload', async () => {
    api.popularCourses.mockResolvedValue({
      courses: [{ code: 'CS310', display: 'CS 310', title: 'Data Structures' }],
    });
    api.requestedCourses.mockResolvedValue({
      requests: [{ code: 'CS483', display: 'CS 483', title: 'Analysis of Algorithms', count: 4 }],
    });

    renderHome('/?school=gmu');
    expect(await screen.findByRole('heading', { name: 'Courses students open most' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /CS 310.*Data Structures/ })).toHaveAttribute('href', '/courses/CS310');
    expect(screen.getByRole('heading', { name: 'Most requested syllabi' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /CS 483.*Analysis of Algorithms.*4 requests/ })).toHaveAttribute(
      'href',
      '/upload?course=CS+483'
    );
  });

  test('level filter chips filter courses and keep ?level= in sync', async () => {
    api.courses.mockResolvedValue({
      dept: 'CS',
      display: 'CS',
      name: 'Computer Science',
      courses: [
        { code: 'CS112', display: 'CS 112', title: 'Intro Programming', hasSyllabi: true },
        { code: 'CS310', display: 'CS 310', title: 'Data Structures', hasSyllabi: true },
        { code: 'CS580', display: 'CS 580', title: 'Intro to AI', hasSyllabi: false },
      ],
    });

    renderHome('/?school=gmu&dept=CS');
    expect(await screen.findByRole('link', { name: /CS 112/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /CS 310/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /CS 580/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '300-400' }));
    expect(screen.queryByRole('link', { name: /CS 112/ })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /CS 310/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /CS 580/ })).not.toBeInTheDocument();
    expect(screen.getByTestId('location-search').textContent).toContain('level=300-400');

    fireEvent.click(screen.getByRole('button', { name: '300-400' }));
    expect(screen.getByRole('link', { name: /CS 112/ })).toBeInTheDocument();
    expect(screen.getByTestId('location-search').textContent).not.toContain('level=');
  });

  test('missing=1 shows shareable Missing syllabi view with upload links, club note, and Copy link button', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    api.courses.mockResolvedValue({
      dept: 'CS',
      display: 'CS',
      name: 'Computer Science',
      courses: [
        { code: 'CS310', display: 'CS 310', title: 'Data Structures', hasSyllabi: true },
        { code: 'CS483', display: 'CS 483', title: 'Analysis of Algorithms', hasSyllabi: false },
      ],
    });

    renderHome('/?school=gmu&dept=CS&missing=1');
    expect(await screen.findByRole('heading', { name: 'Missing syllabi in Computer Science' })).toBeInTheDocument();
    expect(screen.getByText(/Share this page with your major's club/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /CS 310/ })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /CS 483.*Analysis of Algorithms/ })).toHaveAttribute(
      'href',
      '/upload?course=CS+483'
    );

    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    expect(writeText).toHaveBeenCalledWith(window.location.href);
    expect(await screen.findByRole('button', { name: 'Link copied' })).toBeInTheDocument();
  });

  test('shows latest term on Home course cards that have syllabi and omits it when none or only unknown', async () => {
    api.courses.mockResolvedValue({
      dept: 'CS',
      display: 'CS',
      name: 'Computer Science',
      courses: [
        { code: 'CS310', display: 'CS 310', title: 'Data Structures', hasSyllabi: true, latestTermKey: '2026-3', latestTermLabel: 'Fall 2026' },
        { code: 'CS211', display: 'CS 211', title: 'Object-Oriented Programming', hasSyllabi: true, latestTermKey: '0000-0' },
        { code: 'CS262', display: 'CS 262', title: 'Low-Level Programming', hasSyllabi: true, latestTermKey: '0000-0', latestTermLabel: 'Unknown term' },
        { code: 'CS112', display: 'CS 112', title: 'Intro to Computer Programming', hasSyllabi: false },
      ],
    });
    renderHome('/?school=gmu&dept=CS');
    expect(await screen.findByText('Latest: Fall 2026')).toBeInTheDocument();
    expect(screen.getAllByText(/^Latest:/)).toHaveLength(1);
    expect(screen.queryByText(/undefined 0000|Unknown term/)).not.toBeInTheDocument();
    expect(screen.getByText('No syllabi yet')).toBeInTheDocument();
  });
});

test('the course count is announced to screen readers when filters change', async () => {
  renderHome('/?school=gmu&dept=CS');
  fireEvent.change(await screen.findByLabelText(/Filter courses/), { target: { value: '310' } });
  const count = await screen.findByText(/showing 1 course/);
  expect(count).toHaveAttribute('role', 'status');
});

test('opening another subject clears the course filter', async () => {
  api.departments.mockResolvedValue({
    school: 'gmu',
    departments: [
      { code: 'CS', display: 'CS', name: 'Computer Science', courses: 1, withSyllabi: 1 },
      { code: 'SWE', display: 'SWE', name: 'Software Engineering', courses: 1, withSyllabi: 1 },
    ],
  });
  api.courses.mockImplementation(async (dept) =>
    dept === 'SWE'
      ? { dept, display: dept, name: 'Software Engineering', courses: [{ code: 'SWE432', display: 'SWE 432', title: 'Web', hasSyllabi: true }] }
      : { dept, display: dept, name: 'Computer Science', courses: [{ code: 'CS310', display: 'CS 310', title: 'Data Structures', hasSyllabi: true }] }
  );
  renderHome('/?school=gmu&dept=CS');
  fireEvent.change(await screen.findByLabelText(/Filter courses/), { target: { value: '310' } });
  fireEvent.click(screen.getByRole('button', { name: 'Change subject' }));
  fireEvent.click(await screen.findByRole('link', { name: /Software Engineering/ }));
  await screen.findAllByText('SWE 432');
  expect(screen.getByLabelText(/Filter courses/)).toHaveValue('');
  expect(screen.queryByText(/match “310”|match "310"/)).not.toBeInTheDocument();
});
