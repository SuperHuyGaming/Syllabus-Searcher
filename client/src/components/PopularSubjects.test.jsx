import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';
import PopularSubjects from './PopularSubjects';
import { api } from '../api';

globalThis.React = React;

vi.mock('../api', () => ({ api: { popularCourses: vi.fn(), requestedCourses: vi.fn() } }));

afterEach(cleanup);

const later = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};
const headings = () => screen.queryAllByRole('heading').map((h) => h.textContent);

test('a list only appears once the ones above it have loaded or failed, so nothing is pushed down', async () => {
  const popular = later();
  const requested = later();
  api.popularCourses.mockReturnValue(popular.promise);
  api.requestedCourses.mockReturnValue(requested.promise);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <PopularSubjects school={{ key: 'gmu' }} departments={[{ code: 'CS', display: 'CS', name: 'Computer Science', courses: 3, withSyllabi: 2 }]} />
      </MemoryRouter>
    </QueryClientProvider>
  );
  expect(headings()).toEqual([]);

  popular.resolve({ courses: [{ code: 'CS310', display: 'CS 310', title: 'Data Structures' }] });
  await screen.findByText('Courses students open most');
  expect(headings()).toEqual(['Courses students open most']);

  requested.reject(new Error('down'));
  await screen.findByText('Subjects with the most syllabi');
  expect(headings()).toEqual(['Courses students open most', 'Subjects with the most syllabi']);
});
