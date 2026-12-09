import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import Upload from './Upload';
import { SchoolProvider } from '../components/School';
import { api } from '../api';
import { recentTerms } from '../lib/terms';

globalThis.React = React;

vi.mock('../api', () => ({
  api: {
    schools: vi.fn(),
    departments: vi.fn(),
    courses: vi.fn(),
    course: vi.fn(),
    requestedCourses: vi.fn(),
    detectUpload: vi.fn(),
    upload: vi.fn(),
  },
}));

function renderUpload(initialEntry = '/upload') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <SchoolProvider>
          <Routes>
            <Route path="/upload" element={<Upload />} />
          </Routes>
        </SchoolProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('school', 'gmu');
  vi.clearAllMocks();
  api.schools.mockResolvedValue({
    schools: [{ key: 'gmu', name: 'George Mason University', short: 'GMU', city: 'Fairfax, VA' }],
  });
  api.departments.mockResolvedValue({
    departments: [{ code: 'CS', display: 'CS', name: 'Computer Science' }],
  });
  api.courses.mockResolvedValue({
    courses: [{ code: 'CS310', display: 'CS 310', title: 'Data Structures' }],
  });
  api.course.mockResolvedValue({ code: 'CS310', offerings: [] });
  api.requestedCourses.mockResolvedValue({
    school: 'gmu',
    requests: [{ code: 'CS483', display: 'CS 483', title: 'Analysis of Algorithms', count: 5 }],
  });
});

afterEach(() => {
  cleanup();
});

describe('Upload page drop-first detection', () => {
  test('prefills fields after picking a file and shows check banner', async () => {
    const firstTerm = recentTerms()[0].label;
    api.detectUpload.mockResolvedValue({
      course: 'CS 310',
      term: firstTerm,
      section: 'DL1',
      instructor: 'Ada Lovelace',
      confidence: 'high',
    });

    renderUpload();
    const input = await screen.findByTestId('syllabus-file-input');
    const file = new File(['%PDF-1.7 fake'], 'cs310.pdf', { type: 'application/pdf' });
    fireEvent.change(input, { target: { files: [file] } });

    expect(await screen.findByText('We filled these in from your file — check them')).toBeInTheDocument();
    expect(screen.getByLabelText(/Course code/i)).toHaveValue('CS 310');
    expect(screen.getByLabelText(/Section/i)).toHaveValue('DL1');
    expect(screen.getByLabelText(/Professor/i)).toHaveValue('Ada Lovelace');
  });

  test('shows Most requested syllabi linking to /upload?course=', async () => {
    renderUpload();
    expect(await screen.findByRole('heading', { name: 'Most requested syllabi' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /CS 483.*Analysis of Algorithms.*5 requests/ })).toHaveAttribute(
      'href',
      '/upload?course=CS+483'
    );
  });

  test('keeps manual path working when detection fails', async () => {
    api.detectUpload.mockRejectedValue(new Error('Service unavailable'));
    api.upload.mockResolvedValue({ id: 'u1', status: 'pending' });

    renderUpload('/upload?course=CS+310');
    const input = await screen.findByTestId('syllabus-file-input');
    const file = new File(['%PDF-1.7 fake'], 'syllabus.pdf', { type: 'application/pdf' });
    fireEvent.change(input, { target: { files: [file] } });

    expect(await screen.findByText(/fill them in below/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Course code/i)).toHaveValue('CS 310');

    fireEvent.change(screen.getByLabelText(/Section/i), { target: { value: '002' } });
    fireEvent.change(screen.getByLabelText(/Professor/i), { target: { value: 'Hopper, Grace' } });
    fireEvent.click(screen.getByRole('button', { name: /Submit for review/i }));

    await waitFor(() => {
      expect(api.upload).toHaveBeenCalled();
      expect(api.upload.mock.calls[0][0]).toEqual(
        expect.objectContaining({
          course: 'CS 310',
          section: '002',
          instructor: 'Hopper, Grace',
          file,
        })
      );
    });
  });

  test('does not overwrite user-touched fields on a second file pick, while updating untouched ones', async () => {
    const firstTerm = recentTerms()[0].label;
    api.detectUpload
      .mockResolvedValueOnce({
        course: 'CS 310',
        term: firstTerm,
        section: '001',
        instructor: 'Ada Lovelace',
        confidence: 'high',
      })
      .mockResolvedValueOnce({
        course: 'CS 211',
        term: firstTerm,
        section: '002',
        instructor: 'Grace Hopper',
        confidence: 'high',
      });

    renderUpload();
    const input = await screen.findByTestId('syllabus-file-input');
    const file1 = new File(['%PDF-1.7 one'], 'cs310.pdf', { type: 'application/pdf' });
    fireEvent.change(input, { target: { files: [file1] } });

    expect(await screen.findByText('We filled these in from your file — check them')).toBeInTheDocument();
    expect(screen.getByLabelText(/Section/i)).toHaveValue('001');
    expect(screen.getByLabelText(/Professor/i)).toHaveValue('Ada Lovelace');

    // User edits Section; leaves Professor untouched.
    fireEvent.change(screen.getByLabelText(/Section/i), { target: { value: 'DL9' } });

    const file2 = new File(['%PDF-1.7 two'], 'cs211.pdf', { type: 'application/pdf' });
    fireEvent.change(input, { target: { files: [file2] } });

    await waitFor(() => {
      expect(screen.getByLabelText(/Professor/i)).toHaveValue('Grace Hopper');
    });
    expect(screen.getByLabelText(/Section/i)).toHaveValue('DL9');
  });

  test('shows rate-limit message on 429 instead of generic fallback', async () => {
    const err = new Error('Too many files checked. Try again in an hour.');
    err.status = 429;
    api.detectUpload.mockRejectedValueOnce(err);

    renderUpload();
    const input = await screen.findByTestId('syllabus-file-input');
    const file = new File(['%PDF-1.7 fake'], 'syllabus.pdf', { type: 'application/pdf' });
    fireEvent.change(input, { target: { files: [file] } });

    expect(await screen.findByText('Too many files checked — fill in the details yourself')).toBeInTheDocument();
    expect(screen.queryByText(/fill them in below/i)).not.toBeInTheDocument();
  });

  test('ignores stale detection response after a subsequent invalid file pick', async () => {
    let resolveFirst;
    api.detectUpload.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve;
        })
    );

    renderUpload();
    const input = await screen.findByTestId('syllabus-file-input');
    const valid = new File(['%PDF-1.7 fake'], 'cs310.pdf', { type: 'application/pdf' });
    fireEvent.change(input, { target: { files: [valid] } });

    const bad = new File(['hello'], 'notes.txt', { type: 'text/plain' });
    fireEvent.change(input, { target: { files: [bad] } });
    expect(await screen.findByText('Choose a PDF or HTML file.')).toBeInTheDocument();

    resolveFirst({
      course: 'CS 310',
      term: recentTerms()[0].label,
      section: '001',
      instructor: 'Ada Lovelace',
      confidence: 'high',
    });

    await waitFor(() => {
      expect(screen.getByLabelText(/Section/i)).toHaveValue('');
    });
    expect(screen.queryByText('We filled these in from your file — check them')).not.toBeInTheDocument();
  });
});
