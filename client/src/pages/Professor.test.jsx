import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import Professor from './Professor';
import { SchoolProvider } from '../components/School';
import { api } from '../api';

globalThis.React = React;

vi.mock('../api', () => ({
  api: {
    schools: vi.fn().mockResolvedValue({
      schools: [{ key: 'gmu', name: 'George Mason University', short: 'GMU', city: 'Fairfax, VA' }],
    }),
    professor: vi.fn(),
  },
  syllabusUrl: (id) => `/api/syllabi/${id}`,
}));

beforeEach(() => {
  localStorage.setItem('school', 'gmu');
  vi.clearAllMocks();
  api.schools.mockResolvedValue({
    schools: [{ key: 'gmu', name: 'George Mason University', short: 'GMU', city: 'Fairfax, VA' }],
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test('Professor page renders Share button and copies link when Web Share is unavailable', async () => {
  Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

  api.professor.mockResolvedValue({
    school: 'gmu',
    professor: {
      name: 'Ada Lovelace',
      slug: 'lovelace-ada',
      courses: ['CS310'],
      offerings: [
        {
          id: 'TERM#2026-3#SEC#001#a',
          termKey: '2026-3',
          termLabel: 'Fall 2026',
          code: 'CS310',
          display: 'CS 310',
          title: 'Data Structures',
          section: '001',
          fileId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
          coInstructors: [],
        },
      ],
    },
  });

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/professors/lovelace-ada']}>
        <SchoolProvider>
          <Routes>
            <Route path="/professors/:slug" element={<Professor />} />
          </Routes>
        </SchoolProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );

  expect(await screen.findByRole('heading', { name: 'Ada Lovelace' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Share' }));
  await vi.waitFor(() => {
    expect(writeText).toHaveBeenCalledWith(window.location.href);
  });
  expect(await screen.findByText('Link copied')).toBeInTheDocument();
});

test('only a professor the API says is missing is kept out of search engines', async () => {
  const robots = () => document.head.querySelector('meta[name="robots"]')?.content;
  const open = () =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/professors/nobody?school=gmu']}>
          <SchoolProvider>
            <Routes>
              <Route path="/professors/:slug" element={<Professor />} />
            </Routes>
          </SchoolProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );
  api.professor.mockRejectedValue(Object.assign(new Error('No professor found.'), { status: 404 }));
  open();
  await screen.findByText('No professor found.');
  expect(robots()).toBe('noindex');
});
