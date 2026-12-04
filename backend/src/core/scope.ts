/**
 * Who may see what. Pure rules over the lists core/security.ts loads into the principal.
 *
 * Two scopes, deliberately different:
 *
 *   HISTORY  call log, recordings, journey, VAD, notifications, analytics. Dated: each
 *            extension and queue comes with the periods it is in scope, and a call leg
 *            counts only when it started inside one (core/security loads them).
 *            admin / API key: everything (null), unless the key was limited.
 *            supervisor:      what their grants cover (groups, queues, extensions), own ext.
 *            agent:           their OWN extension only. Group membership lets a team see each
 *                             other work; it does not let one agent read another's call record.
 *
 *   LIVE     Extensions / Queues / Active-calls panels and every WS state frame.
 *            admin / API key: everything (null).
 *            supervisor:      what their grants cover now.
 *            agent:           own extension + their current team, colleagues as presence only.
 *
 *   CONTROL  state changes and call control: admin any; supervisor the grants that allow
 *            control; agent their own extension.
 *
 * `null` always means unrestricted; an empty list means nothing. Functions accept either a
 * request Principal or a WS ConnectionScope (both carry the same keys).
 */

import { HttpError } from '../api/http-error';
import type { Row } from '../db/pool';
import { extFromInterface } from './member-interface';
import { isoformat } from './py';

// ---------------------------------------------------------------------------
// Periods (dated scope)
// ---------------------------------------------------------------------------

/** A period as local 'YYYY-MM-DD HH:MM:SS' strings, [from, to); null = unbounded on that side. */
export type Period = [from: string | null, to: string | null];

/**
 * The periods behind a principal's history lists. A queue in `queue_full` was granted directly
 * (the whole queue); any other queue comes through a group, so a call there that an agent
 * outside the scope answered is counted but not shown.
 */
export interface HistoryWindows {
  ext: Record<string, Period[]>;
  queue: Record<string, Period[]>;
  queue_full: string[];
}

/** A DATETIME (Date or string) as 'YYYY-MM-DD HH:MM:SS'; null for nothing. */
export function sqlTs(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : isoformat(v, ' ').slice(0, 19);
  return String(v).replace('T', ' ').slice(0, 19);
}

/** Whether `at` falls in one of the periods. No periods known = no time limit. */
export function periodsCover(periods: Period[] | null | undefined, at: unknown): boolean {
  if (!periods) return true;
  const t = sqlTs(at);
  return periods.some(([from, to]) => (t === null ? !from && !to : (!from || t >= from) && (!to || t < to)));
}

/** True when none of the periods limits anything (the usual case: nobody moved). */
export function isUnbounded(periods: Period[] | null | undefined): boolean {
  return !periods || periods.some(([from, to]) => !from && !to);
}

// A history list may carry the periods of its keys (analytics passes the lists through many
// layers; the periods travel with them instead of through every signature).
const PERIODS = Symbol('periods');
const FULL = Symbol('fullQueues');
type WithPeriods = string[] & { [PERIODS]?: Record<string, Period[]>; [FULL]?: string[] };

/**
 * `list` carrying `periods` and, for a queue list, the directly granted (whole) queues. Not
 * copied by spread or map: read them before copying.
 */
export function withPeriods(list: string[], periods: Record<string, Period[]> | null | undefined, full?: string[] | null): string[] {
  if (periods) Object.defineProperty(list, PERIODS, { value: periods, enumerable: false });
  if (full) Object.defineProperty(list, FULL, { value: full, enumerable: false });
  return list;
}

/** The whole-queue grants a queue list carries; null = every queue in it is whole. */
export function fullQueuesOf(list: readonly unknown[] | null | undefined): string[] | null {
  return (list as WithPeriods | null | undefined)?.[FULL] ?? null;
}

/** The periods a history list carries, if any. */
export function periodsOf(list: readonly unknown[] | null | undefined): Record<string, Period[]> | null {
  return (list as WithPeriods | null | undefined)?.[PERIODS] ?? null;
}

/** `key` is in the history list at time `at` (null list = unrestricted). */
export function inScopeAt(list: readonly unknown[] | null | undefined, key: unknown, at: unknown): boolean {
  if (list === null || list === undefined) return true;
  const k = String(key ?? '').trim();
  if (!list.map(String).includes(k)) return false;
  return periodsCover(periodsOf(list)?.[k], at);
}

