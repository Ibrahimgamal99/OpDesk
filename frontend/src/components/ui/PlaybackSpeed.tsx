import { useEffect, useSyncExternalStore, type RefObject } from 'react';

export interface PlaybackSpeedProps {
  /** The player's audio element; the picked speed is applied to it. */
  audioRef: RefObject<HTMLAudioElement | null>;
  /** Names the button for assistive tech, given the current rate. Translated at the call site
   *  (ui/ carries no i18n dependency). */
  label: (rate: number) => string;
  className?: string;
}

/** The speeds a click cycles through. */
const RATES = [1, 1.25, 1.5, 2] as const;
const STORAGE_KEY = 'opdesk.playbackRate';

function readStored(): number {
  try {
    const v = Number(localStorage.getItem(STORAGE_KEY));
    return (RATES as readonly number[]).includes(v) ? v : 1;
  } catch {
    return 1;
  }
}

// One speed for every player on the page (Call History has one per row), remembered per
// browser, so a picked speed carries to the next recording opened.
let current = readStored();
const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
function setRate(rate: number) {
  current = rate;
  try { localStorage.setItem(STORAGE_KEY, String(rate)); } catch { /* not remembered */ }
  listeners.forEach(fn => fn());
}

/**
 * The recording speed button (1× → 1.25× → 1.5× → 2× → 1×), beside a player's seek bar.
 * The browser keeps the voice's pitch.
 */
export function PlaybackSpeed({ audioRef, label, className }: PlaybackSpeedProps) {
  const rate = useSyncExternalStore(subscribe, () => current);

  // defaultPlaybackRate survives a new src; playbackRate changes the one playing now.
  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    el.defaultPlaybackRate = rate;
    el.playbackRate = rate;
  }, [audioRef, rate]);

  const next = () => setRate(RATES[(RATES.indexOf(rate as typeof RATES[number]) + 1) % RATES.length]);
  const text = label(rate);

  return (
    <button
      type="button"
      className={`btn btn-ghost btn-sm ui-playback-speed u-mono${className ? ` ${className}` : ''}`}
      onClick={e => { e.stopPropagation(); next(); }}
      title={text}
      aria-label={text}
    >
      {rate}×
    </button>
  );
}
