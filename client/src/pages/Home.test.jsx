import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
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
  },
  syllabusUrl: (id) => `/api/syllabi/${id}`,
}));

function renderHome(initialEntry = '/') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <SchoolProvider>
          <Routes>
            <Route path="/" element={<Home />} />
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
  test('renders the focused landing with "Your school" field, no course preview, and no catalog when no school is selected', async () => {
    renderHome('/');
    expect(screen.getByRole('heading', { name: 'Find a syllabus at your school' })).toBeInTheDocument();
    expect(screen.getByLabelText('Your school')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Browse George Mason University' })).toBeInTheDocument();
    // The landing is for every school, so it shows no GMU course.
    expect(screen.queryByTestId('landing-course-preview')).not.toBeInTheDocument();
    expect(api.course).not.toHaveBeenCalled();
    expect(screen.queryByText(/At a glance/)).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: /All .* courses/ })).not.toBeInTheDocument();
  });

  test('picking GMU shows only the search; the At a glance panel waits for a subject', async () => {
    renderHome('/');
    fireEvent.click(screen.getByRole('button', { name: 'Browse George Mason University' }));

    expect(localStorage.getItem('school')).toBe('gmu');
    expect(await screen.findByRole('heading', { name: /Find a syllabus at George Mason University/ })).toBeInTheDocument();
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
    expect(screen.queryByRole('link', { name: 'Search inside syllabi' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: "Upload a syllabus that's missing" })).toHaveAttribute('href', '/upload');

    fireEvent.click(screen.getByRole('button', { name: 'Change subject' }));
    await vi.waitFor(() => expect(screen.queryByText(/At a glance/)).not.toBeInTheDocument());
    expect(screen.queryByRole('link', { name: /CS 310.*Data Structures/ })).not.toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByLabelText('Subject, course or professor at GMU'));
  });

  test('the landing school search tags schools that are not live yet as Coming soon', async () => {
    renderHome('/');
    fireEvent.change(screen.getByLabelText('Your school'), { target: { value: 'u' } });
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

  test('shows latest term on Home course cards that have syllabi and omits it when none', async () => {
    api.courses.mockResolvedValue({
      dept: 'CS',
      display: 'CS',
      name: 'Computer Science',
      courses: [
        { code: 'CS310', display: 'CS 310', title: 'Data Structures', hasSyllabi: true, latestTermKey: '2026-3', latestTermLabel: 'Fall 2026' },
        { code: 'CS112', display: 'CS 112', title: 'Intro to Computer Programming', hasSyllabi: false },
      ],
    });
    renderHome('/?school=gmu&dept=CS');
    expect(await screen.findByText('Latest: Fall 2026')).toBeInTheDocument();
    expect(screen.getByText('No syllabi yet')).toBeInTheDocument();
  });
});
