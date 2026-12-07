import { useEffect, useState } from 'react';
import { isOptedOut, isOwnerDevice } from './analytics';

// Visitor counter shared with bentruong.dev (a Cloudflare Worker at /api/visits).
// A random visitor ID in localStorage counts toward the total once its visit has lasted 10 seconds
// (the Worker measures that); a random session ID in sessionStorage sends a heartbeat every 30s
// while the tab is visible, which is what 'here now' counts. Nothing personal is sent or stored.
// Only runs on the production hostname, so local dev, tests and staging never add to the numbers.
// Automated browsers, bots, the owner's own browsers (signed into /admin) and visitors who opted out
// on /privacy only read the numbers.
const API = 'https://bentruong.dev/api/visits';
const HEARTBEAT_MS = 30000;
const COUNTED_AFTER_MS = 10500; // just past the Worker's 10-second mark
const BOT = /bot|crawl|spider|slurp|headless|lighthouse|preview|facebookexternalhit/i;

function storedId(storage, key) {
  try {
    let v = storage.getItem(key);
    if (!v) {
      v = crypto.randomUUID();
      storage.setItem(key, v);
    }
    return v;
  } catch {
    return crypto.randomUUID();
  }
}

// Read-only counts for the admin page ("here now" and "today" are shown only there).
export async function readVisits(site, fetchImpl = fetch) {
  const res = await fetchImpl(`${API}?site=${encodeURIComponent(site)}`);
  return res.ok ? res.json() : null;
}

export function countsAsVisitor(win = window) {
  const nav = win.navigator || {};
  return !nav.webdriver && !BOT.test(nav.userAgent || '') && !isOwnerDevice(win) && !isOptedOut(win);
}

export function useVisits(site, productionHost) {
  const [counts, setCounts] = useState(null);
  useEffect(() => {
    if (typeof window === 'undefined' || window.location.hostname !== productionHost) return undefined;
    let stopped = false;
    const show = (r) =>
      r
        .then((res) => (res.ok ? res.json() : null))
        .then((d) => d && !stopped && setCounts(d))
        .catch(() => {});

    if (!countsAsVisitor(window)) {
      show(fetch(`${API}?site=${encodeURIComponent(site)}`));
      return () => {
        stopped = true;
      };
    }

    const visitor = storedId(window.localStorage, 'bt-visitor');
    const session = storedId(window.sessionStorage, 'bt-session');
    const ping = () =>
      show(
        fetch(API, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ site, visitor, session, path: window.location.pathname }),
        })
      );
    const whenVisible = () => document.visibilityState === 'visible' && ping();
    ping();
    const counted = setTimeout(whenVisible, COUNTED_AFTER_MS);
    const timer = setInterval(whenVisible, HEARTBEAT_MS);
    document.addEventListener('visibilitychange', whenVisible);
    return () => {
      stopped = true;
      clearTimeout(counted);
      clearInterval(timer);
      document.removeEventListener('visibilitychange', whenVisible);
    };
  }, [site, productionHost]);
  return counts;
}
