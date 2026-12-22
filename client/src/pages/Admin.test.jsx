import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import Admin, { passedAllChecks } from './Admin';
import { SchoolProvider } from '../components/School';
import { api } from '../api';

globalThis.React = React;

vi.mock('../supabase', () => ({
  supabase: {
    auth: {
      getSession: vi.fn().mockResolvedValue({
        data: { session: { access_token: 't', user: { email: 'admin@gmu.edu' } } },
      }),
      onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
      signOut: vi.fn(),
    },
  },
}));

vi.mock('../api', () => ({
  api: {
    schools: vi.fn().mockResolvedValue({
      schools: [{ key: 'gmu', name: 'George Mason University', short: 'GMU', city: 'Fairfax, VA' }],
    }),
    findCourses: vi.fn().mockResolvedValue({ courses: [] }),
    professorNames: vi.fn().mockResolvedValue({ professors: [] }),
    pendingUploads: vi.fn(),
    approve: vi.fn(),
    reject: vi.fn(),
    regenerateSummary: vi.fn().mockResolvedValue({}),
  },
  syllabusUrl: (id) => `/api/syllabi/${id}`,
}));

function makeUpload(id, course, { fileStatus = 'clean', scan = 'clean', aiVerdict = 'legit', aiUnavailable = false } = {}) {
  return {
    id,
    course_code: course,
    term_key: '2026-3',
    section: '001',
    instructor: 'Russell, K',
    file_size: 2048,
    created_at: '2026-11-01T18:00:00Z',
    detected: {
      fileCheck: { status: fileStatus, pages: 2 },
      virusScan: { status: scan },
      ai: aiUnavailable ? { unavailable: 'Quota exceeded' } : { verdict: aiVerdict, reasons: ['Looks like a syllabus'] },
    },
  };
}

function renderAdmin() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <SchoolProvider>
          <Admin />
        </SchoolProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(cleanup);

describe('Admin speed: keyboard shortcuts and bulk approve', () => {
  test('passedAllChecks requires clean file check and legit AI verdict', () => {
    expect(passedAllChecks(makeUpload('1', 'CS310'))).toBe(true);
    expect(passedAllChecks(makeUpload('2', 'CS310', { fileStatus: 'stripped' }))).toBe(false);
    expect(passedAllChecks(makeUpload('3', 'CS310', { aiVerdict: 'review' }))).toBe(false);
    expect(passedAllChecks(makeUpload('4', 'CS310', { aiUnavailable: true }))).toBe(false);
    for (const scan of ['not-scanned', 'error', 'infected']) expect(passedAllChecks(makeUpload('5', 'CS310', { scan }))).toBe(false);
  });

  test('J/K/? navigate and Ctrl+Enter approves, no single key approves or rejects, typing in inputs is ignored', async () => {
    api.pendingUploads.mockResolvedValue({
      uploads: [
        makeUpload('u1', 'CS310'),
        makeUpload('u2', 'CS483', { aiVerdict: 'review' }),
      ],
    });
    api.approve.mockResolvedValue({ id: 'u1', file_id: 'f1', course_code: 'CS310' });
    api.reject.mockResolvedValue({ id: 'u2', status: 'rejected' });

    renderAdmin();
    await screen.findByText(/Student entered: CS 310/);

    const cards = () => document.querySelectorAll('[data-selected]');
    expect(cards()[0]).toHaveAttribute('data-selected', 'true');
    expect(cards()[1]).toHaveAttribute('data-selected', 'false');

    // Typing in an input must not trigger shortcuts
    const sectionInputs = screen.getAllByLabelText('Section');
    fireEvent.keyDown(sectionInputs[0], { key: 'j' });
    expect(cards()[0]).toHaveAttribute('data-selected', 'true');

    // J moves down to second card, K moves back up
    fireEvent.keyDown(window, { key: 'j' });
    expect(cards()[1]).toHaveAttribute('data-selected', 'true');
    fireEvent.keyDown(window, { key: 'k' });
    expect(cards()[0]).toHaveAttribute('data-selected', 'true');

    // ? opens help dialog
    fireEvent.keyDown(window, { key: '?' });
    expect(await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: '?' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).not.toBeInTheDocument());

    // A alone does nothing: approving publishes the upload, so it takes two keys
    fireEvent.keyDown(window, { key: 'a' });
    fireEvent.keyDown(window, { key: 'Enter' });
    fireEvent.keyDown(sectionInputs[0], { key: 'Enter', ctrlKey: true });
    await Promise.resolve();
    expect(api.approve).not.toHaveBeenCalled();

    // Ctrl+Enter approves selected card (u1), even with another button focused
    expect(fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true })).toBe(false);
    await waitFor(() => expect(api.approve).toHaveBeenCalledWith('u1', expect.objectContaining({ course: 'CS 310' }), 't'));

    // R does nothing: rejecting needs the button, never a single key
    fireEvent.keyDown(window, { key: 'j' });
    fireEvent.keyDown(window, { key: 'r' });
    expect(api.reject).not.toHaveBeenCalled();
  });

  test('Approve all that passed checks confirms count and approves only eligible uploads', async () => {
    api.pendingUploads.mockResolvedValue({
      uploads: [
        makeUpload('u1', 'CS310'),
        makeUpload('u2', 'CS483', { aiVerdict: 'review' }),
        makeUpload('u3', 'CS211'),
      ],
    });
    api.approve.mockResolvedValue({ file_id: 'f1', course_code: 'CS310' });

    renderAdmin();
    const bulkBtn = await screen.findByRole('button', { name: 'Approve all that passed checks (2)' });
    fireEvent.click(bulkBtn);

    const dialog = await screen.findByRole('dialog', { name: 'Approve 2 uploads?' });
    expect(dialog).toHaveTextContent('2 pending uploads passed both the file check and the AI check (CS 310, CS 211)');

    fireEvent.click(screen.getByRole('button', { name: 'Approve 2' }));
    await waitFor(() => expect(api.approve).toHaveBeenCalledTimes(2));
    expect(api.approve).toHaveBeenCalledWith('u1', expect.objectContaining({ course: 'CS 310' }), 't');
    expect(api.approve).toHaveBeenCalledWith('u3', expect.objectContaining({ course: 'CS 211' }), 't');
  });
});