/** The keys the rules read: a Principal or a ws-manager ConnectionScope. */
export interface ScopeLike {
  role?: string | null;
  extension?: string | null;
  api_key?: boolean;
  allowed_agent_extensions?: string[] | null;
  allowed_queue_names?: string[] | null;
  live_agent_extensions?: string[] | null;
  live_queue_names?: string[] | null;
  history_windows?: HistoryWindows | null;
  control_agent_extensions?: string[] | null;
  presence_only?: boolean;
}

/** Admins, and API keys the admin did not limit (null lists), see everything. */
export function isUnrestricted(p: ScopeLike | null | undefined): boolean {
  if (!p) return false;
  if (p.api_key) return p.allowed_agent_extensions === null || p.allowed_agent_extensions === undefined;
  return p.role === 'admin';
}

function asList(v: string[] | null | undefined): string[] | null {
  // undefined (a key that was never loaded) denies; only an explicit null is unrestricted.
  if (v === null) return null;
  return (v || []).map(String);
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

/**
 * Extensions whose call history `p` may read. null = no filter. The list carries the periods
 * (periodsOf): an extension's calls are theirs only when the leg started inside one of them.
 */
export function historyExtensions(p: ScopeLike): string[] | null {
  if (isUnrestricted(p)) return null;
  const periods = p.history_windows?.ext ?? null;
  if (p.role === 'agent' && !periods) {
    const ext = String(p.extension ?? '').trim();
    return ext ? [ext] : [];
  }
  return withPeriods(periods ? Object.keys(periods) : (asList(p.allowed_agent_extensions) ?? []), periods);
}

/** Queues whose history `p` may read (with their periods). null = no filter; agents get none. */
export function historyQueues(p: ScopeLike): string[] | null {
  if (isUnrestricted(p)) return null;
  if (p.role === 'agent') return [];
  const periods = p.history_windows?.queue ?? null;
  return withPeriods(periods ? Object.keys(periods) : (asList(p.allowed_queue_names) ?? []), periods, p.history_windows?.queue_full ?? null);
}

/** Directly granted queues (whole queue); null = all. */
export function fullQueues(p: ScopeLike): string[] | null {
  if (isUnrestricted(p)) return null;
  return p.history_windows?.queue_full ?? (p.role === 'agent' ? [] : (asList(p.allowed_queue_names) ?? []));
}

export function canSeeExtensionHistory(p: ScopeLike, ext: unknown, at: unknown = null): boolean {
  return inScopeAt(historyExtensions(p), ext, at);
}

/**
 * The extension a channel belongs to: `PJSIP/101-0000002a` -> 101, `SIP/101-...` -> 101,
 * `Local/101@from-queue-0001;1` -> 101. null for anything without one.
 */
export function channelExtension(channel: unknown): string | null {
  const s = String(channel ?? '').trim();
  if (!s) return null;
  const m = /^[A-Za-z0-9_]+\/([^-@;/]+)/.exec(s);
  return m ? m[1] : null;
}

/** Every extension a CDR/CEL leg touches: src, dst, cnum, and the channels' extensions. */
export function legExtensions(leg: Row): Set<string> {
  const out = new Set<string>();
  for (const key of ['src', 'dst', 'cnum']) {
    const v = leg[key];
    if (v !== null && v !== undefined && String(v).trim()) out.add(String(v).trim());
  }
  for (const key of ['channel', 'dstchannel']) {
    const ext = channelExtension(leg[key]);
    if (ext) out.add(ext);
  }
  return out;
}

/** A leg someone picked up: answered, with a party on the far end (not an IVR or MOH answer). */
function answeredLeg(leg: Row): boolean {
  return String(leg.disposition ?? '').toUpperCase() === 'ANSWERED' && channelExtension(leg.dstchannel) !== null;
}

/**
 * An agent's own call (their Call History, db CallLogQuery.handledOnly): one of their legs
 * was answered (they placed it or took it, before a transfer too), or nobody answered at all
 * (missed, abandoned). A call a colleague answered after it rang them is not theirs.
 */
function agentHandled(allowed: string[], legs: Row[]): boolean {
  // The extensions the SQL matches a leg on (db cdrExtensionMatch): both channels and src.
  const mine = (leg: Row) =>
    [channelExtension(leg.channel), channelExtension(leg.dstchannel), String(leg.src ?? '').trim()].some(
      (ext) => !!ext && inScopeAt(allowed, ext, leg.calldate),
    );
  const all = legs || [];
  if (all.some((leg) => String(leg.disposition ?? '').toUpperCase() === 'ANSWERED' && mine(leg))) return true;
  return !all.some(answeredLeg) && all.some(mine);
}

/**
 * Authorize a single-call read (journey, VAD, recording audio) against the history scope.
 *
 * Those endpoints take a call id straight from the client; filtering only the list would
 * let anyone holding an id read any call. Passes when some leg's src/dst/channel/dstchannel
 * extension is in scope and the leg started inside that extension's period. No legs (call not
 * found) is a denial for scoped users, never a fall-through.
 */
export function assertCallVisible(p: ScopeLike, legs: Row[]): void {
  if (callVisible(p, legs)) return;
  throw new HttpError(403, 'Not allowed to view this call');
}

/** Whether `p` may open this call (see assertCallVisible). */
export function callVisible(p: ScopeLike, legs: Row[]): boolean {
  const allowed = historyExtensions(p);
  if (allowed === null) return true;
  if (p.role === 'agent' && !p.api_key) return agentHandled(allowed, legs);
  for (const leg of legs || []) {
    for (const ext of legExtensions(leg)) if (inScopeAt(allowed, ext, leg.calldate)) return true;
  }
  // A call that entered one of the supervisor's queues is theirs, answered or not (an
  // abandoned caller reached no agent): the same rule as the Call History list. Through a
  // group's queue, a call an agent outside the scope answered is only counted, not opened.
  const queues = historyQueues(p) ?? [];
  if (!queues.length) return false;
  const full = new Set(fullQueues(p) ?? []);
  const answered = (legs || []).some((l) => String(l.disposition ?? '').toUpperCase() === 'ANSWERED' && channelExtension(l.dstchannel) !== null);
  for (const leg of legs || []) {
    const inQueue = String(leg.lastapp ?? '') === 'Queue' || String(leg.dcontext ?? '') === 'ext-queues';
    const q = String(leg.dst ?? '');
    if (inQueue && inScopeAt(queues, q, leg.calldate) && (full.has(q) || !answered)) return true;
  }
  return false;
}


/**
 * Whether `p` may hear this call: its recording, its voice analysis, its call quality. Seeing
 * a call (callVisible) is not enough. A queue that rang an agent who let it go still writes a
 * leg for them, so the call is in their history (a ring they missed), but the conversation
 * belongs to whoever took it. Once someone answered, one of the viewer's extensions must have
 * been on an answered leg, or the call came in through a queue granted to them directly.
 * Unanswered calls follow callVisible.
 */
export function recordingVisible(p: ScopeLike, legs: Row[]): boolean {
  const allowed = historyExtensions(p);
  if (allowed === null) return true;
  if (!callVisible(p, legs)) return false;
  const answered = (legs || []).filter(answeredLeg);
  if (!answered.length) return true;
  for (const leg of answered) {
    for (const ext of legExtensions(leg)) if (inScopeAt(allowed, ext, leg.calldate)) return true;
  }
  const queues = historyQueues(p) ?? [];
  const full = new Set(fullQueues(p) ?? []);
  return (legs || []).some((leg) => {
    const inQueue = String(leg.lastapp ?? '') === 'Queue' || String(leg.dcontext ?? '') === 'ext-queues';
    const q = String(leg.dst ?? '');
    return inQueue && full.has(q) && inScopeAt(queues, q, leg.calldate);
  });
}

export function assertRecordingVisible(p: ScopeLike, legs: Row[]): void {
  if (recordingVisible(p, legs)) return;
  throw new HttpError(403, 'Not allowed to view this call');
}

/**
 * _analytics_scope: [queues, extensions] filters for analytics. Agents get a 403; admin
 * (null, null); a supervisor their groups' lists.
 */
export function analyticsScope(p: ScopeLike): [string[] | null, string[] | null] {
  if (p.role === 'agent' && !p.api_key) throw new HttpError(403, 'Agents do not have access to analytics');
  if (isUnrestricted(p)) return [null, null];
  return [historyQueues(p) ?? [], historyExtensions(p) ?? []];
}

// ---------------------------------------------------------------------------
// Control
// ---------------------------------------------------------------------------

/**
 * Whether `p` may act on extension `ext`: change its state (break, DND, queue login), hang up,
 * transfer or take over its calls, dial from it. Admin: any. Everyone: their own. Supervisor
 * (or a limited API key): the extensions of their assignments that allow control -- a view-only
 * assignment shows and lets them listen, never act. Agents: only their own.
 */
export function canControlExtension(p: ScopeLike | null | undefined, ext: unknown): boolean {
  if (!p) return false;
  const e = String(ext ?? '').trim();
  if (!e) return false;
  if (isUnrestricted(p)) return true;
  const own = String(p.extension ?? '').trim();
  if (own && own === e) return true;
  if (p.role === 'agent' && !p.api_key) return false;
  // A scope built without a control list (never loaded) controls what it sees live.
  const list = p.control_agent_extensions === undefined ? liveExtensions(p) : p.control_agent_extensions;
  return list === null || list.map(String).includes(e);
}

/** The extensions `p` may act on (null = any). */
export function controlExtensions(p: ScopeLike): string[] | null {
  if (isUnrestricted(p)) return null;
  const list = p.control_agent_extensions === undefined ? liveExtensions(p) : p.control_agent_extensions;
  if (list === null) return null;
  const out = list.map(String);
  const own = String(p.extension ?? '').trim();
  if (own && !out.includes(own)) out.unshift(own);
  return out;
}

// ---------------------------------------------------------------------------
// Live
// ---------------------------------------------------------------------------

/** Extensions `p` may see live. null = all. Falls back to the history list when no live list was loaded. */
export function liveExtensions(p: ScopeLike): string[] | null {
  if (isUnrestricted(p)) return null;
  if (p.live_agent_extensions !== undefined) return asList(p.live_agent_extensions);
  return historyExtensions(p);
}

/** Queues `p` may see live. null = all. */
export function liveQueues(p: ScopeLike): string[] | null {
  if (isUnrestricted(p)) return null;
  if (p.live_queue_names !== undefined) return asList(p.live_queue_names);
  return historyQueues(p);
}

export function canSeeExtensionLive(p: ScopeLike, ext: unknown): boolean {
  const allowed = liveExtensions(p);
  return allowed === null || allowed.includes(String(ext ?? '').trim());
}

export function canSeeQueueLive(p: ScopeLike, queue: unknown): boolean {
  const allowed = liveQueues(p);
  return allowed === null || allowed.includes(String(queue ?? '').trim());
}

type Dict = Record<string, unknown>;

function isDict(v: unknown): v is Dict {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Map);
}

