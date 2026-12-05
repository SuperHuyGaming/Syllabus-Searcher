// After a deploy, a tab opened earlier may ask for a page file from the old build. Reload once to
// get the new build instead of showing an error; the timestamp stops a reload loop if the file
// is missing for another reason.
const KEY = 'fms-chunk-reload';
const WAIT_MS = 30 * 1000;

export function isStaleChunkError(error) {
  return /dynamically imported module|Importing a module script failed|error loading dynamically imported module/i
    .test(String(error?.message || error || ''));
}

export function reloadForNewVersion({ storage = window.sessionStorage, reload = () => window.location.reload(), now = Date.now() } = {}) {
  let last = 0;
  try {
    last = Number(storage.getItem(KEY)) || 0;
  } catch {
    // storage blocked: reload anyway, the browser's own history guards the loop
  }
  if (last && now - last < WAIT_MS) return false;
  try {
    storage.setItem(KEY, String(now));
  } catch {
    // ignore
  }
  reload();
  return true;
}
