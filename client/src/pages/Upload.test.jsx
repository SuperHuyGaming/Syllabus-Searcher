import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import Upload from './Upload';
import { SchoolProvider } from '../components/School';
import { api } from '../api';
import { currentTerm } from '../lib/terms';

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
    const firstTerm = currentTerm().label;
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
    const firstTerm = currentTerm().label;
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
      term: currentTerm().label,
      section: '001',
      instructor: 'Ada Lovelace',
      confidence: 'high',
    });

    await waitFor(() => {
      expect(screen.getByLabelText(/Section/i)).toHaveValue('');
    });
    expect(screen.queryByText('We filled these in from your file — check them')).not.toBeInTheDocument();
  });

  test('adds and selects a valid older or upcoming detected term not in the default list', async () => {
    api.detectUpload.mockResolvedValue({
      course: 'CS 310',
      term: 'Spring 2022',
      section: '001',
      instructor: 'Russell, K',
      confidence: 'high',
    });
    api.upload.mockResolvedValue({ id: 'u2', status: 'pending' });

    renderUpload();
    const input = await screen.findByTestId('syllabus-file-input');
    const file = new File(['%PDF-1.7 old'], 'cs310-spring2022.pdf', { type: 'application/pdf' });
    fireEvent.change(input, { target: { files: [file] } });

    expect(await screen.findByText('We filled these in from your file — check them')).toBeInTheDocument();
    const termSelect = screen.getByRole('combobox', { name: /Term/i });
    expect(termSelect).toHaveTextContent('Spring 2022');

    fireEvent.mouseDown(termSelect);
    const options = (await screen.findAllByRole('option')).map((o) => o.textContent);
    expect(options).toContain('Spring 2022');
    expect(options.at(-1)).toBe('Spring 2022');
    fireEvent.click(screen.getByRole('option', { name: 'Spring 2022' }));

    fireEvent.click(screen.getByRole('button', { name: /Submit for review/i }));
    await waitFor(() => {
      expect(api.upload).toHaveBeenCalled();
      expect(api.upload.mock.calls[0][0]).toEqual(expect.objectContaining({ term: 'Spring 2022' }));
    });
  });

  test('reads Winter 2026 as Spring 2026', async () => {
    api.detectUpload.mockResolvedValue({
      course: 'CS 310',
      term: 'Winter 2026',
      section: '001',
      instructor: 'Russell, K',
      confidence: 'high',
    });

    renderUpload();
    const input = await screen.findByTestId('syllabus-file-input');
    const file = new File(['%PDF-1.7 winter'], 'law-winter2026.pdf', { type: 'application/pdf' });
    fireEvent.change(input, { target: { files: [file] } });

    expect(await screen.findByText('We filled these in from your file — check them')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: /Term/i })).toHaveTextContent('Spring 2026');
  });

  test('does not claim the term was filled in when the detected term cannot be used', async () => {
    api.detectUpload.mockResolvedValue({
      course: 'CS 310',
      term: 'Fall 1998',
      section: '001',
      instructor: 'Russell, K',
      confidence: 'medium',
    });

    renderUpload();
    const input = await screen.findByTestId('syllabus-file-input');
    const file = new File(['%PDF-1.7 ancient'], 'cs310-1998.pdf', { type: 'application/pdf' });
    fireEvent.change(input, { target: { files: [file] } });

    expect(
      await screen.findByText('We filled in the course, section and professor from your file — check them and choose the term.')
    ).toBeInTheDocument();
    expect(screen.queryByText('We filled these in from your file — check them')).not.toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: /Term/i })).toHaveTextContent(currentTerm().label);
  });

  test('falls back to manual notice when only an unusable term was detected', async () => {
    api.detectUpload.mockResolvedValue({
      course: null,
      term: 'Fall 2099',
      section: null,
      instructor: null,
      confidence: 'low',
    });

    renderUpload();
    const input = await screen.findByTestId('syllabus-file-input');
    const file = new File(['%PDF-1.7 future'], 'future.pdf', { type: 'application/pdf' });
    fireEvent.change(input, { target: { files: [file] } });

    expect(await screen.findByText(/fill them in below/i)).toBeInTheDocument();
    expect(screen.queryByText('We filled these in from your file — check them')).not.toBeInTheDocument();
  });
});

