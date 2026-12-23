import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';
import CompareProfessors from './CompareProfessors';

globalThis.React = React;

vi.mock('./School', () => ({ useSchool: () => ({ school: { key: 'gmu' } }) }));

const offering = (name, termKey, grading) => ({
  termKey,
  termLabel: `Term ${termKey}`,
  instructors: [name],
  fileId: `file-${name}`,
  contentType: 'application/pdf',
  summary: { summary: { grading: grading.map(([item, weight]) => ({ item, weight })) } },
});

function show(offerings, onPreview = vi.fn()) {
  render(
    <MemoryRouter>
      <CompareProfessors code="IT104" display="IT 104" offerings={offerings} onPreview={onPreview} />
    </MemoryRouter>
  );
  return onPreview;
}

afterEach(cleanup);

test('puts professors side by side and opens the syllabus behind each row', () => {
  const lee = { ...offering('Lee, Ann', '2026-3', [['Final exam', '40%'], ['Homework', '60%']]), topic: 'Game design' };
  const onPreview = show([lee, offering('Diaz, Bo', '2025-3', [['Projects', '70%'], ['Quizzes', '30%']]), offering('Ng, Di', '2025-1', [])]);
  const row = (name) => within(screen.getByRole('row', { name }));
  expect(row(/Lee, Ann/).getAllByRole('cell').map((c) => c.textContent)).toEqual(['40%', '–', '60%', '–', '–', '–', '–']);
  expect(row(/Diaz, Bo/).getAllByRole('cell')[0]).toHaveTextContent('None listed');
  expect(row(/Lee, Ann/).getByText('Game design')).toBeInTheDocument();
  expect(screen.getByText(/1 professor left out/)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Lee, Ann' })).toHaveAttribute('href', '/professors/lee-ann');
  fireEvent.click(screen.getByRole('button', { name: 'Open the Term 2026-3 syllabus of Lee, Ann' }));
  expect(onPreview).toHaveBeenCalledWith({ fileId: 'file-Lee, Ann', offering: lee });
});

test('previews the PDF copy of a web page, and opens a syllabus that has none', () => {
  const page = { ...offering('Lee, Ann', '2026-3', [['Final', '100%']]), contentType: 'text/html', pdfFileId: 'copy' };
  const onPreview = show([page, { ...offering('Diaz, Bo', '2025-3', [['Final', '100%']]), contentType: 'text/html' }]);
  fireEvent.click(screen.getByRole('button', { name: /syllabus of Lee, Ann/ }));
  expect(onPreview).toHaveBeenCalledWith({ fileId: 'copy', offering: page });
  expect(screen.getByRole('link', { name: /syllabus of Diaz, Bo/ })).toHaveAttribute('href', expect.stringContaining('file-Diaz'));
});

test('shows six professors first, and nothing at all for one', () => {
  const many = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((n, i) => offering(`${n}, X`, `20${20 - i}-1`, [['Final', '100%']]));
  show(many);
  expect(screen.getAllByRole('row')).toHaveLength(7);
  fireEvent.click(screen.getByRole('button', { name: 'Show all 7 professors' }));
  expect(screen.getAllByRole('row')).toHaveLength(8);
  cleanup();
  show(many.slice(0, 1));
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
});
