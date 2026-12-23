import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import Topics from './Topics';
import Topic from './Topic';
import { SchoolProvider } from '../components/School';
import { api } from '../api';

globalThis.React = React;

vi.mock('../api', () => ({
  api: {
    schools: vi.fn().mockResolvedValue({
      schools: [{ key: 'gmu', name: 'George Mason University', short: 'GMU', city: 'Fairfax, VA' }],
    }),
    topics: vi.fn(),
    topic: vi.fn(),
  },
}));

function renderTopics(initial = '/topics') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initial]}>
        <SchoolProvider>
          <Routes>
            <Route path="/topics" element={<Topics />} />
            <Route path="/topics/:tag" element={<Topic />} />
          </Routes>
        </SchoolProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  api.schools.mockResolvedValue({
    schools: [{ key: 'gmu', name: 'George Mason University', short: 'GMU', city: 'Fairfax, VA' }],
  });
});

afterEach(cleanup);

describe('Topics and Topic pages', () => {
  test('lists tags with counts, filters them, and links to the tag page', async () => {
    api.topics.mockResolvedValue({
      school: 'gmu',
      topics: [
        { tag: 'Python', count: 12 },
        { tag: 'Algorithms', count: 7 },
      ],
    });

    renderTopics('/topics');
    const pyLink = await screen.findByRole('link', { name: /Python, 12 courses/i });
    expect(pyLink).toHaveAttribute('href', '/topics/Python');
    expect(screen.getByRole('link', { name: /Algorithms, 7 courses/i })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Filter topics and tools'), { target: { value: 'py' } });
    expect(screen.getByRole('link', { name: /Python, 12 courses/i })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Algorithms, 7 courses/i })).not.toBeInTheDocument();
  });

  test('tag page lists courses linking to their course pages', async () => {
    api.topic.mockResolvedValue({
      school: 'gmu',
      tag: 'Python',
      count: 3,
      courses: [
        { code: 'CS112', display: 'CS 112', title: 'Introduction to Computer Programming' },
        { code: 'CS211', display: 'CS 211', title: 'Object-Oriented Programming' },
        { code: 'CS310', display: 'CS 310', title: 'Data Structures' },
      ],
    });

    renderTopics('/topics/Python');
    expect(await screen.findByText('3 courses with this in their syllabi')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Python' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /CS 112/i })).toHaveAttribute('href', '/courses/CS112');
    expect(screen.getByRole('link', { name: /All topics and tools/i })).toHaveAttribute('href', '/topics');
    expect(document.head.querySelector('meta[name="robots"]')).toBeNull();
  });

  test('tag page hides the course count while the topic index is still building', async () => {
    api.topic.mockResolvedValue({
      school: 'gmu',
      building: true,
      tag: 'Python',
      count: 0,
      courses: [],
    });

    renderTopics('/topics/Python');
    expect(await screen.findByText(/Gathering topics from every syllabus/)).toBeInTheDocument();
    expect(screen.queryByText(/0 courses/)).not.toBeInTheDocument();
  });

  test('only a topic the API says is missing is kept out of search engines', async () => {
    const robots = () => document.head.querySelector('meta[name="robots"]')?.content;
    api.topic.mockRejectedValue(Object.assign(new Error('Something went wrong'), { status: 500 }));
    renderTopics('/topics/Python');
    await screen.findByText('Something went wrong');
    expect(robots()).toBeUndefined();
    cleanup();

    api.topic.mockRejectedValue(Object.assign(new Error('No courses found for this topic'), { status: 404 }));
    renderTopics('/topics/Rust');
    await screen.findByText(/No courses with at least 3 matches/);
    expect(robots()).toBe('noindex');
  });
});

test('the number of matching topics is announced to screen readers', async () => {
  api.topics.mockResolvedValue({ school: 'gmu', topics: [{ tag: 'Python', count: 12 }, { tag: 'Algorithms', count: 7 }] });
  renderTopics('/topics');
  const filter = await screen.findByLabelText('Filter topics and tools');
  const status = screen.getByRole('status');
  expect(status).toHaveTextContent('');
  fireEvent.change(filter, { target: { value: 'py' } });
  expect(status).toHaveTextContent('1 topic matches');
  fireEvent.change(filter, { target: { value: 'zzz' } });
  expect(status).toHaveTextContent('No topics or tools match “zzz”.');
});
