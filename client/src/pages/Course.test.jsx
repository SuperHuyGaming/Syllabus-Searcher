import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import Course from './Course';
import { SchoolProvider } from '../components/School';
import { api } from '../api';

globalThis.React = React;

vi.mock('../components/PdfViewer', () => ({
  default: ({ data, fileId, linked }) => (
    <div data-testid="mock-pdf-viewer" data-has-data={Boolean(data)} data-file-id={fileId} data-linked={String(linked)} />
  ),
}));

vi.mock('../api', () => ({
  api: {
    schools: vi.fn().mockResolvedValue({
      schools: [{ key: 'gmu', name: 'George Mason University', short: 'GMU', city: 'Fairfax, VA' }],
    }),
    course: vi.fn(),
    topics: vi.fn(),
    report: vi.fn(),
    requestCount: vi.fn(),
    requestSyllabus: vi.fn(),
  },
  syllabusUrl: (id) => `/api/syllabi/${id}`,
}));

function renderCourse(code = 'CS399') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/courses/${code}`]}>
        <SchoolProvider>
          <Routes>
            <Route path="/courses/:code" element={<Course />} />
          </Routes>
        </SchoolProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  api.requestCount.mockResolvedValue({ count: 0 });
  api.topics.mockResolvedValue({ school: 'gmu', topics: [] });
  api.schools.mockResolvedValue({
    schools: [{ key: 'gmu', name: 'George Mason University', short: 'GMU', city: 'Fairfax, VA' }],
  });
});

afterEach(() => {
  cleanup();
});

describe('Course page special-topics and online hints', () => {
  test('displays special-topics offering label only when topic is non-empty', async () => {
    api.course.mockResolvedValue({
      code: 'CS399',
      display: 'CS 399',
      title: 'Special Topics in Computer Science',
      school: 'gmu',
      dept: 'CS',
      hasOnlineHint: false,
      offerings: [
        {
          id: 'TERM#2026-3#SEC#001#a',
          termKey: '2026-3',
          termLabel: 'Fall 2026',
          section: '001',
          instructors: ['Ada Lovelace'],
          topic: 'AI, Technology & Society',
          fileId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
          contentType: 'application/pdf',
          source: 'gmu-cs',
        },
        {
          id: 'TERM#2025-3#SEC#002#b',
          termKey: '2025-3',
          termLabel: 'Fall 2025',
          section: '002',
          instructors: ['Grace Hopper'],
          fileId: 'bbbbbbbbbbbbbbbbbbbbbbbb',
          contentType: 'application/pdf',
          source: 'gmu-cs',
        },
      ],
    });

    renderCourse('CS399');
    expect(await screen.findByText('CS 399 · Fall 2026 · AI, Technology & Society')).toBeInTheDocument();
    expect(screen.queryByText('CS 399 · Fall 2025')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Search inside these syllabi' })).toHaveAttribute('href', '/search?course=CS399');
  });

  test('shows online hint notice on zero-syllabus course without external links', async () => {
    api.course.mockResolvedValue({
      code: 'MATH113',
      display: 'MATH 113',
      title: 'Analytic Geometry and Calculus I',
      school: 'gmu',
      dept: 'MATH',
      hasOnlineHint: true,
      offerings: [],
    });

    renderCourse('MATH113');
    expect(await screen.findByText('A syllabus for this course was spotted online. Took it? Upload it.')).toBeInTheDocument();
    const uploadLink = screen.getByRole('link', { name: 'Upload a syllabus' });
    expect(uploadLink).toBeInTheDocument();
    expect(uploadLink).toHaveAttribute('href', '/upload?course=MATH+113');
    const links = screen.getAllByRole('link');
    for (const link of links) {
      expect(link.getAttribute('href') || '').not.toMatch(/studocu|coursehero/i);
    }
  });

  test('does not show online hint notice when hasOnlineHint is false', async () => {
    api.course.mockResolvedValue({
      code: 'MATH114',
      display: 'MATH 114',
      title: 'Analytic Geometry and Calculus II',
      school: 'gmu',
      dept: 'MATH',
      hasOnlineHint: false,
      offerings: [],
    });

    renderCourse('MATH114');
    expect(await screen.findByText(/upload yours if you took it/i)).toBeInTheDocument();
    expect(screen.queryByText(/spotted online/i)).not.toBeInTheDocument();
  });

  test('does not crash when the course code has an unknown school prefix', async () => {
    const err = new Error('No syllabi found for bogus:CS101');
    err.status = 404;
    api.course.mockRejectedValue(err);

    renderCourse('bogus:CS101');
    expect(await screen.findByText('No syllabi found for bogus:CS101')).toBeInTheDocument();
  });
});

const EMPTY_COURSE = { code: 'CS101', display: 'CS 101', title: 'Intro', school: 'gmu', dept: 'CS', offerings: [] };
const ONE_SYLLABUS = {
  ...EMPTY_COURSE,
  offerings: [{
    id: 'TERM#2026-3#SEC#001#a', termKey: '2026-3', termLabel: 'Fall 2026', section: '001',
    instructors: ['Ada Lovelace'], fileId: 'aaaaaaaaaaaaaaaaaaaaaaaa', contentType: 'application/pdf', source: 'gmu-cs',
  }],
};

describe('Requests and reports', () => {
  test('a course with no syllabus can be requested once, and shows how many asked', async () => {
    api.course.mockResolvedValue(EMPTY_COURSE);
    api.requestCount.mockResolvedValue({ code: 'CS101', count: 2 });
    api.requestSyllabus.mockResolvedValue({ code: 'CS101', count: 3 });
    renderCourse('CS101');
    expect(await screen.findByText('2 students have asked for this syllabus.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Request the CS 101 syllabus' }));
    expect(await screen.findByText('3 students have asked for this syllabus.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Requested' })).toBeDisabled();
    expect(api.requestSyllabus).toHaveBeenCalledWith('CS101');
    expect(JSON.parse(localStorage.getItem('requested-syllabi'))).toEqual(['CS101']);
  });

  test('a syllabus can be reported from its menu', async () => {
    api.course.mockResolvedValue(ONE_SYLLABUS);
    api.report.mockResolvedValue({ ok: true });
    renderCourse('CS101');
    fireEvent.click(await screen.findByRole('button', { name: 'More options' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Report a problem' }));
    const send = screen.getByRole('button', { name: 'Send report' });
    expect(send).toBeDisabled();
    fireEvent.click(screen.getByLabelText('This isn’t a syllabus'));
    fireEvent.change(screen.getByLabelText('Details (optional)'), { target: { value: 'It is the catalog' } });
    fireEvent.click(send);
    expect(await screen.findByText(/Report sent/)).toBeInTheDocument();
    await waitFor(() => expect(api.report).toHaveBeenCalledWith({
      code: 'CS101', fileId: 'aaaaaaaaaaaaaaaaaaaaaaaa', offeringId: 'TERM#2026-3#SEC#001#a',
      reason: 'not-a-syllabus', note: 'It is the catalog', email: '',
    }));
  });
});

describe('Campus badges and Mason Korea notice', () => {
  test('shows Mason Korea and Online chips on non-Fairfax rows, and omits chips for regular sections', async () => {
    api.course.mockResolvedValue({
      code: 'ECON103',
      display: 'ECON 103',
      title: 'Contemporary Microeconomic Principles',
      school: 'gmu',
      dept: 'ECON',
      offerings: [
        {
          id: 'TERM#2026-3#SEC#001#a',
          termKey: '2026-3',
          termLabel: 'Fall 2026',
          section: '001',
          instructors: ['Fairfax Prof'],
          fileId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
          source: 'gmu-chss',
        },
        {
          id: 'TERM#2026-3#SEC#K01#b',
          termKey: '2026-3',
          termLabel: 'Fall 2026',
          section: 'K01',
          instructors: ['Korea Prof'],
          fileId: 'bbbbbbbbbbbbbbbbbbbbbbbb',
          source: 'gmu-masonkorea',
        },
        {
          id: 'TERM#2026-3#SEC#DL1#c',
          termKey: '2026-3',
          termLabel: 'Fall 2026',
          section: 'DL1',
          instructors: ['Online Prof'],
          fileId: 'cccccccccccccccccccccccc',
          source: 'gmu-chss',
        },
      ],
    });

    renderCourse('ECON103');
    expect(await screen.findByText('Mason Korea')).toBeInTheDocument();
    expect(screen.getByText('Online')).toBeInTheDocument();
    expect(screen.queryByText('All syllabi on file are from Mason Korea; Fairfax sections may differ.')).not.toBeInTheDocument();
  });

  test('shows Mason Korea notice above the list when every syllabus is Mason Korea', async () => {
    api.course.mockResolvedValue({
      code: 'MK101',
      display: 'MK 101',
      title: 'Korea Only Course',
      school: 'gmu',
      dept: 'MK',
      offerings: [
        {
          id: 'TERM#2026-3#SEC#K01#a',
          termKey: '2026-3',
          termLabel: 'Fall 2026',
          section: 'K01',
          instructors: ['Korea Prof'],
          fileId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
          source: 'gmu-masonkorea',
        },
        {
          id: 'TERM#2025-3#SEC#001K1#b',
          termKey: '2025-3',
          termLabel: 'Fall 2025',
          section: '001K1',
          instructors: ['Another Prof'],
          fileId: 'bbbbbbbbbbbbbbbbbbbbbbbb',
          source: 'upload',
        },
      ],
    });

    renderCourse('MK101');
    expect(await screen.findByText('All syllabi on file are from Mason Korea; Fairfax sections may differ.')).toBeInTheDocument();
    expect(screen.getAllByText('Mason Korea')).toHaveLength(2);
  });

  test('links summary topic and tool chips to topic pages', async () => {
    api.course.mockResolvedValue({
      code: 'CS310',
      display: 'CS 310',
      title: 'Data Structures',
      school: 'gmu',
      dept: 'CS',
      rollup: {
        rollup: {
          overview: 'Covers data structures in Java.',
          topics: ['Linked  Lists', 'Red-black trees'],
          tools: ['python3'],
        },
        provider: 'Gemini',
        generatedAt: '2026-11-09T12:00:00Z',
        fileIds: ['aaaaaaaaaaaaaaaaaaaaaaaa'],
      },
      offerings: [
        {
          id: 'TERM#2024-3#SEC#001#a',
          termKey: '2024-3',
          termLabel: 'Fall 2024',
          section: '001',
          instructors: ['Russell, K'],
          fileId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
          source: 'gmu-cs',
        },
      ],
    });

    api.topics.mockResolvedValue({
      school: 'gmu',
      topics: [
        { tag: 'Linked lists', count: 4 },
        { tag: 'Python', count: 3, also: ['python3'] },
      ],
    });

    renderCourse('CS310');
    fireEvent.click(await screen.findByRole('button', { name: 'More details' }));
    expect(await screen.findByRole('link', { name: /Linked\s+Lists/ })).toHaveAttribute('href', '/topics/Linked%20lists');
    expect(screen.getByRole('link', { name: 'python3' })).toHaveAttribute('href', '/topics/Python');
    // Fewer than 3 courses mention it, so it has no page to link to.
    expect(screen.getByText('Red-black trees')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Red-black trees' })).not.toBeInTheDocument();
  });

  test('only a course the API says is missing is kept out of search engines', async () => {
    const robots = () => document.head.querySelector('meta[name="robots"]')?.content;
    api.course.mockRejectedValue(Object.assign(new Error('Something went wrong'), { status: 500 }));
    renderCourse('CS310');
    await screen.findByText('Something went wrong');
    expect(robots()).toBeUndefined();
    cleanup();

    api.course.mockRejectedValue(Object.assign(new Error("CS 999 isn't in the GMU catalog"), { status: 404 }));
    renderCourse('CS999');
    await screen.findByText("CS 999 isn't in the GMU catalog");
    expect(robots()).toBe('noindex');
  });
});

describe('Course page extras (freshness, share, prerequisites, PDF preview)', () => {
  test('shows latest term in header and gentle upload prompt when older than 3 years', async () => {
    api.course.mockResolvedValue({
      code: 'CS211',
      display: 'CS 211',
      title: 'Object-Oriented Programming',
      school: 'gmu',
      dept: 'CS',
      offerings: [
        {
          id: 'TERM#2021-3#SEC#001#a',
          termKey: '2021-3',
          termLabel: 'Fall 2021',
          section: '001',
          instructors: ['Ada Lovelace'],
          fileId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
          contentType: 'application/pdf',
        },
      ],
    });

    renderCourse('CS211');
    expect(await screen.findByText('Latest: Fall 2021')).toBeInTheDocument();
    const uploadLink = screen.getByRole('link', { name: 'Upload a newer one' });
    expect(uploadLink).toHaveAttribute('href', '/upload?course=CS+211');
  });

  test('omits Latest chip when the only offering has an unknown term, and keeps unknown terms last', async () => {
    api.course.mockResolvedValue({
      code: 'CS211',
      display: 'CS 211',
      title: 'Object-Oriented Programming',
      school: 'gmu',
      dept: 'CS',
      offerings: [
        {
          id: 'TERM#0000-0#SEC#001#a',
          termKey: '0000-0',
          termLabel: 'Unknown term',
          section: '001',
          instructors: ['Ada Lovelace'],
          fileId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
          contentType: 'application/pdf',
        },
      ],
    });

    renderCourse('CS211');
    expect(await screen.findByRole('heading', { name: 'Unknown term' })).toBeInTheDocument();
    expect(screen.queryByText(/^Latest:/)).not.toBeInTheDocument();
    expect(screen.queryByText(/undefined 0000/)).not.toBeInTheDocument();
    cleanup();

    api.course.mockResolvedValue({
      code: 'CS211',
      display: 'CS 211',
      title: 'Object-Oriented Programming',
      school: 'gmu',
      dept: 'CS',
      offerings: [
        {
          id: 'TERM#unknown#SEC#001#a',
          termKey: 'unknown',
          termLabel: 'Unknown term',
          section: '001',
          instructors: ['Ada Lovelace'],
          fileId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
          contentType: 'application/pdf',
        },
        {
          id: 'TERM#2024-3#SEC#002#b',
          termKey: '2024-3',
          termLabel: 'Fall 2024',
          section: '002',
          instructors: ['Grace Hopper'],
          fileId: 'bbbbbbbbbbbbbbbbbbbbbbbb',
          contentType: 'application/pdf',
        },
      ],
    });

    renderCourse('CS211');
    expect(await screen.findByText('Latest: Fall 2024')).toBeInTheDocument();
    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(headings).toEqual(['Ask about this course', 'Fall 2024', 'Unknown term']);
    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Term' }));
    const options = (await screen.findAllByRole('option')).map((o) => o.textContent);
    expect(options).toEqual(['All terms', 'Fall 2024', 'Unknown term']);
  });

  test('renders clickable prerequisite course links and Share button', async () => {
    Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

    api.course.mockResolvedValue({
      code: 'CS310',
      display: 'CS 310',
      title: 'Data Structures',
      prereqs: 'CS 211 (C) and MATH 125 (C).',
      school: 'gmu',
      dept: 'CS',
      offerings: [
        {
          id: 'TERM#2026-3#SEC#001#a',
          termKey: '2026-3',
          termLabel: 'Fall 2026',
          section: '001',
          instructors: ['Ada Lovelace'],
          fileId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
          contentType: 'application/pdf',
        },
      ],
    });

    renderCourse('CS310');
    expect(await screen.findByText('Latest: Fall 2026')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Upload a newer one' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'CS 211' })).toHaveAttribute('href', '/courses/CS211');
    expect(screen.getByRole('link', { name: 'MATH 125' })).toHaveAttribute('href', '/courses/MATH125');

    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    await vi.waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(await screen.findByText('Link copied')).toBeInTheDocument();
  });

  test('shows Preview button for PDFs and PDF copies only, and opens closable dialog with actions', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(8),
    });

    api.course.mockResolvedValue({
      code: 'CS310',
      display: 'CS 310',
      title: 'Data Structures',
      school: 'gmu',
      dept: 'CS',
      offerings: [
        {
          id: 'TERM#2026-3#SEC#001#a',
          termKey: '2026-3',
          termLabel: 'Fall 2026',
          section: '001',
          instructors: ['PDF Prof'],
          fileId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
          contentType: 'application/pdf',
        },
        {
          id: 'TERM#2026-3#SEC#002#b',
          termKey: '2026-3',
          termLabel: 'Fall 2026',
          section: '002',
          instructors: ['HTML Copy Prof'],
          fileId: 'bbbbbbbbbbbbbbbbbbbbbbbb',
          pdfFileId: 'cccccccccccccccccccccccc',
          contentType: 'text/html',
        },
        {
          id: 'TERM#2026-3#SEC#003#c',
          termKey: '2026-3',
          termLabel: 'Fall 2026',
          section: '003',
          instructors: ['DOCX Prof'],
          fileId: 'dddddddddddddddddddddddd',
          contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        },
      ],
    });

    renderCourse('CS310');
    const previewButtons = await screen.findAllByRole('button', { name: 'Preview' });
    expect(previewButtons).toHaveLength(2);

    fireEvent.click(previewButtons[1]);
    expect(await screen.findByTestId('mock-pdf-viewer')).toBeInTheDocument();
    expect(fetchSpy).toHaveBeenCalledWith('/api/syllabi/cccccccccccccccccccccccc', expect.any(Object));
    expect(screen.getByRole('link', { name: 'Open in new tab' })).toHaveAttribute('href', '/api/syllabi/cccccccccccccccccccccccc');
    expect(screen.getByRole('link', { name: 'Download' })).toHaveAttribute('href', '/api/syllabi/cccccccccccccccccccccccc');

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape', code: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    fetchSpy.mockRestore();
  });
});

test('closing Report a problem returns focus to the More options button', async () => {
  api.course.mockResolvedValue({
    code: 'CS310', display: 'CS 310', title: 'Data Structures', school: 'gmu', dept: 'CS',
    offerings: [
      { id: 'a', termKey: '2024-3', termLabel: 'Fall 2024', section: '001', instructors: ['Russell, K'], fileId: 'a'.repeat(24), contentType: 'application/pdf' },
    ],
  });
  renderCourse('CS310');
  const more = await screen.findByRole('button', { name: 'More options' });
  more.focus();
  fireEvent.click(more);
  const item = await screen.findByRole('menuitem', { name: 'Report a problem' });
  item.focus();
  fireEvent.click(item);
  const cancel = await screen.findByRole('button', { name: 'Cancel' });
  await waitFor(() => expect(screen.queryByRole('menu', { hidden: true })).not.toBeInTheDocument());
  cancel.focus();
  fireEvent.click(cancel);
  await waitFor(() => expect(screen.queryByRole('dialog', { hidden: true })).not.toBeInTheDocument());
  expect(more).toHaveFocus();
});

test('opening another course clears the filters and closes the preview', async () => {
  const offering = (code, instructor) => ({
    id: `${code}-1`, termKey: '2024-3', termLabel: 'Fall 2024', section: '001', instructors: [instructor], fileId: 'a'.repeat(24), contentType: 'application/pdf',
  });
  api.course.mockImplementation(async (code) => ({
    code, display: code.replace(/(\d)/, ' $1'), title: 'A course', school: 'gmu', dept: 'CS', prereqs: 'CS 211',
    offerings: [offering(code, code === 'CS310' ? 'Masri, W' : 'Russell, K')],
  }));
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
  renderCourse('CS310');
  fireEvent.mouseDown(await screen.findByRole('combobox', { name: 'Professor' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Masri, W' }));
  expect(await screen.findByText(/Showing 1 of/)).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument());
  fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
  await screen.findByRole('dialog');

  fireEvent.click(screen.getByRole('link', { name: 'CS 211', hidden: true }));
  expect(await screen.findByText('Russell, K')).toBeInTheDocument();
  expect(screen.queryByText('No syllabi match those filters.')).not.toBeInTheDocument();
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  vi.unstubAllGlobals();
});
