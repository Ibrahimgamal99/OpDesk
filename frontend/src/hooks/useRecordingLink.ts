import { useCallback, useRef } from 'react';
import { fetchRecordingStreamLink, RecordingFetchError } from '../auth';

/** Ask for a new link this long before the old one lapses. */
const RENEW_MARGIN_MS = 60_000;

/**
 * Stream links for recordings (see fetchRecordingStreamLink). `load` asks the server for a
 * link on the first play or download and reuses it while it is fresh; `fresh: true` asks for
 * a new one (a link that lapsed, or one signed before a server restart). Nothing is fetched
 * until `load` is called: a page of call history must not ask for every recording on it.
 */
export function useRecordingLink() {
  const cacheRef = useRef<{ path: string; url: string; until: number } | null>(null);

  const load = useCallback(async (path: string, opts: { fresh?: boolean } = {}): Promise<string> => {
    const c = cacheRef.current;
    if (!opts.fresh && c && c.path === path && Date.now() < c.until) return c.url;
    let link: { url: string; expiresIn: number };
    try {
      link = await fetchRecordingStreamLink(path);
    } catch (e) {
      // Only a dropped connection is worth a second try.
      if (!(e instanceof RecordingFetchError) || e.status !== 0) throw e;
      link = await fetchRecordingStreamLink(path);
    }
    cacheRef.current = { path, url: link.url, until: Date.now() + link.expiresIn * 1000 - RENEW_MARGIN_MS };
    return link.url;
  }, []);

  return { load };
}

/** Save a recording under `filename` through a throwaway link. */
export function downloadRecordingUrl(url: string, filename: string): void {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
}