function pickKeys(obj: unknown, keep: (key: string, value: unknown) => boolean): unknown {
  if (obj instanceof Map) {
    const out = new Map<unknown, unknown>();
    for (const [k, v] of obj) if (keep(String(k), v)) out.set(k, v);
    return out;
  }
  if (!isDict(obj)) return obj;
  const out: Dict = {};
  for (const [k, v] of Object.entries(obj)) if (keep(k, v)) out[k] = v;
  return out;
}

function sizeOf(obj: unknown): number {
  if (obj instanceof Map) return obj.size;
  return isDict(obj) ? Object.keys(obj).length : 0;
}

function valuesOf(obj: unknown): unknown[] {
  if (obj instanceof Map) return [...obj.values()];
  return isDict(obj) ? Object.values(obj) : [];
}

const PRESENCE_EXTENSION_KEYS = ['extension', 'name', 'status', 'dnd'];
const PRESENCE_AGENT_KEYS = ['extension', 'state', 'reason_code', 'is_agent', 'queue_logged_in', 'dnd', 'signed_off'];
const QUEUE_SUMMARY_KEYS = ['extension', 'name', 'calls_waiting', 'longest_wait_secs', 'sla_secs'];

function onlyKeys(v: unknown, keys: string[]): unknown {
  if (!isDict(v)) return v;
  const out: Dict = {};
  for (const k of keys) if (k in v) out[k] = v[k];
  return out;
}

