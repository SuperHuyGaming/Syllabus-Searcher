import { describe, expect, test, vi } from 'vitest';
import { isStaleChunkError, reloadForNewVersion } from './staleChunk';

function memory() {
  const data = {};
  return { getItem: (k) => data[k] ?? null, setItem: (k, v) => { data[k] = v; } };
}

describe('stale page files after a deploy', () => {
  test('recognizes the browser errors for a missing page file', () => {
    expect(isStaleChunkError(new TypeError('Failed to fetch dynamically imported module: https://x/assets/Upload-BuQYIFqa.js'))).toBe(true);
    expect(isStaleChunkError(new TypeError('Importing a module script failed.'))).toBe(true);
    expect(isStaleChunkError(new Error('Cannot read properties of undefined'))).toBe(false);
  });

  test('reloads once, then not again within 30 seconds', () => {
    const storage = memory();
    const reload = vi.fn();
    expect(reloadForNewVersion({ storage, reload, now: 1000 })).toBe(true);
    expect(reloadForNewVersion({ storage, reload, now: 20000 })).toBe(false);
    expect(reloadForNewVersion({ storage, reload, now: 40000 })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });
});
