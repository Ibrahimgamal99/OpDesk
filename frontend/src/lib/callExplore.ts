import { useNavigate } from 'react-router-dom';
import { getUser } from '../auth';
import { CALL_STATUS_ORDER } from '../components/callStatus';

/**
 * Opening the calls behind a figure: every clickable card, metric, count and chart bar opens
 * Analytics -> Drilldown filtered to the calls it counted. One place for the link, so every
 * figure agrees on the filter names the drilldown reads (AnalyticsPanel turns the URL into the
 * drilldown's starting filters).
 */
export interface CallFilter {
  /** One call status, or several ("Answered" is a conversation: ANSWERED + DROPPED). */
  status?: string | readonly string[];
  direction?: 'IN' | 'OUT' | 'INTERNAL';
  /** A queue's extension. */
  queue?: string;
  /** An agent's extension. */
  agent?: string;
  /** 'queue' = calls that entered a queue; 'direct' = inbound calls that did not. */
  app?: 'queue' | 'direct';
  /** An outside number: the caller of an inbound call, the destination of an outbound one. */
  number?: string;
  /** The DID an inbound call came in on. */
  did?: string;
  /** The hour of day (0-23) the calls started. */
  hour?: number;
  /** The weekday the calls started: 0 = Monday .. 6 = Sunday. */
  dow?: number;
  /** A time-of-day window, 'HH:MM' to 'HH:MM'. */
  todFrom?: string;
  todTo?: string;
  /** The period (YYYY-MM-DD) when it is not the app's date range (the Dashboard's today, a
   *  chart's one day). Analytics adopts it on arrival. */
  from?: string;
  to?: string;
}

/** A conversation: what every answered count and answer rate counts. */
export const TALKED: readonly string[] = ['ANSWERED', 'DROPPED'];
/** "Failed" outbound calls: a wrong number (FAILURE) or a network failure (NETWORK_ERROR). */
export const FAILED: readonly string[] = ['FAILURE', 'NETWORK_ERROR'];
/** Every status that is not a conversation: the "unanswered" figures. */
export const NOT_TALKED: readonly string[] = CALL_STATUS_ORDER.filter((s) => !TALKED.includes(s));

export function callExplorerUrl(f: CallFilter): string {
  const p = new URLSearchParams({ tab: 'drilldown' });
  if (f.status) p.set('status', (typeof f.status === 'string' ? [f.status] : f.status).join(','));
  if (f.direction) p.set('direction', f.direction);
  if (f.queue) p.set('queue', f.queue);
  if (f.agent) p.set('agent', f.agent);
  if (f.app) p.set('app', f.app);
  if (f.number) p.set('number', f.number);
  if (f.did) p.set('did', f.did);
  if (f.hour !== undefined) p.set('hour', String(f.hour));
  if (f.dow !== undefined) p.set('dow', String(f.dow));
  if (f.todFrom && f.todTo) {
    p.set('tod_from', f.todFrom);
    p.set('tod_to', f.todTo);
  }
  if (f.from && f.to) {
    p.set('date_from', f.from);
    p.set('date_to', f.to);
  }
  return `/analytics?${p}`;
}

/**
 * Open these calls in the drilldown, or null where the reader has none (an agent has My
 * Performance only), so a figure stays plain for them.
 */
export function useOpenCalls(): ((f: CallFilter) => void) | null {
  const navigate = useNavigate();
  if (getUser()?.role === 'agent') return null;
  return (f) => navigate(callExplorerUrl(f));
}
