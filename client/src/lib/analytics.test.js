import { describe, expect, test, vi } from 'vitest';
import {
  IDLE_MS,
  analyticsAllowed,
  browserDeclines,
  referrerHost,
  send,
  setOptOut,
  isOptedOut,
  touchSession,
  visitor,
} from './analytics';

function memoryStorage() {
  const data = new Map();
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
  };
}

function fakeWindow({ host = 'findmysyllabus.bentruong.dev', navigator = {}, referrer = '' } = {}) {
  let n = 0;
  return {
    location: { hostname: host },
    navigator,
    document: { referrer },
    localStorage: memoryStorage(),
    sessionStorage: memoryStorage(),
    crypto: { randomUUID: () => `00000000-0000-4000-8000-00000000000${n++}` },
    fetch: vi.fn(() => Promise.resolve()),
  };
}

describe('analytics client', () => {
  test('counts on the real site but not on localhost, in automated browsers, or when declined', () => {
    expect(analyticsAllowed(fakeWindow())).toBe(true);
    expect(analyticsAllowed(fakeWindow({ host: 'staging.findmysyllabus.bentruong.dev' }))).toBe(true);
    expect(analyticsAllowed(fakeWindow({ host: 'localhost' }))).toBe(false);
    expect(analyticsAllowed(fakeWindow({ host: '127.0.0.1' }))).toBe(false);
    expect(analyticsAllowed(fakeWindow({ navigator: { webdriver: true } }))).toBe(false);
    expect(analyticsAllowed(fakeWindow({ navigator: { globalPrivacyControl: true } }))).toBe(false);
    expect(analyticsAllowed(fakeWindow({ navigator: { doNotTrack: '1' } }))).toBe(false);
    expect(browserDeclines(fakeWindow({ navigator: { doNotTrack: '0' } }))).toBe(false);

    const win = fakeWindow();
    setOptOut(true, win);
    expect(isOptedOut(win)).toBe(true);
    expect(analyticsAllowed(win)).toBe(false);
    setOptOut(false, win);
    expect(analyticsAllowed(win)).toBe(true);
  });

  test('keeps one random visitor id and knows the first visit', () => {
    const win = fakeWindow();
    const first = visitor(win);
    const again = visitor(win);
    expect(first.isNew).toBe(true);
    expect(again).toEqual({ id: first.id, isNew: false });
    // An id made earlier by the footer counter is reused, but the visit still counts as new here once.
    const shared = fakeWindow();
    shared.localStorage.setItem('bt-visitor', 'abc');
    expect(visitor(shared)).toEqual({ id: 'abc', isNew: true });
  });

  test('a visit ends after 30 idle minutes', () => {
    const win = fakeWindow();
    expect(touchSession(1000, win)).toBe(true);
    expect(touchSession(1000 + IDLE_MS - 1, win)).toBe(false);
    expect(touchSession(1000 + 2 * IDLE_MS + 10, win)).toBe(true);
  });

  test('referrer is the outside site name only', () => {
    expect(referrerHost(fakeWindow({ referrer: 'https://www.google.com/search?q=cs310' }))).toBe('google.com');
    expect(referrerHost(fakeWindow({ referrer: 'https://findmysyllabus.bentruong.dev/courses/CS310' }))).toBe('');
    expect(referrerHost(fakeWindow({ referrer: '' }))).toBe('');
  });

  test('sends with sendBeacon, falling back to fetch', () => {
    const beacon = vi.fn(() => true);
    const win = fakeWindow({ navigator: { sendBeacon: beacon } });
    send({ type: 'pageview' }, win);
    expect(beacon).toHaveBeenCalledWith('/api/analytics', '{"type":"pageview"}');
    expect(win.fetch).not.toHaveBeenCalled();

    const refused = fakeWindow({ navigator: { sendBeacon: () => false } });
    send({ type: 'pageview' }, refused);
    expect(refused.fetch).toHaveBeenCalledWith('/api/analytics', expect.objectContaining({ method: 'POST', keepalive: true }));
  });
});
