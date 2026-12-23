import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { SchoolProvider, useSchool } from './School';

globalThis.React = React;

vi.mock('../api', () => ({
  api: {
    schools: vi.fn().mockResolvedValue({
      schools: [
        { key: 'gmu', name: 'George Mason University', short: 'GMU' },
        { key: 'unc', name: 'UNC', short: 'UNC' },
      ],
    }),
  },
}));

beforeEach(() => localStorage.clear());
afterEach(cleanup);

function Shown() {
  const { school } = useSchool();
  return <p>{school ? school.key : 'none'}</p>;
}

function schoolAt(address, picked) {
  if (picked) localStorage.setItem('school', picked);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[address]}>
        <SchoolProvider>
          <Shown />
        </SchoolProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

// Links leave the school out when it is GMU, and Google and shared links bring people straight to them.
test.each([
  '/professors/russell-k',
  '/',
  '/search',
  '/search?q=python',
  '/professors',
  '/search?course=CS310',
  '/topics/Python',
])('a first visit to %s opens it for GMU', async (address) => {
  schoolAt(address);
  expect(await screen.findByText('gmu')).toBeInTheDocument();
});

test.each(['/upload', '/professors?school=nowhere'])('a first visit to %s assumes no school', async (address) => {
  schoolAt(address);
  expect(await screen.findByText('none')).toBeInTheDocument();
});

test('starting on GMU is not remembered as a choice, so the upload page still asks', async () => {
  schoolAt('/');
  expect(await screen.findByText('gmu')).toBeInTheDocument();
  expect(localStorage.getItem('school')).toBeNull();
});

test.each(['/professors/russell-k', '/topics/Python'])('%s is GMU even after browsing another school', async (address) => {
  schoolAt(address, 'unc');
  expect(await screen.findByText('gmu')).toBeInTheDocument();
});

test.each(['/', '/professors', '/search?q=python', '/professors/smith-a?school=unc', '/topics/Python?school=unc'])('%s stays at the school picked before', async (address) => {
  schoolAt(address, 'unc');
  expect(await screen.findByText('unc')).toBeInTheDocument();
});

test.each([
  ['/courses/CS%2', 'gmu'],
  ['/courses/%E0%A4%A', 'gmu'],
  ['/courses/unc:COMP%2', 'unc'],
])('malformed course link %s does not throw and resolves school %s', async (address, expected) => {
  schoolAt(address);
  expect(await screen.findByText(expected)).toBeInTheDocument();
});
