import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, test } from 'vitest';
import NotFound from '../pages/NotFound';

globalThis.React = React;

afterEach(() => {
  cleanup();
});

describe('NotFound', () => {
  test('renders a Page not found heading and a link back home', () => {
    render(
      <MemoryRouter>
        <NotFound />
      </MemoryRouter>
    );

    expect(screen.getByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    expect(screen.getByText('The page you requested could not be found.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Search syllabi' })).toHaveAttribute('href', '/');
  });

  test('stays out of search engines', () => {
    render(
      <MemoryRouter>
        <NotFound />
      </MemoryRouter>
    );
    expect(document.head.querySelector('meta[name="robots"]')).toHaveAttribute('content', 'noindex');
  });
});
