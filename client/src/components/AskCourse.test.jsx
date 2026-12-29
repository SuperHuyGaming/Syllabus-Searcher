import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import AskCourse from './AskCourse';
import { api } from '../api';

globalThis.React = React;

const passage = (n) => ({ fileId: `f${n}`, text: `Part ${n}:\nthe final   exam`, instructors: [`Prof ${n}`], termLabel: 'Fall 2025' });
const offerings = [{ fileId: 'f1', contentType: 'application/pdf' }, { fileId: 'f2', contentType: 'text/html' }];

function show(props = {}) {
  const onPreview = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AskCourse code="IT104" display="IT 104" offerings={offerings} onPreview={onPreview} {...props} />
    </QueryClientProvider>
  );
  return onPreview;
}

beforeEach(() => {
  vi.spyOn(api, 'passages').mockResolvedValue({ passages: [1, 2, 3, 4].map(passage) });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test('shows the best three parts, then the rest', async () => {
  show();
  expect(api.passages).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole('textbox', { name: 'Your question about IT 104' }), { target: { value: ' Is there a final exam? ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
  expect(await screen.findByText(/What fits “Is there a final exam\?” best/)).toBeInTheDocument();
  expect(api.passages).toHaveBeenCalledWith('IT104', 'Is there a final exam?');
  expect(document.querySelectorAll('blockquote')).toHaveLength(3);
  expect([...document.querySelectorAll('blockquote')[0].querySelectorAll('mark')].map((m) => m.textContent)).toEqual(['final', 'exam']);
  fireEvent.click(screen.getByRole('button', { name: 'Show 1 more' }));
  expect(document.querySelectorAll('blockquote')).toHaveLength(4);
});

test('previews a PDF and links to a syllabus the page cannot show', async () => {
  const onPreview = show();
  fireEvent.click(screen.getByRole('button', { name: 'Is there a final exam?' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Open the syllabus: Prof 1 · Fall 2025' }));
  expect(onPreview).toHaveBeenCalledWith({ fileId: 'f1', offering: offerings[0] });
  expect(screen.getByRole('link', { name: 'Open the syllabus: Prof 2 · Fall 2025' })).toHaveAttribute('href', '/api/syllabi/f2');
});

test('a long part shows the lines that matter first', async () => {
  const filler = 'Read the book each week. '.repeat(30);
  api.passages.mockResolvedValueOnce({ passages: [{ ...passage(1), text: `${filler}The final exam is on May 12. ${filler}` }] });
  show();
  fireEvent.click(screen.getByRole('button', { name: 'Is there a final exam?' }));
  const more = await screen.findByRole('button', { name: 'More' });
  const quote = document.querySelector('blockquote');
  expect(quote.textContent).toMatch(/^… The final exam is on May 12\./);
  fireEvent.click(more);
  expect(quote.textContent.length).toBeGreaterThan(1400);
  expect(screen.getByRole('button', { name: 'Less' })).toHaveAttribute('aria-expanded', 'true');
});

test('says so when nothing fits, and shows an error', async () => {
  api.passages.mockResolvedValueOnce({ passages: [] }).mockRejectedValueOnce(new Error('Try again later'));
  show();
  fireEvent.click(screen.getByRole('button', { name: 'Can I turn work in late?' }));
  expect(await screen.findByText(/No syllabus on file for this course mentions “Can I turn work in late\?”/)).toBeInTheDocument();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'grading' } });
  fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
  expect(await screen.findByText('Try again later')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
  expect(await screen.findByText(/What fits “grading” best/)).toBeInTheDocument();
});

test('spaces do not count as a question', () => {
  show();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: ' a ' } });
  fireEvent.submit(screen.getByRole('textbox').closest('form'));
  expect(api.passages).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Is there a final exam?' })).toBeInTheDocument();
});

test('is not on the page of a course without syllabi', () => {
  show({ offerings: [] });
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
});