/**
 * An agent's view of their team: colleagues as presence only (state, break reason, DND) --
 * no caller, no contact name, no call details or timers -- and queues as the waiting count and
 * longest wait, with no waiting caller and no other member. Their own extension stays whole.
 * Done here, on the server, so none of it ever reaches the browser.
 */
function presenceOnly(out: Dict, own: string): void {
  const mine = (k: string) => !!own && k === own;
  const memberMine = (iface: unknown) => mine(extFromInterface(String(iface ?? '')));
  const mapValues = (obj: unknown, fn: (k: string, v: unknown) => unknown): unknown => {
    if (obj instanceof Map) return new Map([...obj].map(([k, v]) => [k, fn(String(k), v)]));
    if (!isDict(obj)) return obj;
    return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, fn(k, v)]));
  };
  if ('extensions' in out) out.extensions = mapValues(out.extensions, (k, v) => (mine(k) ? v : onlyKeys(v, PRESENCE_EXTENSION_KEYS)));
  if ('agent_states' in out) out.agent_states = mapValues(out.agent_states, (k, v) => (mine(k) ? v : onlyKeys(v, PRESENCE_AGENT_KEYS)));
  if ('active_calls' in out) out.active_calls = pickKeys(out.active_calls, (k) => mine(k));
  if ('queue_entries' in out) out.queue_entries = {};
  if ('queue_members' in out) out.queue_members = pickKeys(out.queue_members, (_k, v) => isDict(v) && memberMine(v.interface));
  if ('queues' in out) {
    out.queues = mapValues(out.queues, (_k, q) => {
      if (!isDict(q)) return q;
      const members = isDict(q.members) ? pickKeys(q.members, (iface) => memberMine(iface)) : {};
      return { ...(onlyKeys(q, QUEUE_SUMMARY_KEYS) as Dict), members };
    });
  }
}

