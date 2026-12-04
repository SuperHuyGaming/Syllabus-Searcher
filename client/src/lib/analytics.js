import { useEffect } from 'react';

// First-party, anonymous usage analytics (api/src/routes/analytics.js). Sends page views and the
// time a page was actually visible; the admin Analytics tab and advertiser reports show the totals.
//
// The browser keeps a random visitor id (localStorage "bt-visitor", shared with the footer counter in
// visits.js) and a session that ends after 30 idle minutes (sessionStorage). No name, email or
// cookie leaves the browser. Nothing is sent on localhost, from automated browsers, when the
// browser asks not to be tracked (Global Privacy Control or Do Not Track), after the visitor
// opts out on /privacy, or on /admin pages.

const ENDPOINT = '/api/analytics';
const VISITOR_KEY = 'bt-visitor';
const SEEN_KEY = 'fms-seen';
const SESSION_KEY = 'fms-session';
const OPT_OUT_KEY = 'fms-analytics-optout';
const OWNER_KEY = 'fms-owner';
export const IDLE_MS = 30 * 60 * 1000;

function read(storage, key) {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function write(storage, key, value) {
  try {
    if (value === null) storage.removeItem(key);
    else storage.setItem(key, value);
  } catch {
    // Private mode or storage blocked: analytics just doesn't remember this visitor.
  }
}

export function isOptedOut(win = window) {
  return read(win.localStorage, OPT_OUT_KEY) === '1';
}

// A browser that has signed into /admin is the owner's (or an agent working in the owner's browser):
// it never counts as a visitor, here or in the footer counter.
export function isOwnerDevice(win = window) {
  return read(win.localStorage, OWNER_KEY) === '1';
}

export function markOwnerDevice(win = window) {
  write(win.localStorage, OWNER_KEY, '1');
}

export function setOptOut(optOut, win = window) {
  write(win.localStorage, OPT_OUT_KEY, optOut ? '1' : null);
}

// Whether the browser itself asks not to be tracked.
export function browserDeclines(win = window) {
  const nav = win.navigator || {};
  return nav.globalPrivacyControl === true || nav.doNotTrack === '1' || win.doNotTrack === '1';
}

export function analyticsAllowed(win = window) {
  const host = win.location?.hostname || '';
  if (!host || host === 'localhost' || host.startsWith('127.') || host === '[::1]') return false;
  if (win.navigator?.webdriver) return false;
  return !browserDeclines(win) && !isOptedOut(win) && !isOwnerDevice(win);
}

export function visitor(win = window) {
  let id = read(win.localStorage, VISITOR_KEY);
  if (!id) {
    id = win.crypto.randomUUID();
    write(win.localStorage, VISITOR_KEY, id);
  }
  const isNew = read(win.localStorage, SEEN_KEY) !== '1';
  write(win.localStorage, SEEN_KEY, '1');
  return { id, isNew };
}

// Marks activity now; true when this starts a new visit (first page, or 30+ idle minutes).
export function touchSession(now, win = window) {
  const last = Number(read(win.sessionStorage, SESSION_KEY));
  write(win.sessionStorage, SESSION_KEY, String(now));
  return !last || now - last > IDLE_MS;
}

// The site that sent the visitor here, host only ("google.com"), or "" for direct and internal visits.
export function referrerHost(win = window) {
  try {
    const host = new URL(win.document.referrer).hostname.replace(/^www\./, '');
    return host && host !== win.location.hostname ? host : '';
  } catch {
    return '';
  }
}

export function send(payload, win = window) {
  const body = JSON.stringify(payload);
  try {
    if (win.navigator.sendBeacon && win.navigator.sendBeacon(ENDPOINT, body)) return;
  } catch {
    // fall through to fetch
  }
  win.fetch?.(ENDPOINT, { method: 'POST', body, keepalive: true, headers: { 'Content-Type': 'text/plain' } }).catch(() => {});
}

export function trackAdminSignin(win = window) {
  if (analyticsAllowed(win)) send({ type: 'admin_signin', visitor: visitor(win).id }, win);
  markOwnerDevice(win);
}

// One page view per route, then the seconds it was visible, sent when the visitor leaves it.
export function useAnalytics(pathname) {
  useEffect(() => {
    if (typeof window === 'undefined' || !analyticsAllowed(window) || /^\/admin(\/|$)/.test(pathname)) return undefined;
    const { id, isNew } = visitor(window);
    const newSession = touchSession(Date.now(), window);
    send({ type: 'pageview', visitor: id, path: pathname, newSession, newVisitor: isNew, referrer: newSession ? referrerHost(window) : '' });

    let visibleSince = document.visibilityState === 'visible' ? Date.now() : null;
    let seconds = 0;
    const pause = () => {
      if (visibleSince !== null) seconds += (Date.now() - visibleSince) / 1000;
      visibleSince = null;
    };
    const flush = () => {
      pause();
      if (seconds >= 1) send({ type: 'engagement', visitor: id, seconds: Math.round(seconds) });
      seconds = 0;
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        visibleSince = Date.now();
        touchSession(Date.now(), window);
      } else {
        flush(); // the tab may never come back (closed on a phone), so report now
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', flush);
    return () => {
      flush();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', flush);
    };
  }, [pathname]);
}