describe('Upload page file and form resets', () => {
  const pick = (file) => fireEvent.change(screen.getByTestId('syllabus-file-input'), { target: { files: [file] } });
  const good = new File(['%PDF-1.4'], 'cs211.pdf', { type: 'application/pdf' });
  const big = new File(['%PDF-1.4'], 'big.pdf', { type: 'application/pdf' });
  Object.defineProperty(big, 'size', { value: 5 * 1024 * 1024 });

  test.each([
    ['Choose a PDF or HTML file.', new File(['x'], 'notes.txt', { type: 'text/plain' })],
    ['File must be under 4 MB.', big],
  ])('a refused file replaces the one picked before it: %s', async (message, bad) => {
    api.detectUpload.mockResolvedValue({});
    renderUpload('/upload?course=CS211');
    pick(good);
    expect(await screen.findByText('cs211.pdf')).toBeInTheDocument();
    pick(bad);
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.queryByText('cs211.pdf')).not.toBeInTheDocument();

    fireEvent.submit(screen.getByRole('button', { name: 'Submit for review' }).closest('form'));
    expect(api.upload).not.toHaveBeenCalled();
  });

  test('a refused file also takes back what was filled in from the one before it, but not what was typed', async () => {
    api.detectUpload.mockResolvedValue({ section: '001', instructor: 'Ada Lovelace' });
    renderUpload('/upload?course=CS211');
    pick(good);
    await waitFor(() => expect(screen.getByLabelText(/Section/)).toHaveValue('001'));
    fireEvent.change(screen.getByLabelText(/Section/), { target: { value: '002' } });

    pick(big);
    await waitFor(() => expect(screen.getByLabelText(/Professor|Instructor/)).toHaveValue(''));
    expect(screen.getByLabelText(/Section/)).toHaveValue('002');
  });

  test('details that arrive after the form was cleared are dropped', async () => {
    let answer;
    api.detectUpload.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    api.upload.mockResolvedValue({ id: 'x', status: 'pending' });
    renderUpload('/upload?course=CS211');
    pick(good);
    await screen.findByText('cs211.pdf');
    fireEvent.submit(screen.getByRole('button', { name: 'Submit for review' }).closest('form'));
    fireEvent.click(await screen.findByRole('button', { name: 'Upload another syllabus' }));
    await act(async () => answer({ section: '001', instructor: 'Ada Lovelace' }));
    expect(screen.getByLabelText(/Section/)).toHaveValue('');
  });

  test.each([
    ['the button', () => screen.getByRole('button', { name: 'Upload another syllabus' })],
    ['the header link', () => screen.getByRole('link', { name: 'Upload a syllabus' })],
  ])('after an upload, %s opens an empty form', async (_, control) => {
    api.detectUpload.mockResolvedValue({});
    api.upload.mockResolvedValue({ id: 'x', status: 'pending' });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/upload']}>
          <SchoolProvider>
            <Link to="/upload">Upload a syllabus</Link>
            <Routes>
              <Route path="/upload" element={<Upload />} />
            </Routes>
          </SchoolProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );
    pick(good);
    await screen.findByText('cs211.pdf');
    fireEvent.change(screen.getByLabelText(/Section/), { target: { value: '002' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Submit for review' }).closest('form'));
    await screen.findByText(/waiting for review/);

    fireEvent.click(control());
    expect(await screen.findByText('Drop your syllabus here, or choose a file')).toBeInTheDocument();
    expect(screen.getByLabelText(/Section/)).toHaveValue('');
    expect(screen.queryByText(/waiting for review/)).not.toBeInTheDocument();
  });
});