/**
 * Narrow a live state snapshot (the WS `State`: extensions, active_calls, queues,
 * queue_members, queue_entries, agent_states, stats) to what `p` may see live. Keys keyed
 * by extension or queue are filtered; member/entry rows by their `queue`; `stats` is
 * recomputed from what is left. Unknown keys pass through. Returns the same object when
 * the principal is unrestricted.
 */
export function filterLiveState<T extends Dict>(p: ScopeLike, state: T): T {
  const exts = liveExtensions(p);
  const queues = liveQueues(p);
  if (exts === null && queues === null && !p.presence_only) return state;
  const extOk = (k: string) => exts === null || exts.includes(k);
  const queueOk = (k: unknown) => queues === null || queues.includes(String(k ?? ''));
  const out: Dict = { ...state };
  for (const key of ['extensions', 'active_calls', 'agent_states']) {
    if (key in out) out[key] = pickKeys(out[key], (k) => extOk(k));
  }
  // A queue's members are only the viewer's own team: another group's agent who also serves
  // the queue is not theirs to see.
  const memberOk = (iface: unknown) => extOk(extFromInterface(String(iface ?? '')));
  if ('queues' in out) {
    out.queues = pickKeys(out.queues, (k) => queueOk(k));
    if (exts !== null && isDict(out.queues)) {
      const queuesOut: Dict = {};
      for (const [k, q] of Object.entries(out.queues)) {
        queuesOut[k] = isDict(q) && isDict(q.members) ? { ...q, members: pickKeys(q.members, (iface) => memberOk(iface)) } : q;
      }
      out.queues = queuesOut;
    }
  }
  if ('queue_members' in out) out.queue_members = pickKeys(out.queue_members, (_k, v) => isDict(v) && queueOk(v.queue) && memberOk(v.interface));
  if ('queue_entries' in out) out.queue_entries = pickKeys(out.queue_entries, (_k, v) => isDict(v) && queueOk(v.queue));
  if (p.presence_only) presenceOnly(out, String(p.extension ?? '').trim());
  if (isDict(out.stats)) {
    let waiting = 0;
    for (const q of valuesOf(out.queues)) {
      if (isDict(q)) waiting += Number(q.calls_waiting) || 0;
    }
    out.stats = {
      ...out.stats,
      total_extensions: sizeOf(out.extensions),
      active_calls_count: sizeOf(out.active_calls),
      total_queues: sizeOf(out.queues),
      total_waiting: waiting,
    };
  }
  return out as T;
}
