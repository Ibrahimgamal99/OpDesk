import { useCallback, useEffect, useState } from 'react';
import { analyticsGet } from '../components/analyticsUtils';

/**
 * Analytics page layouts: which sections / columns a page shows, and in what order. The ids
 * are the backend's catalog (services/analytics-layout.ts); a page renders its items in the
 * order the layout gives and skips the hidden ones. Only what is shown changes.
 */
export type LayoutPage = 'overview' | 'queues' | 'agents';
export interface LayoutItem { id: string; shown: boolean }
export type LayoutSource = 'user' | 'group' | 'default' | 'builtin';

/** Every page's item ids, built-in order, with their i18n key and English fallback. */
export const LAYOUT_ITEMS: Record<LayoutPage, Array<{ id: string; key: string; fallback: string }>> = {
  overview: [
    { id: 'summary', key: 'analytics.layout.items.summary', fallback: 'Headline figures' },
    { id: 'directions', key: 'analytics.layout.items.directions', fallback: 'Inbound and outbound' },
    { id: 'queueService', key: 'analytics.overview.queueService', fallback: 'Queue service' },
    { id: 'dailyCharts', key: 'analytics.layout.items.dailyCharts', fallback: 'Calls per day (by direction, inbound outcomes)' },
    { id: 'byDid', key: 'analytics.overview.byDid', fallback: 'Inbound calls by DID' },
    { id: 'byHour', key: 'analytics.overview.byHour', fallback: 'Calls by hour of day' },
  ],
  queues: [
    { id: 'queueCards', key: 'analytics.layout.items.queueCards', fallback: 'One card per queue' },
    { id: 'compare', key: 'analytics.layout.items.queueCompare', fallback: 'Queues side by side' },
    { id: 'detail', key: 'analytics.queues.detailTitle', fallback: 'Queue detail' },
  ],
  agents: [
    { id: 'total_calls', key: 'analytics.queues.total', fallback: 'Total' },
    { id: 'answered_calls', key: 'metrics.answered', fallback: 'Answered' },
    { id: 'inbound_calls', key: 'direction.inbound', fallback: 'Inbound' },
    { id: 'outbound_calls', key: 'direction.outbound', fallback: 'Outbound' },
    { id: 'internal_calls', key: 'direction.internal', fallback: 'Internal' },
    { id: 'missed_calls', key: 'analytics.agents.missed', fallback: 'Missed' },
    { id: 'aht_secs', key: 'metrics.aht', fallback: 'AHT' },
    { id: 'sla_contribution_pct', key: 'analytics.agents.slaContrib', fallback: 'SLA' },
    { id: 'trend', key: 'analytics.layout.items.trend', fallback: '7-day trend' },
  ],
};

export function builtinLayout(page: LayoutPage): LayoutItem[] {
  return LAYOUT_ITEMS[page].map((i) => ({ id: i.id, shown: true }));
}

/** Page -> the layout the server resolved for the signed-in user (cached; never a failure). */
const cache = new Map<LayoutPage, Promise<{ items: LayoutItem[]; source: LayoutSource }>>();
const listeners = new Set<() => void>();

/** Forget a page's layout (after Customize saved one) and let the screens read it again. */
export function invalidateLayout(page: LayoutPage): void {
  cache.delete(page);
  listeners.forEach((fn) => fn());
}

/**
 * The visible item ids of `page`, in order. The built-in layout while loading or when the
 * read fails, so a page always draws.
 */
export function useLayout(page: LayoutPage): { order: string[]; source: LayoutSource } {
  const [state, setState] = useState<{ items: LayoutItem[]; source: LayoutSource }>(() => ({ items: builtinLayout(page), source: 'builtin' }));
  const [version, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((v) => v + 1), []);
  useEffect(() => {
    listeners.add(bump);
    return () => { listeners.delete(bump); };
  }, [bump]);
  useEffect(() => {
    let live = true;
    let p = cache.get(page);
    if (!p) {
      p = analyticsGet<{ items: LayoutItem[]; source: LayoutSource }>(`/api/analytics/layout?page=${page}`);
      cache.set(page, p);
      p.catch(() => cache.delete(page));
    }
    p.then((v) => {
      if (!live) return;
      // A missing or empty answer is the built-in page, never a blank one.
      const items = Array.isArray(v?.items) && v.items.length ? v.items : builtinLayout(page);
      setState({ items, source: v?.source ?? 'builtin' });
    }).catch(() => undefined);
    return () => { live = false; };
  }, [page, version]);
  return { order: state.items.filter((i) => i.shown).map((i) => i.id), source: state.source };
}
