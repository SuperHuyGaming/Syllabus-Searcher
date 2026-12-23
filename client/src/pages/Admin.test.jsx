import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import Admin, { passedAllChecks } from './Admin';
import { SchoolProvider } from '../components/School';
import { api } from '../api';
import { supabase } from '../supabase';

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
    adminCoverage: vi.fn(),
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

function renderAdmin(staleTime = 0) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime } } });
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <SchoolProvider>
            <Admin />
          </SchoolProvider>
        </MemoryRouter>
      </QueryClientProvider>
    ),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  supabase.auth.getSession.mockResolvedValue({
    data: { session: { access_token: 't', user: { email: 'admin@gmu.edu' } } },
  });
  supabase.auth.onAuthStateChange.mockImplementation(() => ({ data: { subscription: { unsubscribe: vi.fn() } } }));
  supabase.auth.signOut.mockResolvedValue({});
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

  test('renders unknown terms as Unknown term and keeps them last in the term dropdown', async () => {
    api.pendingUploads.mockResolvedValue({
      uploads: [{ ...makeUpload('u1', 'CS310'), term_key: 'unknown' }],
    });
    renderAdmin();
    expect(await screen.findByText(/Student entered: CS 310 · Unknown term · Section 001/)).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Term' }));
    const options = (await screen.findAllByRole('option')).map((o) => o.textContent);
    expect(options.at(-1)).toBe('Unknown term');
  });
});

describe('Admin session isolation on sign-out and user switch', () => {
  const FIVE_MINUTES = 5 * 60 * 1000;
  const adminSession = { access_token: 'admin-token', user: { id: 'u-admin', email: 'admin@gmu.edu' } };
  const studentSession = { access_token: 'student-token', user: { id: 'u-student', email: 'student@gmu.edu' } };

  function mockAuth(initialSession = adminSession) {
    let listener = null;
    supabase.auth.getSession.mockResolvedValue({ data: { session: initialSession } });
    supabase.auth.onAuthStateChange.mockImplementation((cb) => {
      listener = cb;
      return { data: { subscription: { unsubscribe: vi.fn() } } };
    });
    supabase.auth.signOut.mockImplementation(async () => {
      listener?.('SIGNED_OUT', null);
    });
    return {
      emit: (event, session) => act(() => listener?.(event, session)),
    };
  }

  test('signing out clears cached admin queries so a later non-admin never sees the previous admin data', async () => {
    const auth = mockAuth(adminSession);
    const forbidden = Object.assign(new Error('Forbidden'), { status: 403 });
    api.pendingUploads.mockImplementation(async (token) => {
      if (token === 'admin-token') return { uploads: [makeUpload('u1', 'CS310')] };
      throw forbidden;
    });
    api.adminCoverage.mockImplementation(async (token) => {
      if (token === 'admin-token') {
        return {
          school: 'gmu',
          coverage: {
            school: 'gmu',
            computedAt: '2026-12-01T00:00:00Z',
            totals: { courses: 10, withSyllabi: 5, withoutSyllabi: 5 },
            departments: [{ dept: 'CS', courses: 10, withSyllabi: 5, withoutSyllabi: 5, missingCourses: ['CS 499'] }],
          },
          hints: [{ code: 'CS 499', host: 'studocu.com', title: 'Secret admin hint' }],
        };
      }
      throw forbidden;
    });

    renderAdmin(FIVE_MINUTES);
    expect(await screen.findByText(/Student entered: CS 310/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Coverage' }));
    expect(await screen.findByText('1 online hint')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('heading', { name: 'Admin sign-in' })).toBeInTheDocument();

    auth.emit('SIGNED_IN', studentSession);
    expect(await screen.findByText('Forbidden')).toBeInTheDocument();
    expect(screen.queryByText(/Student entered: CS 310/)).not.toBeInTheDocument();
    expect(api.pendingUploads).toHaveBeenCalledWith('student-token');

    fireEvent.click(screen.getByRole('tab', { name: 'Coverage' }));
    expect(await screen.findByText('Forbidden')).toBeInTheDocument();
    expect(screen.queryByText('1 online hint')).not.toBeInTheDocument();
    expect(api.adminCoverage).toHaveBeenCalledWith('student-token', 'gmu');
  });

  test('switching users in another tab clears previous data and late-finishing requests do not bring it back', async () => {
    const auth = mockAuth(adminSession);
    let resolveAdminUploads;
    const forbidden = Object.assign(new Error('Forbidden'), { status: 403 });
    api.pendingUploads.mockImplementation((token) => {
      if (token === 'admin-token') {
        return new Promise((resolve) => {
          resolveAdminUploads = resolve;
        });
      }
      return Promise.reject(forbidden);
    });

    renderAdmin(FIVE_MINUTES);
    await waitFor(() => expect(api.pendingUploads).toHaveBeenCalledWith('admin-token'));

    // Another tab switches directly to a different user while the first request is still in flight.
    auth.emit('SIGNED_IN', studentSession);
    expect(await screen.findByText('Forbidden')).toBeInTheDocument();

    // The first user's slow request finally finishes: it must not bring back their uploads.
    await act(async () => {
      resolveAdminUploads({ uploads: [makeUpload('u1', 'CS310')] });
    });
    expect(screen.queryByText(/Student entered: CS 310/)).not.toBeInTheDocument();
    expect(screen.getByText('Forbidden')).toBeInTheDocument();
  });

  test('a late-finishing request from before sign-out does not repopulate a later sign-in', async () => {
    const auth = mockAuth(adminSession);
    let resolveFirst;
    let calls = 0;
    api.pendingUploads.mockImplementation(() => {
      calls += 1;
      if (calls === 1) {
        return new Promise((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve({ uploads: [] });
    });

    renderAdmin(FIVE_MINUTES);
    await waitFor(() => expect(calls).toBe(1));

    // Sign out from another tab while request #1 is still in flight.
    auth.emit('SIGNED_OUT', null);
    expect(await screen.findByRole('heading', { name: 'Admin sign-in' })).toBeInTheDocument();

    // Sign back in (e.g. same account in a fresh session) and load empty queue.
    auth.emit('SIGNED_IN', { ...adminSession, access_token: 'admin-token-2' });
    expect(await screen.findByText('Nothing to review.')).toBeInTheDocument();

    // Request #1 finishes late: it must not overwrite the new session.
    await act(async () => {
      resolveFirst({ uploads: [makeUpload('stale', 'CS310')] });
    });
    expect(screen.queryByText(/Student entered: CS 310/)).not.toBeInTheDocument();
    expect(screen.getByText('Nothing to review.')).toBeInTheDocument();
  });
});
