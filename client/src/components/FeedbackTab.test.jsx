import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';
import FeedbackTab from './FeedbackTab';
import { api } from '../api';

globalThis.React = React;

vi.mock('../api', () => ({
  api: { adminFeedback: vi.fn(), resolveReport: vi.fn() },
}));

afterEach(cleanup);

function renderTab() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <FeedbackTab token="t" />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

test('lists reports with their school, term and section, resolves them, and ranks requests', async () => {
  api.adminFeedback
    .mockResolvedValueOnce({
      openReports: 1,
      reports: [{
        id: 'aaaaaaaaaaaaaaaaaaaaaaaa', code: 'gatech:CS1301', offeringId: 'TERM#2027-1#SEC#A#x', reason: 'not-a-syllabus',
        note: 'Wrong file', createdAt: '2026-12-04T10:00:00Z',
      }],
      requests: [{ code: 'CS310', count: 4, lastAt: '2026-12-04T10:00:00Z' }],
    })
    .mockResolvedValue({ openReports: 0, reports: [], requests: [] });
  api.resolveReport.mockResolvedValue({ ok: true });
  renderTab();

  expect(await screen.findByText(/GATECH CS 1301/)).toBeInTheDocument();
  expect(screen.getByText(/Spring 2027, section A/)).toBeInTheDocument();
  expect(screen.getByText(/This isn’t a syllabus/)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'CS 310' })).toBeInTheDocument();
  expect(screen.getByText(/4 requests/)).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Mark the GATECH CS 1301 report resolved' }));
  await waitFor(() => expect(api.resolveReport).toHaveBeenCalledWith('aaaaaaaaaaaaaaaaaaaaaaaa', 't'));
  expect(await screen.findByText('No open reports.')).toBeInTheDocument();
});

test('renders a site-bug report with page link, screen size, note, email, and resolve button', async () => {
  api.adminFeedback
    .mockResolvedValueOnce({
      openReports: 1,
      reports: [{
        id: 'bbbbbbbbbbbbbbbbbbbbbbbb',
        code: '',
        reason: 'site-bug',
        page: '/courses/CS310?term=2024-3',
        device: { width: 1440, height: 900, ua: 'Mozilla/5.0' },
        note: 'Filter dropdown overlaps the header on scroll.',
        email: 'student@gmu.edu',
        createdAt: '2026-12-04T10:00:00Z',
      }],
      requests: [],
    })
    .mockResolvedValue({ openReports: 0, reports: [], requests: [] });
  api.resolveReport.mockResolvedValue({ ok: true });
  renderTab();

  expect(await screen.findByText(/Site bug/)).toBeInTheDocument();
  const pageLink = screen.getByRole('link', { name: '/courses/CS310?term=2024-3' });
  expect(pageLink).toHaveAttribute('href', '/courses/CS310?term=2024-3');
  expect(screen.getByText('Filter dropdown overlaps the header on scroll.')).toBeInTheDocument();
  expect(screen.getByText(/1440×900/)).toBeInTheDocument();
  expect(screen.getByText(/Reply to student@gmu\.edu/)).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Mark the Site bug report resolved' }));
  await waitFor(() => expect(api.resolveReport).toHaveBeenCalledWith('bbbbbbbbbbbbbbbbbbbbbbbb', 't'));
  expect(await screen.findByText('No open reports.')).toBeInTheDocument();
});

test('lists broken links with course, URL, and status', async () => {
  api.adminFeedback.mockResolvedValue({
    openReports: 0,
    reports: [],
    requests: [],
    brokenLinks: [
      {
        code: 'CS310',
        url: 'https://chss.gmu.edu/dead.pdf',
        status: 404,
        failures: 3,
        checkedAt: '2026-12-08T10:00:00Z',
      },
    ],
  });
  renderTab();

  expect(await screen.findByText('Broken links (1)')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'CS 310' })).toHaveAttribute('href', '/courses/CS310');
  expect(screen.getByText(/HTTP 404/)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'https://chss.gmu.edu/dead.pdf' })).toHaveAttribute(
    'href',
    'https://chss.gmu.edu/dead.pdf'
  );
  expect(screen.getByText(/3 consecutive failures/)).toBeInTheDocument();
});

test('labels unknown-term offering reports as Unknown term', async () => {
  api.adminFeedback.mockResolvedValue({
    openReports: 1,
    reports: [{
      id: 'cccccccccccccccccccccccc',
      code: 'CS310',
      offeringId: 'TERM#0000-0#SEC#001#x',
      reason: 'wrong-course',
      note: 'Missing semester',
      createdAt: '2026-12-04T10:00:00Z',
    }],
    requests: [],
  });
  renderTab();
  expect(await screen.findByText(/Unknown term, section 001/)).toBeInTheDocument();
  expect(screen.queryByText(/undefined 0000/)).not.toBeInTheDocument();
});
