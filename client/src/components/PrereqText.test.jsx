import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, test } from 'vitest';
import PrereqText from './PrereqText';

globalThis.React = React;

afterEach(cleanup);

describe('PrereqText', () => {
  test('links course codes to /courses/CODE and preserves surrounding text', () => {
    const { container } = render(
      <MemoryRouter>
        <PrereqText text="CS 211 (C) and MATH 125 (C) or permission of instructor." />
      </MemoryRouter>
    );
    expect(container.textContent).toBe('CS 211 (C) and MATH 125 (C) or permission of instructor.');
    expect(screen.getByRole('link', { name: 'CS 211' })).toHaveAttribute('href', '/courses/CS211');
    expect(screen.getByRole('link', { name: 'MATH 125' })).toHaveAttribute('href', '/courses/MATH125');
  });

  test('prefixes non-default school codes', () => {
    render(
      <MemoryRouter>
        <PrereqText text="COMP 210 and COMP 283" school="unc" />
      </MemoryRouter>
    );
    expect(screen.getByRole('link', { name: 'COMP 210' })).toHaveAttribute('href', '/courses/unc:COMP210');
    expect(screen.getByRole('link', { name: 'COMP 283' })).toHaveAttribute('href', '/courses/unc:COMP283');
  });
});
