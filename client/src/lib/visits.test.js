import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { countsAsVisitor, useVisits } from './visits';
import { markOwnerDevice, setOptOut } from './analytics';

const HOST = 'findmysyllabus.bentruong.dev';
const fakeWin = (nav = {}) => ({ navigator: { userAgent: 'Mozilla/5.0 Chrome/141.0', ...nav }, localStorage: window.localStorage });

describe('countsAsVisitor', () => {
  afterEach(() => window.localStorage.clear());

  test('a normal browser counts', () => {
    expect(countsAsVisitor(fakeWin())).toBe(true);
  });

  test('automated browsers and bots do not', () => {
    expect(countsAsVisitor(fakeWin({ webdriver: true }))).toBe(false);
    expect(countsAsVisitor(fakeWin({ userAgent: 'Mozilla/5.0 HeadlessChrome/141.0' }))).toBe(false);
    expect(countsAsVisitor(fakeWin({ userAgent: 'Googlebot/2.1' }))).toBe(false);
  });

  test("the owner's browser and opted-out visitors do not", () => {
    markOwnerDevice();
    expect(countsAsVisitor(fakeWin())).toBe(false);
    window.localStorage.clear();
    setOptOut(true);
    expect(countsAsVisitor(fakeWin())).toBe(false);
  });
});

describe('useVisits', () => {
  let fetchMock;
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fetchMock = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ live: 1, today: 2, total: 3 }) }));
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('location', { ...window.location, hostname: HOST, pathname: '/' });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    window.localStorage.clear();
  });

  test('a visitor pings now and again after 10 seconds, so the visit counts', async () => {
    const { result } = renderHook(() => useVisits('syllabus', HOST));
    await waitFor(() => expect(result.current).toEqual({ live: 1, today: 2, total: 3 }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1].method).toBe('POST');
    vi.advanceTimersByTime(11000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test("the owner's browser only reads the numbers", async () => {
    markOwnerDevice();
    const { result } = renderHook(() => useVisits('syllabus', HOST));
    await waitFor(() => expect(result.current).toEqual({ live: 1, today: 2, total: 3 }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('https://bentruong.dev/api/visits?site=syllabus');
    expect(fetchMock.mock.calls[0][1]).toBeUndefined();
    vi.advanceTimersByTime(60000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
