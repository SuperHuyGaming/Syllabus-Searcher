import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ThemeProvider } from '@mui/material';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import Layout from './Layout';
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

function renderLayout() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <ThemeProvider theme={theme} defaultMode="system">
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/']}>
          <Routes>
            <Route element={<Layout />}>
              <Route index element={<div>Home stub</div>} />
            </Route>
          </Routes>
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
  test('the header has no school picker (the school is chosen on the home page) and hides Search/Professors/Courses links', async () => {
    renderLayout();
    expect(await screen.findByRole('link', { name: 'findmysyllabus home' })).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'School' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Search' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Professors' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Courses' })).not.toBeInTheDocument();
  });

  test('the footer links to Privacy, Copyright & removal, and Admin', async () => {
    renderLayout();
    const footerNav = await screen.findByRole('navigation', { name: 'Footer' });
    const links = within(footerNav).getAllByRole('link');
    expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
      ['Privacy', '/privacy'],
      ['Copyright & removal', '/copyright'],
      ['Admin', '/admin'],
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

describe('Footer visitor counts', () => {
  test('shows here now, today and the total', async () => {
    visitCounts.current = { live: 2, today: 14, total: 1234 };
    renderLayout();
    expect(await screen.findByText(/2 here now, 14 today, 1,234 visitors\./)).toBeInTheDocument();
    visitCounts.current = null;
  });

  test('leaves out today when the counter does not send it', async () => {
    visitCounts.current = { live: 1, total: 857 };
    renderLayout();
    expect(await screen.findByText(/1 here now, 857 visitors\./)).toBeInTheDocument();
    visitCounts.current = null;
  });
});
