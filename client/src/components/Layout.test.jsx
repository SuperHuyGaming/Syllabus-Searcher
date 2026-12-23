import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Link, MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { ThemeProvider } from '@mui/material';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import Layout from './Layout';
import ErrorBoundary from './ErrorBoundary';
import Course from '../pages/Course';
import { api } from '../api';
import { theme } from '../theme';

globalThis.React = React;

vi.mock('../api', () => ({
  api: {
    schools: vi.fn().mockResolvedValue({
      schools: [
        { key: 'gmu', name: 'George Mason University', short: 'GMU', city: 'Fairfax, VA' },
        { key: 'unc', name: 'University of North Carolina at Chapel Hill', short: 'UNC', city: 'Chapel Hill, NC' },
      ],
    }),
    status: vi.fn().mockResolvedValue({ lastUpdated: null }),
    course: vi.fn(),
  },
}));

const visitCounts = vi.hoisted(() => ({ current: null }));
vi.mock('../lib/visits', () => ({
  useVisits: () => visitCounts.current,
}));

vi.mock('../lib/analytics', () => ({
  useAnalytics: () => {},
}));

function installMatchMedia(initialDark = false) {
  let dark = initialDark;
  const listeners = new Set();
  const mql = {
    media: '(prefers-color-scheme: dark)',
    get matches() {
      return dark;
    },
    addListener: (fn) => listeners.add(fn),
    removeListener: (fn) => listeners.delete(fn),
    addEventListener: (_, fn) => listeners.add(fn),
    removeEventListener: (_, fn) => listeners.delete(fn),
  };
  window.matchMedia = vi.fn().mockReturnValue(mql);
  return {
    setDark(next) {
      dark = next;
      const event = { matches: next, media: mql.media };
      for (const fn of listeners) fn(event);
    },
  };
}

function BackButton() {
  const navigate = useNavigate();
  return <button onClick={() => navigate(-1)}>Back</button>;
}

function renderLayout(entries = ['/']) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <ThemeProvider theme={theme} defaultMode="system">
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={entries}>
          <ErrorBoundary>
            <Routes>
              <Route element={<Layout />}>
                <Route index element={<div>Home stub</div>} />
                <Route path="courses/:code" element={<Course />} />
                <Route path="privacy" element={<Link to="/search">Go on</Link>} />
                <Route path="search" element={<><input aria-label="Search box" autoFocus /><BackButton /></>} />
              </Route>
            </Routes>
          </ErrorBoundary>
        </MemoryRouter>
      </QueryClientProvider>
    </ThemeProvider>
  );
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.classList.remove('light', 'dark');
});

afterEach(() => {
  cleanup();
});

describe('Theme menu', () => {
  test('defaults to System, updates live with OS preference, and persists Dark choice', () => {
    const media = installMatchMedia(false);
    const view = renderLayout();

    fireEvent.click(screen.getByRole('button', { name: 'Theme' }));
    expect(screen.getByRole('menuitemradio', { name: 'System' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('menuitemradio', { name: 'Light' })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('menuitemradio', { name: 'Dark' })).toHaveAttribute('aria-checked', 'false');

    // Follow OS preference live while on System.
    act(() => media.setDark(true));
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    act(() => media.setDark(false));
    expect(document.documentElement.classList.contains('dark')).toBe(false);

    // Choose Dark and verify persistence in localStorage across remounts.
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Dark' }));
    expect(localStorage.getItem('mui-mode')).toBe('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);

    view.unmount();
    renderLayout();
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Theme' }));
    expect(screen.getByRole('menuitemradio', { name: 'Dark' })).toHaveAttribute('aria-checked', 'true');
  });

  test('reads an existing stored mode from localStorage on load', () => {
    installMatchMedia(false);
    localStorage.setItem('mui-mode', 'dark');
    renderLayout();

    expect(document.documentElement.classList.contains('dark')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Theme' }));
    expect(screen.getByRole('menuitemradio', { name: 'Dark' })).toHaveAttribute('aria-checked', 'true');
  });
});

describe('Header and footer navigation', () => {
  test('the header links to Search syllabi and has no school picker or Professors/Courses links', async () => {
    renderLayout();
    expect(await screen.findByRole('link', { name: 'findmysyllabus home' })).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'School' })).not.toBeInTheDocument();
    const header = screen.getByRole('banner');
    expect(within(header).getByRole('link', { name: 'Search syllabi' })).toHaveAttribute('href', '/search');
    expect(within(header).queryByRole('link', { name: 'Professors' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Courses' })).not.toBeInTheDocument();
  });

  test('the footer links to Topics, Professors, Privacy and Copyright & removal, not Admin', async () => {
    renderLayout();
    const footerNav = await screen.findByRole('navigation', { name: 'Footer' });
    const links = within(footerNav).getAllByRole('link');
    expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
      ['Topics', '/topics'],
      ['Professors', '/professors'],
      ['Privacy', '/privacy'],
      ['Copyright & removal', '/copyright'],
    ]);
    expect(within(footerNav).getByRole('button', { name: 'Report a bug' })).toBeInTheDocument();
  });

  test('Report a bug button in the footer opens the bug report dialog', async () => {
    renderLayout();
    const footerNav = await screen.findByRole('navigation', { name: 'Footer' });
    fireEvent.click(within(footerNav).getByRole('button', { name: 'Report a bug' }));
    expect(await screen.findByRole('dialog', { name: 'Report a bug' })).toBeInTheDocument();
  });
});

describe('Opening another page', () => {
  test('starts at the top with focus in the page, and Back keeps the browser scroll position', async () => {
    window.scrollTo = vi.fn();
    renderLayout();
    const main = screen.getByRole('main');
    expect(main).not.toHaveFocus();
    expect(window.scrollTo).not.toHaveBeenCalled();

    const footer = await screen.findByRole('navigation', { name: 'Footer' });
    const link = within(footer).getByRole('link', { name: 'Privacy' });
    link.focus();
    fireEvent.click(link);
    await waitFor(() => expect(main).toHaveFocus());
    expect(window.scrollTo).toHaveBeenCalledTimes(1);
    expect(window.scrollTo).toHaveBeenCalledWith(0, 0);

    // A page that puts the cursor in its own search box keeps it there.
    fireEvent.click(screen.getByRole('link', { name: 'Go on' }));
    expect(await screen.findByLabelText('Search box')).toHaveFocus();
    expect(window.scrollTo).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await screen.findByRole('link', { name: 'Go on' });
    expect(window.scrollTo).toHaveBeenCalledTimes(2);
  });
});

describe('Footer visitor counts', () => {
  test('shows only the total; live and today are for admins', async () => {
    visitCounts.current = { live: 2, today: 14, total: 1234 };
    renderLayout();
    expect(await screen.findByText(/1,234 visitors\./)).toBeInTheDocument();
    expect(screen.queryByText(/here now/)).not.toBeInTheDocument();
    expect(screen.queryByText(/14 today/)).not.toBeInTheDocument();
    visitCounts.current = null;
  });
});

test('a malformed course link keeps the header and shows the normal invalid-course message', async () => {
  const err = new Error('Course code should look like "CS 310"');
  err.status = 400;
  api.course.mockRejectedValueOnce(err);
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    renderLayout(['/courses/CS%2']);
    expect(await screen.findByText('Course code should look like "CS 310"')).toBeInTheDocument();
    expect(screen.getByRole('banner')).toBeInTheDocument();
    expect(screen.queryByText(/Something went wrong/)).not.toBeInTheDocument();
  } finally {
    consoleError.mockRestore();
  }
});
