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
