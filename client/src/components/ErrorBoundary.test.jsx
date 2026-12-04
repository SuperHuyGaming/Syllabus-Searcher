import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, test, vi } from 'vitest';
import ErrorBoundary from './ErrorBoundary';

globalThis.React = React;

function Boom({ shouldThrow = true }) {
  if (shouldThrow) throw new Error('boom');
  return <div>Recovered content</div>;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const renderOpts = { onCaughtError: () => {}, onRecoverableError: () => {} };

describe('ErrorBoundary', () => {
  test('renders inline Alert when message prop is provided', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <ErrorBoundary message="Could not show this PDF">
        <Boom />
      </ErrorBoundary>,
      renderOpts
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Could not show this PDF: boom');
  });

  test('renders a friendly page fallback with a link home and resets on navigation', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <MemoryRouter initialEntries={['/broken']}>
        <Routes>
          <Route path="/" element={<div>Home page</div>} />
          <Route
            path="/broken"
            element={
              <ErrorBoundary resetKey="/broken">
                <Boom />
              </ErrorBoundary>
            }
          />
        </Routes>
      </MemoryRouter>,
      renderOpts
    );

    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeInTheDocument();
    expect(screen.getByText('boom')).toBeInTheDocument();
    const homeLink = screen.getByRole('link', { name: 'Back to home' });
    expect(homeLink).toHaveAttribute('href', '/');

    fireEvent.click(homeLink);
    expect(screen.getByText('Home page')).toBeInTheDocument();
  });

  test('resets when resetKey changes', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { rerender } = render(
      <ErrorBoundary resetKey="/a">
        <Boom shouldThrow />
      </ErrorBoundary>,
      renderOpts
    );
    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to home' })).toHaveAttribute('href', '/');

    rerender(
      <ErrorBoundary resetKey="/b">
        <Boom shouldThrow={false} />
      </ErrorBoundary>
    );
    expect(screen.getByText('Recovered content')).toBeInTheDocument();
  });
});
