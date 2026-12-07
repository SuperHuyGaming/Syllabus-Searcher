import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import AnalyticsTab, { duration, monthName, reportCsv } from './AnalyticsTab';
import { api } from '../api';

globalThis.React = React;

vi.mock('../api', () => ({ api: { adminAnalytics: vi.fn() } }));
vi.mock('../lib/visits', () => ({ readVisits: vi.fn(async () => ({ live: 3, today: 12, total: 900 })) }));

const REPORT = {
  from: '2026-10-31',
  to: '2026-11-29',
  days: [
    { day: '2026-11-28', visitors: 3, visits: 4, pageViews: 9, avgSecondsPerVisit: 80, pagesPerVisit: 2.3, newVisitors: 2 },
    { day: '2026-11-29', visitors: 2, visits: 2, pageViews: 5, avgSecondsPerVisit: 125, pagesPerVisit: 2.5, newVisitors: 0 },
  ],
  totals: { pageViews: 14, visits: 6, visitors: 5, newVisitors: 2, engagedSeconds: 570, adminSignins: 1, avgSecondsPerVisit: 95, pagesPerVisit: 2.3 },
  months: [{ month: '2026-11', visitors: 4, visits: 6, pageViews: 14, avgSecondsPerVisit: 95, pagesPerVisit: 2.3, newVisitors: 2 }],
  pages: [{ key: 'course', count: 10 }, { key: 'home', count: 4 }],
  courses: [{ key: 'CS310', count: 6 }],
  referrers: [{ key: 'reddit.com', count: 3 }],
};

function renderTab() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AnalyticsTab token="admin-token" />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  api.adminAnalytics.mockResolvedValue(REPORT);
});
afterEach(cleanup);

describe('AnalyticsTab', () => {
  test('shows totals, the month table and top lists', async () => {
    renderTab();
    expect(await screen.findByText('Unique visitors this month')).toBeTruthy();
    expect(screen.getAllByText('14')).toHaveLength(2); // headline and month row
    expect(screen.getAllByText('1m 35s').length).toBeGreaterThan(0);
    const table = screen.getByRole('table', { name: 'Usage by month' });
    expect(within(table).getByText('Nov 2026')).toBeTruthy();
    expect(screen.getByText('CS310')).toBeTruthy();
    expect(screen.getByText('Course pages')).toBeTruthy();
    expect(screen.getByText('reddit.com')).toBeTruthy();
    expect(api.adminAnalytics).toHaveBeenCalledWith('admin-token', 30);
    // Live counts the public footer no longer shows.
    expect(await screen.findByText('Here now')).toBeTruthy();
    expect(screen.getByText('Visitors today')).toBeTruthy();
    expect(screen.getByText('900 all time')).toBeTruthy();
  });

  test('switching the range asks for that many days', async () => {
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: 'Last 90 days' }));
    await screen.findByText('Unique visitors this month');
    expect(api.adminAnalytics).toHaveBeenLastCalledWith('admin-token', 90);
  });

  test('says when nothing has been counted yet', async () => {
    api.adminAnalytics.mockResolvedValue({ ...REPORT, totals: { ...REPORT.totals, pageViews: 0 }, months: [] });
    renderTab();
    expect(await screen.findByText(/No visits counted in this range yet/)).toBeTruthy();
    expect(screen.getByText('No months yet.')).toBeTruthy();
  });

  test('formats durations, months and the CSV', () => {
    expect(duration(42)).toBe('42s');
    expect(duration(95)).toBe('1m 35s');
    expect(duration(3725)).toBe('1h 02m');
    expect(monthName('2026-11')).toBe('Nov 2026');
    const csv = reportCsv(REPORT).split('\n');
    expect(csv[0]).toBe('month,unique visitors,visits,page views,avg seconds per visit,pages per visit,new visitors');
    expect(csv[1]).toBe('2026-11,4,6,14,95,2.3,2');
    expect(csv[3]).toMatch(/^day,/);
    expect(csv[4]).toBe('2026-11-28,3,4,9,80,2.3,2');
  });
});
