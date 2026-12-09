import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import Course from './Course';
import { SchoolProvider } from '../components/School';
import { api } from '../api';

globalThis.React = React;

vi.mock('../api', () => ({
  api: {
    schools: vi.fn().mockResolvedValue({
      schools: [{ key: 'gmu', name: 'George Mason University', short: 'GMU', city: 'Fairfax, VA' }],
    }),
    course: vi.fn(),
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
          topics: ['Linked lists'],
          tools: ['Java'],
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

    renderCourse('CS310');
    fireEvent.click(await screen.findByRole('button', { name: 'More details' }));
    expect(await screen.findByRole('link', { name: 'Linked lists' })).toHaveAttribute('href', '/topics/Linked%20lists');
    expect(screen.getByRole('link', { name: 'Java' })).toHaveAttribute('href', '/topics/Java');
  });
});
