/**
 * Reports beyond the analytics overview, all over the same call-history rows the overview
 * reads (periodCallLogRows), so a figure never means one thing here and another there:
 *
 *   people        agents and extensions in one ranked table, each marked agent / extension;
 *   person        one person's page: their row, by hour, by day, activity and queues;
 *   distribution  calls by hour, day of week, day, week or month, inside a time-of-day window;
 *   service       answered / abandoned by wait, unanswered causes, call length, who ended it,
 *                 and the caller's queue position at abandon (when the queue log has it);
 *   callers       top and repeat callers, top destinations, calls per DID;
 *   trunks        calls, talk time and the busiest simultaneous calls per trunk;
 *   transfers     who transferred calls to whom (CEL transfer events);
 *   quality       call quality per leg (MES, jitter, loss, round trip) by extension and trunk;
 *   activity      sessions, availability, pauses by reason, ring-no-answer and rejected rings;
 *   intervals     30-minute queue intervals and the queue login / pause history.
 *
 * Each report is a fetch (compute*) and a pure builder (build*) over the fetched rows, so
 * the counting rules are testable without a database. REPORTS lists every report with the
 * table its CSV / Excel export and the scheduled emails write.
 */
import { getLogger, pyStr } from '../core/logger';
import { dateIso, pyRound, truthy } from '../core/py';
import { runtime } from '../core/runtime';
import * as dbm from '../db/db-manager';
import { placeholders, query, type Row } from '../db/pool';
import * as A from './analytics';
import { ABANDONED, ANSWERED } from './call-outcomes';

const log = getLogger('services.reports');

type Scope = A.Scope;

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const int0 = (v: unknown): number => {
  const n = typeof v === 'number' ? v : parseInt(String(v ?? ''), 10);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
};
const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v));
const isDigits = (s: string): boolean => /^\d+$/.test(s);
const inc = <K>(m: Map<K, number>, k: K, by = 1): void => { m.set(k, (m.get(k) ?? 0) + by); };
const pct = (part: number, whole: number): number | null => (whole > 0 ? pyRound((part / whole) * 100, 1) : null);
const avg = (sum: number, n: number): number | null => (n > 0 ? pyRound(sum / n) : null);
const inScopeFn = (scope: Scope) => {
  if (scope === null || scope === undefined) return () => true;
  const set = new Set(scope.map(String));
  return (ext: string) => set.has(ext);
};

/** Seconds the caller waited before an agent picked up, or before giving up. */
export function waitSecs(r: Row): number {
  const duration = int0(r.duration);
  const talk = int0(r.talk);
  return r.status === ANSWERED ? Math.max(0, duration - talk) : Math.max(0, duration);
}

const isIn = (r: Row) => r.call_type === 'IN';
const isOut = (r: Row) => r.call_type === 'OUT';
const isInternal = (r: Row) => r.call_type !== 'IN' && r.call_type !== 'OUT';

/** Minutes past midnight of 'HH:MM', or null when it is not one. */
export function parseTod(s: string | null | undefined): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(str(s).trim());
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  return h < 24 && mi < 60 ? h * 60 + mi : null;
}

/**
 * The rows whose start falls inside a time-of-day window ('09:00'..'17:00', end exclusive).
 * A window that wraps midnight ('22:00'..'06:00') keeps both ends. No window keeps every row.
 */
export function inTimeOfDay(rows: Row[], todFrom: string | null | undefined, todTo: string | null | undefined): Row[] {
  const a = parseTod(todFrom);
  const b = parseTod(todTo);
  if (a === null || b === null || a === b) return rows;
  return rows.filter((r) => {
    if (!(r.calldate instanceof Date)) return false;
    const m = r.calldate.getHours() * 60 + r.calldate.getMinutes();
    return a < b ? m >= a && m < b : m >= a || m < b;
  });
}

// ---------------------------------------------------------------------------
// Who is an agent: an extension that works a queue
// ---------------------------------------------------------------------------

/** 'Local/201@from-queue/n', 'PJSIP/201', 'SIP/201-0001' -> '201'; null for anything else. */
export function memberExtension(iface: string): string | null {
  const m = /^(?:Local|PJSIP|SIP|IAX2)\/(\d+)(?:[@\-/,]|$)/i.exec(iface.trim());
  return m ? m[1] : null;
}

/**
 * Extension -> the queues it works: queues its OpDesk groups cover, the PBX's static queue
 * members, the live queue members, and the queues it logged into during the period (any
 * queue login makes it an agent, even when the queue itself is unknown). With a queue scope
 * (a supervisor), queues outside it are never named: the person still counts as an agent.
 */
export async function queueMembership(df: string, dt: string, allowedQueues: Scope = null): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  const seen = allowedQueues == null ? null : new Set([...allowedQueues].map(String));
  const add = (ext: string | null, queue: string) => {
    if (!ext) return;
    let s = out.get(ext);
    if (!s) out.set(ext, (s = new Set()));
    if (queue && (seen === null || seen.has(queue))) s.add(queue);
  };
  try {
    const rows = await query(
      `SELECT DISTINCT ga.agent_ext, gq.queue_extension
         FROM agent_group_history ga
         JOIN queue_group_history gq ON gq.group_id = ga.group_id AND gq.effective_to IS NULL
        WHERE ga.effective_to IS NULL`,
    );
    for (const r of rows) add(pyStr(r.agent_ext), pyStr(r.queue_extension));
  } catch (e) {
    log.warning('queue membership (groups): %s', e);
  }
  try {
    const rows = await query(`SELECT id, data FROM queues_details WHERE keyword = 'member'`, [], 'pbx');
    for (const r of rows) add(memberExtension(str(r.data).split(',')[0]), str(r.id));
  } catch (e) {
    log.debug('queue membership (queues_details): %s', e);
  }
  for (const m of runtime.monitor?.queueMembers.values() ?? []) {
    const member = m as unknown as Row;
    add(memberExtension(str(member.interface ?? member.location ?? member.membername)), str(member.queue));
  }
  try {
    const rows = await query(
      `SELECT DISTINCT ext FROM queue_login WHERE started_at <= ? AND (ended_at IS NULL OR ended_at >= ?)`,
      [`${dt} 23:59:59`, `${df} 00:00:00`],
    );
    for (const r of rows) add(pyStr(r.ext), '');
  } catch (e) {
    log.warning('queue membership (queue_login): %s', e);
  }
  return out;
}

// ---------------------------------------------------------------------------
// People: agents and extensions in one table
// ---------------------------------------------------------------------------

export interface PersonRow {
  rank: number;
  extension: string;
  name: string;
  kind: 'agent' | 'extension';
  queues: string[];
  /** Customer calls (inbound + outbound) plus internal calls, each party counted. */
  total_calls: number;
  answered_calls: number;
  inbound_calls: number;
  inbound_answered: number;
  missed_calls: number;
  missed_short: number;
  missed_while_busy: number;
  /** Inbound answered over the inbound calls the person could have taken, %. */
  answer_rate: number | null;
  outbound_calls: number;
  outbound_answered: number;
  internal_calls: number;
  talk_secs: number;
  aht_secs: number | null;
  /** Agents only: answered queue calls inside the queue's SLA threshold, %. */
  sla_pct: number | null;
  daily_trend: number[];
}

export interface PeopleInput {
  rows: Row[];
  /** Rows of the days before the period that the 7-day trend reaches back to. */
  trendRows: Row[];
  dateTo: string;
  pbxExtensions: string[];
  names: Record<string, string>;
  membership: Map<string, Set<string>>;
  scope: Scope;
  shortRingSecs: number;
  slaSecsFor: (queue: string) => number;
}

/**
 * The People table. Rules shared with Agent performance: a miss that rang while the person
 * was already talking, or for under the short-ring setting, stays a missed call but is left
 * out of the answer rate; AHT is over answered customer calls; an internal call counts for
 * both of its extensions. Ranked by answered customer calls (ties share a rank).
 */
export function buildPeople(input: PeopleInput): PersonRow[] {
  const { rows, trendRows, dateTo, names, membership, scope, shortRingSecs, slaSecsFor } = input;
  const want = inScopeFn(scope);
  const acc = new Map<string, PersonRow & { _custTalk: number; _slaMet: number; _slaOf: number; _days: Map<string, number> }>();
  const get = (ext: string) => {
    let p = acc.get(ext);
    if (!p) {
      const queues = [...(membership.get(ext) ?? [])].filter(Boolean).sort();
      acc.set(ext, (p = {
        rank: 0, extension: ext, name: names[ext] && names[ext] !== ext ? names[ext] : '',
        kind: membership.has(ext) ? 'agent' : 'extension', queues,
        total_calls: 0, answered_calls: 0, inbound_calls: 0, inbound_answered: 0, missed_calls: 0, missed_short: 0,
        missed_while_busy: 0, answer_rate: null, outbound_calls: 0, outbound_answered: 0, internal_calls: 0,
        talk_secs: 0, aht_secs: null, sla_pct: null, daily_trend: [],
        _custTalk: 0, _slaMet: 0, _slaOf: 0, _days: new Map(),
      }));
    }
    return p;
  };
  for (const e of input.pbxExtensions) if (isDigits(e) && want(e)) get(e);

  // When each person was talking, to tell a miss they could not have taken.
  const talking = new Map<string, Array<[number, number, string]>>();
  for (const r of rows) {
    const ext = str(r.extension);
    if (!ext || r.status !== ANSWERED || !(r.calldate instanceof Date)) continue;
    const end = r.calldate.getTime() + int0(r.duration) * 1000;
    const start = end - Math.min(int0(r.talk), int0(r.duration)) * 1000;
    const list = talking.get(ext) ?? [];
    list.push([start, end, str(r.linkedid)]);
    talking.set(ext, list);
  }
  const busyAt = (ext: string, r: Row) => {
    if (!(r.calldate instanceof Date)) return false;
    const t = r.calldate.getTime();
    return (talking.get(ext) ?? []).some(([a, b, l]) => l !== str(r.linkedid) && a <= t && t < b);
  };

  for (const r of rows) {
    const ext = str(r.extension);
    const answered = r.status === ANSWERED;
    const talk = answered ? int0(r.talk) : 0;
    if (isInternal(r)) {
      for (const p of new Set([ext, str(r.src)])) {
        if (!p || !isDigits(p) || !want(p)) continue;
        const st = get(p);
        st.total_calls += 1;
        st.internal_calls += 1;
        st.talk_secs += talk;
      }
      continue;
    }
    if (!ext || !isDigits(ext) || !want(ext)) continue;
    const st = get(ext);
    st.total_calls += 1;
    st.talk_secs += talk;
    if (isIn(r)) {
      st.inbound_calls += 1;
      if (answered) st.inbound_answered += 1;
      else {
        st.missed_calls += 1;
        if (busyAt(ext, r)) st.missed_while_busy += 1;
        else if (int0(r.duration) < shortRingSecs) st.missed_short += 1;
      }
      if (answered && A.isQueueCall(r)) {
        st._slaOf += 1;
        if (waitSecs(r) <= slaSecsFor(str(r.dst))) st._slaMet += 1;
      }
    } else {
      st.outbound_calls += 1;
      if (answered) st.outbound_answered += 1;
    }
    if (answered) {
      st.answered_calls += 1;
      st._custTalk += talk;
      if (r.calldate instanceof Date) inc(st._days, dateIso(r.calldate));
    }
  }
  for (const r of trendRows) {
    const ext = str(r.extension);
    if (isInternal(r) || r.status !== ANSWERED || !(r.calldate instanceof Date) || !acc.has(ext)) continue;
    inc(acc.get(ext)!._days, dateIso(r.calldate));
  }

  const days = [6, 5, 4, 3, 2, 1, 0].map((i) => A.addDaysYmd(dateTo, -i));
  const out = [...acc.values()].map(({ _custTalk, _slaMet, _slaOf, _days, ...p }) => {
    const rated = p.inbound_calls - p.missed_short - p.missed_while_busy;
    return {
      ...p,
      answer_rate: pct(p.inbound_answered, rated),
      aht_secs: avg(_custTalk, p.answered_calls),
      sla_pct: p.kind === 'agent' ? pct(_slaMet, _slaOf) : null,
      daily_trend: days.map((d) => _days.get(d) ?? 0),
    };
  });
  out.sort((a, b) => b.answered_calls - a.answered_calls || b.total_calls - a.total_calls
    || a.extension.localeCompare(b.extension, undefined, { numeric: true }));
  out.forEach((p, i) => { p.rank = i > 0 && p.answered_calls === out[i - 1].answered_calls ? out[i - 1].rank : i + 1; });
  return out;
}

/** Settings -> Analytics short-abandon threshold, seconds. */
async function shortAbandonSecs(): Promise<number> {
  return int0(((await A.getFcrSettings()) as Row).short_abandon_secs ?? 5);
}

async function slaLookup(): Promise<(queue: string) => number> {
  const [thresholds, def] = await Promise.all([A.getSlaThresholds(), A.getSlaDefaultSecs()]);
  return (q: string) => A.slaThresholdFor(q, thresholds, def);
}

export async function computePeople(
  dateFrom: string | null | undefined,
  dateTo: string | null | undefined,
  allowedQueues: Scope,
  allowedAgents: Scope,
): Promise<{ people: PersonRow[]; short_ring_secs: number }> {
  const [df, dt] = A.defaultDates(dateFrom, dateTo);
  const trendFrom = A.addDaysYmd(dt, -6);
  const [rows, trendRows, pbx, names, membership, fcr, slaSecsFor] = await Promise.all([
    A.periodCallLogRows(df, dt, allowedQueues, allowedAgents),
    trendFrom < df ? A.periodCallLogRows(trendFrom, A.addDaysYmd(df, -1), allowedQueues, allowedAgents) : Promise.resolve([]),
    dbm.getExtensionsFromDb().then((x) => (x ?? []).map(String)),
    A.getAgentNames(),
    queueMembership(df, dt, allowedQueues),
    A.getFcrSettings(),
    slaLookup(),
  ]);
  const shortRingSecs = int0((fcr as Row).short_abandon_secs ?? 5);
  return {
    people: buildPeople({ rows, trendRows, dateTo: dt, pbxExtensions: pbx, names, membership, scope: allowedAgents, shortRingSecs, slaSecsFor }),
    short_ring_secs: shortRingSecs,
  };
}

// ---------------------------------------------------------------------------
// Distribution
// ---------------------------------------------------------------------------

export const DISTRIBUTION_BY = ['hour', 'dow', 'day', 'week', 'month', 'did'] as const;
export type DistributionBy = (typeof DISTRIBUTION_BY)[number];
const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** The bucket a call falls in: '09', 'Mon', '2026-12-03', the week's Monday, '2026-12'. */
export function bucketOf(d: Date, by: Exclude<DistributionBy, 'did'>): string {
  switch (by) {
    case 'hour': return String(d.getHours()).padStart(2, '0');
    case 'dow': return DOW[(d.getDay() + 6) % 7];
    case 'day': return dateIso(d);
    case 'week': {
      const m = new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7));
      return dateIso(m);
    }
    case 'month': return dateIso(d).slice(0, 7);
  }
}

/** Every bucket of the period, in order, so a quiet hour or day still has its row. */
export function bucketsFor(df: string, dt: string, by: DistributionBy): string[] {
  if (by === 'did') return [];
  if (by === 'hour') return Array.from({ length: 24 }, (_, h) => String(h).padStart(2, '0'));
  if (by === 'dow') return [...DOW];
  const out: string[] = [];
  for (let d = df; d <= dt; d = A.addDaysYmd(d, 1)) {
    const [y, m, dd] = d.split('-').map(Number);
    const k = bucketOf(new Date(y, m - 1, dd), by);
    if (out[out.length - 1] !== k) out.push(k);
    if (out.length > 1500) break;
  }
  return out;
}

export interface DistributionRow {
  bucket: string;
  /** by = did: the line's name (FreePBX inbound route description), when it has one. */
  name?: string | null;
  total_calls: number;
  inbound_calls: number;
  inbound_answered: number;
  abandoned_calls: number;
  missed_calls: number;
  outbound_calls: number;
  outbound_answered: number;
  internal_calls: number;
  talk_secs: number;
  avg_wait_secs: number | null;
  max_wait_secs: number;
  avg_talk_secs: number | null;
  answer_pct: number | null;
  sla_pct: number | null;
  /** The most callers waiting in a queue at the same moment. */
  max_waiting: number;
}

/**
 * Most callers waiting at once, per bucket: every queue call waits from its start for
 * waitSecs, and the peak is credited to the bucket of the moment it happens.
 */
export function peakWaiting(rows: Row[], key: (d: Date) => string): Map<string, number> {
  const events: Array<[number, number]> = [];
  for (const r of rows) {
    if (!A.isQueueCall(r) || !(r.calldate instanceof Date)) continue;
    const s = r.calldate.getTime();
    events.push([s, 1], [s + Math.max(1, waitSecs(r)) * 1000, -1]);
  }
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const peak = new Map<string, number>();
  let now = 0;
  for (const [t, d] of events) {
    now += d;
    if (d > 0) {
      const k = key(new Date(t));
      if (now > (peak.get(k) ?? 0)) peak.set(k, now);
    }
  }
  return peak;
}

/** SLA % as the queue reports count it: answered inside the queue's threshold over the queue
 *  calls offered, less the short abandons (a caller gone before anyone could answer). */
export function slaPct(queueRows: Row[], slaSecsFor: (q: string) => number, shortSecs: number): number | null {
  const short = queueRows.filter((r) => r.status === ABANDONED && waitSecs(r) < shortSecs).length;
  const met = queueRows.filter((r) => r.status === ANSWERED && waitSecs(r) <= slaSecsFor(str(r.dst))).length;
  return pct(met, queueRows.length - short);
}

export function buildDistribution(
  rows: Row[], by: DistributionBy, buckets: string[], slaSecsFor: (q: string) => number, shortSecs = 0,
): DistributionRow[] {
  const rowsBy = new Map<string, Row[]>();
  for (const r of rows) {
    if (!(r.calldate instanceof Date)) continue;
    // By DID: inbound calls only, by the number dialled; a call without one is left out.
    const k = by === 'did' ? str(r.did) : bucketOf(r.calldate, by);
    if (!k) continue;
    const list = rowsBy.get(k) ?? [];
    list.push(r);
    rowsBy.set(k, list);
  }
  const peaks = by === 'did'
    ? new Map([...rowsBy].map(([k, list]) => [k, peakWaiting(list, () => k).get(k) ?? 0]))
    : peakWaiting(rows, (d) => bucketOf(d, by));
  const keys = by === 'did'
    ? [...rowsBy.keys()].sort((a, b) => (rowsBy.get(b)!.length - rowsBy.get(a)!.length) || a.localeCompare(b))
    : [...buckets, ...[...rowsBy.keys()].filter((k) => !buckets.includes(k)).sort()];
  return keys.map((bucket) => {
    const list = rowsBy.get(bucket) ?? [];
    const inbound = list.filter(isIn);
    const inAns = inbound.filter((r) => r.status === ANSWERED);
    const abandoned = inbound.filter((r) => r.status === ABANDONED).length;
    const out = list.filter(isOut);
    const answered = list.filter((r) => r.status === ANSWERED);
    const talk = answered.reduce((s, r) => s + int0(r.talk), 0);
    const waits = inAns.map(waitSecs);
    return {
      bucket,
      total_calls: list.length,
      inbound_calls: inbound.length,
      inbound_answered: inAns.length,
      abandoned_calls: abandoned,
      missed_calls: inbound.length - inAns.length - abandoned,
      outbound_calls: out.length,
      outbound_answered: out.filter((r) => r.status === ANSWERED).length,
      internal_calls: list.filter(isInternal).length,
      talk_secs: talk,
      avg_wait_secs: avg(waits.reduce((s, w) => s + w, 0), waits.length),
      max_wait_secs: inbound.reduce((m, r) => Math.max(m, waitSecs(r)), 0),
      avg_talk_secs: avg(talk, answered.length),
      answer_pct: pct(inAns.length, inbound.length),
      sla_pct: slaPct(inbound.filter(A.isQueueCall), slaSecsFor, shortSecs),
      max_waiting: peaks.get(bucket) ?? 0,
    };
  });
}

/** The period's DIDs (inbound calls only), busiest first, with their names. */
export function didList(rows: Row[], names: Record<string, string>): Array<{ did: string; name: string | null; calls: number }> {
  const counts = new Map<string, number>();
  for (const r of rows) if (isIn(r) && str(r.did)) inc(counts, str(r.did));
  return [...counts].map(([did, calls]) => ({ did, name: names[did] ?? null, calls })).sort((a, b) => b.calls - a.calls || a.did.localeCompare(b.did));
}

/** One line's calls when a DID is picked; every call otherwise. */
const onDid = (rows: Row[], did: string | null | undefined) => (did ? rows.filter((r) => str(r.did) === did) : rows);

export async function computeDistribution(
  dateFrom: string | null | undefined, dateTo: string | null | undefined,
  by: DistributionBy, todFrom: string | null, todTo: string | null,
  allowedQueues: Scope, allowedAgents: Scope, did: string | null = null,
): Promise<Row> {
  const [df, dt] = A.defaultDates(dateFrom, dateTo);
  const [rows, slaSecsFor, shortSecs, didNames] = await Promise.all([
    A.periodCallLogRows(df, dt, allowedQueues, allowedAgents), slaLookup(), shortAbandonSecs(),
    dbm.getDidNames().catch(() => ({} as Record<string, string>)),
  ]);
  const windowed = inTimeOfDay(rows, todFrom, todTo);
  const out = buildDistribution(onDid(windowed, did), by, bucketsFor(df, dt, by), slaSecsFor, shortSecs);
  if (by === 'did') for (const r of out) r.name = didNames[r.bucket] ?? null;
  return { by, did, rows: out, dids: didList(windowed, didNames) };
}

// ---------------------------------------------------------------------------
// Service level
// ---------------------------------------------------------------------------

export const WAIT_STEPS = [10, 20, 30, 45, 60, 90, 120, 180, 300];
export const LENGTH_BANDS: Array<[number, number | null]> = [
  [0, 30], [30, 60], [60, 120], [120, 300], [300, 600], [600, 1200], [1200, null],
];

export interface WaitStep { within_secs: number | null; calls: number; delta: number; pct: number | null }

/** Cumulative "within N seconds" rows, then one for the rest (within_secs null). */
export function waitSteps(waits: number[], steps = WAIT_STEPS): WaitStep[] {
  const out: WaitStep[] = [];
  let prev = 0;
  for (const s of steps) {
    const n = waits.filter((w) => w <= s).length;
    out.push({ within_secs: s, calls: n, delta: n - prev, pct: pct(n, waits.length) });
    prev = n;
  }
  out.push({ within_secs: null, calls: waits.length, delta: waits.length - prev, pct: waits.length ? 100 : null });
  return out;
}

export function buildServiceLevel(rows: Row[], abandonPositions: Row[] | null): Row {
  const inbound = rows.filter(isIn);
  const answeredIn = inbound.filter((r) => r.status === ANSWERED);
  const abandoned = inbound.filter((r) => r.status === ABANDONED);
  const unanswered = new Map<string, number>();
  for (const r of inbound) if (r.status !== ANSWERED) inc(unanswered, str(r.status) || 'UNKNOWN');
  const ended = (list: Row[]) => {
    const m = new Map<string, number>();
    for (const r of list) inc(m, str(r.ended_by) || 'unknown');
    return Object.fromEntries(m);
  };
  const bands = LENGTH_BANDS.map(([lo, hi]) => {
    const inBand = (r: Row) => int0(r.talk) >= lo && (hi === null || int0(r.talk) < hi);
    const ans = rows.filter((r) => r.status === ANSWERED && !isInternal(r));
    const inb = ans.filter((r) => isIn(r) && inBand(r));
    const outb = ans.filter((r) => isOut(r) && inBand(r));
    return {
      from_secs: lo, to_secs: hi, inbound: inb.length, outbound: outb.length,
      talk_secs: [...inb, ...outb].reduce((s, r) => s + int0(r.talk), 0),
      pct: pct(inb.length + outb.length, ans.length),
    };
  });
  return {
    inbound_calls: inbound.length,
    answered_calls: answeredIn.length,
    abandoned_calls: abandoned.length,
    answered_by_wait: waitSteps(answeredIn.map(waitSecs)),
    abandoned_by_wait: waitSteps(abandoned.map(waitSecs)),
    unanswered_causes: [...unanswered.entries()].map(([status, calls]) => ({ status, calls, pct: pct(calls, inbound.length - answeredIn.length) }))
      .sort((a, b) => b.calls - a.calls),
    call_length: bands,
    ended_by: { inbound: ended(answeredIn), outbound: ended(rows.filter((r) => isOut(r) && r.status === ANSWERED)) },
    abandon_position: abandonPositions,
  };
}

/** Asterisk's queue log, when FreePBX writes it to the CDR database: position at abandon. */
async function abandonPositions(df: string, dt: string, allowedQueues: Scope): Promise<Row[] | null> {
  try {
    const qs = allowedQueues === null || allowedQueues === undefined ? null : allowedQueues.map(String);
    if (qs && !qs.length) return [];
    const rows = await query(
      `SELECT data1 AS position, data2 AS start_position, data3 AS wait FROM queuelog
        WHERE event = 'ABANDON' AND time BETWEEN ? AND ?${qs ? ` AND queuename IN (${placeholders(qs.length)})` : ''}`,
      [`${df} 00:00:00`, `${dt} 23:59:59`, ...(qs ?? [])], 'cdr',
    );
    if (!rows.length) return null;
    const by = new Map<string, { calls: number; wait: number; moved: number }>();
    for (const r of rows) {
      const p = int0(r.position);
      const k = p >= 5 ? '5+' : String(Math.max(1, p));
      const b = by.get(k) ?? { calls: 0, wait: 0, moved: 0 };
      b.calls += 1;
      b.wait += int0(r.wait);
      if (int0(r.start_position) > p) b.moved += 1;
      by.set(k, b);
    }
    return ['1', '2', '3', '4', '5+'].map((position) => {
      const b = by.get(position) ?? { calls: 0, wait: 0, moved: 0 };
      return { position, calls: b.calls, pct: pct(b.calls, rows.length), avg_wait_secs: avg(b.wait, b.calls), moved_up: b.moved };
    });
  } catch (e) {
    log.debug('abandon positions: %s', e);
    return null;
  }
}

export async function computeServiceLevel(
  dateFrom: string | null | undefined, dateTo: string | null | undefined,
  todFrom: string | null, todTo: string | null, allowedQueues: Scope, allowedAgents: Scope, did: string | null = null,
): Promise<Row> {
  const [df, dt] = A.defaultDates(dateFrom, dateTo);
  const [rows, positions] = await Promise.all([
    A.periodCallLogRows(df, dt, allowedQueues, allowedAgents),
    abandonPositions(df, dt, allowedQueues),
  ]);
  // The queue log has no DID: with one picked, the abandon positions are left out.
  return buildServiceLevel(onDid(inTimeOfDay(rows, todFrom, todTo), did), did ? null : positions);
}

// ---------------------------------------------------------------------------
// Callers, destinations, DIDs
// ---------------------------------------------------------------------------

export function buildCallers(rows: Row[], didNames: Record<string, string>, limit = 50): Row {
  const callers = new Map<string, Row>();
  const dests = new Map<string, Row>();
  const dids = new Map<string, Row>();
  for (const r of rows) {
    const num = str(r.phone_number);
    const answered = r.status === ANSWERED;
    if (isIn(r)) {
      if (num) {
        const c = callers.get(num) ?? { number: num, name: null, calls: 0, answered: 0, abandoned: 0, missed: 0, talk_secs: 0, last_call: null as Date | null };
        c.calls += 1;
        if (answered) { c.answered += 1; c.talk_secs += int0(r.talk); } else if (r.status === ABANDONED) c.abandoned += 1; else c.missed += 1;
        if (truthy(r.customer_name)) c.name = r.customer_name;
        if (r.calldate instanceof Date && (!c.last_call || r.calldate > c.last_call)) c.last_call = r.calldate;
        callers.set(num, c);
      }
      const did = str(r.did);
      if (did) {
        const d = dids.get(did) ?? { did, name: didNames[did] ?? null, calls: 0, answered: 0, abandoned: 0, missed: 0, talk_secs: 0, _wait: 0 };
        d.calls += 1;
        if (answered) { d.answered += 1; d.talk_secs += int0(r.talk); d._wait += waitSecs(r); } else if (r.status === ABANDONED) d.abandoned += 1; else d.missed += 1;
        dids.set(did, d);
      }
    } else if (isOut(r) && num) {
      const d = dests.get(num) ?? { number: num, name: null, calls: 0, answered: 0, talk_secs: 0, last_call: null as Date | null };
      d.calls += 1;
      if (answered) { d.answered += 1; d.talk_secs += int0(r.talk); }
      if (truthy(r.customer_name)) d.name = r.customer_name;
      if (r.calldate instanceof Date && (!d.last_call || r.calldate > d.last_call)) d.last_call = r.calldate;
      dests.set(num, d);
    }
  }
  const top = (m: Map<string, Row>) => [...m.values()].sort((a, b) => b.calls - a.calls || b.answered - a.answered).slice(0, limit);
  const all = [...callers.values()];
  const repeat = all.filter((c) => c.calls > 1);
  return {
    unique_callers: all.length,
    repeat_callers: repeat.length,
    repeat_pct: pct(repeat.length, all.length),
    repeat_calls: repeat.reduce((s, c) => s + c.calls, 0),
    unique_destinations: dests.size,
    top_callers: top(callers),
    top_destinations: top(dests),
    by_did: [...dids.values()].map(({ _wait, ...d }): Row => ({ ...d, answer_pct: pct(d.answered, d.calls), avg_wait_secs: avg(_wait, d.answered) }))
      .sort((a, b) => b.calls - a.calls),
  };
}

export async function computeCallers(
  dateFrom: string | null | undefined, dateTo: string | null | undefined, allowedQueues: Scope, allowedAgents: Scope,
): Promise<Row> {
  const [df, dt] = A.defaultDates(dateFrom, dateTo);
  const [rows, didNames] = await Promise.all([A.periodCallLogRows(df, dt, allowedQueues, allowedAgents), dbm.getDidNames().catch(() => ({}))]);
  return buildCallers(rows, didNames);
}

// ---------------------------------------------------------------------------
// Trunks
// ---------------------------------------------------------------------------

/** 'PJSIP/vodafone-0000002a' -> 'vodafone'; null for an extension, a Local channel or none. */
export function trunkOf(channel: unknown): string | null {
  const m = /^(PJSIP|SIP|IAX2|DAHDI)\/(.+)-[0-9a-f]+(?:;\d+)?$/i.exec(str(channel));
  if (!m) return null;
  const name = m[2];
  return isDigits(name) ? null : name;
}

/** Calls in and out, answered, talk time and the busiest moment of each trunk. */
export function buildTrunks(legs: Row[]): Row[] {
  const by = new Map<string, { trunk: string; inbound: number; outbound: number; answered: number; talk_secs: number; _linked: Set<string>; _ev: Array<[number, number]> }>();
  for (const l of legs) {
    const tin = trunkOf(l.channel);
    const tout = trunkOf(l.dstchannel);
    for (const [trunk, dir] of [[tin, 'in'], [tout, 'out']] as const) {
      if (!trunk) continue;
      const t = by.get(trunk) ?? { trunk, inbound: 0, outbound: 0, answered: 0, talk_secs: 0, _linked: new Set<string>(), _ev: [] };
      const lid = str(l.linkedid) || str(l.uniqueid);
      const first = !t._linked.has(`${dir}:${lid}`);
      t._linked.add(`${dir}:${lid}`);
      if (first) {
        if (dir === 'in') t.inbound += 1; else t.outbound += 1;
      }
      if (str(l.disposition) === 'ANSWERED' && int0(l.billsec) > 0) { t.answered += first ? 1 : 0; t.talk_secs += int0(l.billsec); }
      if (l.calldate instanceof Date) {
        const s = l.calldate.getTime();
        t._ev.push([s, 1], [s + Math.max(1, int0(l.duration)) * 1000, -1]);
      }
      by.set(trunk, t);
    }
  }
  return [...by.values()].map(({ _linked, _ev, ...t }) => {
    _ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    let now = 0, peak = 0, at: number | null = null;
    for (const [ts, d] of _ev) {
      now += d;
      if (now > peak) { peak = now; at = ts; }
    }
    return { ...t, calls: t.inbound + t.outbound, peak_concurrent: peak, peak_at: at === null ? null : new Date(at) };
  }).sort((a, b) => b.calls - a.calls);
}

export async function computeTrunks(dateFrom: string | null | undefined, dateTo: string | null | undefined, allowedAgents: Scope): Promise<Row> {
  // Trunks are the whole PBX's: a supervisor's scope cannot slice them honestly.
  if (allowedAgents !== null && allowedAgents !== undefined) return { trunks: [], restricted: true };
  const [df, dt] = A.defaultDates(dateFrom, dateTo);
  const legs = await query(
    `SELECT calldate, channel, dstchannel, disposition, duration, billsec, linkedid, uniqueid FROM cdr
      WHERE calldate BETWEEN ? AND ?`,
    [`${df} 00:00:00`, `${dt} 23:59:59`], 'cdr',
  );
  return { trunks: buildTrunks(legs), restricted: false };
}

// ---------------------------------------------------------------------------
// Transfers (CEL)
// ---------------------------------------------------------------------------

const chanExt = (ch: unknown): string | null => {
  const m = /^(?:PJSIP|SIP|IAX2|Local)\/(\d+)(?:[@\-]|$)/i.exec(str(ch));
  return m ? m[1] : null;
};

/** One row per transferring extension and target: blind and attended counts. */
export function buildTransfers(events: Row[], scope: Scope): Row[] {
  const want = inScopeFn(scope);
  const by = new Map<string, Row>();
  for (const e of events) {
    let extra: Row = {};
    try { extra = JSON.parse(str(e.extra) || '{}'); } catch { extra = {}; }
    const from = chanExt(e.channame) ?? (isDigits(str(e.cid_num)) ? str(e.cid_num) : null);
    if (!from || !want(from)) continue;
    const blind = e.eventtype === 'BLINDTRANSFER';
    const to = blind
      ? str(extra.extension) || str(e.exten)
      : chanExt(extra.transfer_target_channel_name) ?? chanExt(extra.channel2_name) ?? str(extra.transfer_target_channel_name);
    if (!to) continue;
    const key = `${from}>${to}`;
    const row = by.get(key) ?? { from, to, blind: 0, attended: 0, transfers: 0, last_at: null as Date | null };
    if (blind) row.blind += 1; else row.attended += 1;
    row.transfers += 1;
    const at = e.eventtime instanceof Date ? e.eventtime : null;
    if (at && (!row.last_at || at > row.last_at)) row.last_at = at;
    by.set(key, row);
  }
  return [...by.values()].sort((a, b) => b.transfers - a.transfers);
}

export async function computeTransfers(dateFrom: string | null | undefined, dateTo: string | null | undefined, allowedAgents: Scope): Promise<Row> {
  const [df, dt] = A.defaultDates(dateFrom, dateTo);
  try {
    const events = await query(
      `SELECT eventtype, eventtime, cid_num, exten, channame, extra, linkedid FROM cel
        WHERE eventtype IN ('BLINDTRANSFER', 'ATTENDEDTRANSFER') AND eventtime BETWEEN ? AND ?`,
      [`${df} 00:00:00`, `${dt} 23:59:59`], 'cdr',
    );
    const names = await A.getAgentNames();
    // A target outside a supervisor's team keeps its number, not its person's name.
    const want = inScopeFn(allowedAgents);
    const rows = buildTransfers(events, allowedAgents).map((r): Row => ({
      ...r, from_name: names[r.from] && names[r.from] !== r.from ? names[r.from] : null,
      to_name: want(r.to) && names[r.to] && names[r.to] !== r.to ? names[r.to] : null,
    }));
    return { transfers: rows, total: rows.reduce((s, r) => s + r.transfers, 0) };
  } catch (e) {
    log.warning('transfers: %s', e);
    return { transfers: [], total: 0 };
  }
}

// ---------------------------------------------------------------------------
// Call quality (call_leg_qos)
// ---------------------------------------------------------------------------

export interface QosFigures { mes: number | null; jitter_ms: number | null; loss_pct: number | null; rtt_ms: number | null }

/** Asterisk's RTPAUDIOQOS string, read as the softphone and Call History read it. */
export function parseQos(raw: unknown): QosFigures | null {
  const s = str(raw);
  if (!s.startsWith('QoS:')) return null;
  const m: Record<string, number> = {};
  for (const pair of s.split(',')[0].slice(4).split(';')) {
    const i = pair.indexOf('=');
    if (i > 0) {
      const n = Number(pair.slice(i + 1));
      if (Number.isFinite(n)) m[pair.slice(0, i).trim()] = n;
    }
  }
  const rx = m.rxcount ?? null;
  const lost = m.lp ?? null;
  return {
    mes: m.rxmes ? m.rxmes : null,
    jitter_ms: m.rxjitter === undefined ? null : pyRound(m.rxjitter * 1000, 1),
    loss_pct: rx === null || lost === null || rx + lost <= 0 ? null : pyRound((lost / (rx + lost)) * 100, 2),
    rtt_ms: m.rtt ? pyRound(m.rtt * 1000, 1) : null,
  };
}

/** Good / fair / poor by the limits Call History uses (MES 80/60, loss 1/5 %, jitter 30/60 ms). */
export function qosGrade(q: QosFigures): 'good' | 'fair' | 'poor' | 'none' {
  const grades: number[] = [];
  if (q.mes !== null) grades.push(q.mes >= 80 ? 0 : q.mes >= 60 ? 1 : 2);
  if (q.loss_pct !== null) grades.push(q.loss_pct <= 1 ? 0 : q.loss_pct <= 5 ? 1 : 2);
  if (q.jitter_ms !== null) grades.push(q.jitter_ms <= 30 ? 0 : q.jitter_ms <= 60 ? 1 : 2);
  if (!grades.length) return 'none';
  return (['good', 'fair', 'poor'] as const)[Math.max(...grades)];
}

export function buildQuality(legs: Row[], scope: Scope, names: Record<string, string>): Row {
  const want = inScopeFn(scope);
  // A scoped reader sees the carrier legs of calls one of their extensions was on.
  const mine = new Set(legs.filter((l) => l.leg === 'agent' && want(str(l.extension))).map((l) => str(l.linkedid)));
  const kept = legs.filter((l) => (l.leg === 'agent' ? want(str(l.extension)) : scope == null || mine.has(str(l.linkedid))));
  const group = (keyOf: (l: Row) => string | null) => {
    const m = new Map<string, { key: string; legs: number; good: number; fair: number; poor: number; _mes: number[]; _jit: number[]; _loss: number[]; _rtt: number[] }>();
    for (const l of kept) {
      const k = keyOf(l);
      const q = l._q as QosFigures | null;
      if (!k || !q) continue;
      const g = m.get(k) ?? { key: k, legs: 0, good: 0, fair: 0, poor: 0, _mes: [], _jit: [], _loss: [], _rtt: [] };
      g.legs += 1;
      const grade = qosGrade(q);
      if (grade !== 'none') g[grade] += 1;
      if (q.mes !== null) g._mes.push(q.mes);
      if (q.jitter_ms !== null) g._jit.push(q.jitter_ms);
      if (q.loss_pct !== null) g._loss.push(q.loss_pct);
      if (q.rtt_ms !== null) g._rtt.push(q.rtt_ms);
      m.set(k, g);
    }
    const mean = (xs: number[]) => (xs.length ? pyRound(xs.reduce((s, x) => s + x, 0) / xs.length, 1) : null);
    return [...m.values()].map(({ _mes, _jit, _loss, _rtt, ...g }) => ({
      ...g, avg_mes: mean(_mes), avg_jitter_ms: mean(_jit), avg_loss_pct: mean(_loss), avg_rtt_ms: mean(_rtt),
      poor_pct: pct(g.poor, g.good + g.fair + g.poor),
    })).sort((a, b) => b.legs - a.legs);
  };
  for (const l of kept) l._q = parseQos(l.qos);
  const all = group(() => 'all')[0] ?? null;
  const byExt = group((l) => (l.leg === 'agent' ? str(l.extension) || null : null))
    .map((g) => ({ ...g, extension: g.key, name: names[g.key] && names[g.key] !== g.key ? names[g.key] : null }));
  const byTrunk = group((l) => (l.leg === 'carrier' ? trunkOf(l.channel) ?? str(l.channel).split('/')[1]?.split('-')[0] ?? null : null))
    .map((g) => ({ ...g, trunk: g.key }));
  const worst = kept.filter((l) => l._q && qosGrade(l._q) === 'poor')
    .sort((a, b) => ((a._q as QosFigures).mes ?? 101) - ((b._q as QosFigures).mes ?? 101))
    .slice(0, 25)
    .map((l) => ({ linkedid: l.linkedid, leg: l.leg, extension: l.extension, channel: l.channel, codec: l.codec, at: l.created_at, ...(l._q as QosFigures) }));
  return { summary: all, by_extension: byExt, by_trunk: byTrunk, worst };
}

export async function computeQuality(dateFrom: string | null | undefined, dateTo: string | null | undefined, allowedAgents: Scope): Promise<Row> {
  const [df, dt] = A.defaultDates(dateFrom, dateTo);
  try {
    const [legs, names] = await Promise.all([
      query(
        `SELECT linkedid, uniqueid, channel, leg, extension, qos, codec, created_at FROM call_leg_qos
          WHERE created_at BETWEEN ? AND ?`,
        [`${df} 00:00:00`, `${dt} 23:59:59`],
      ),
      A.getAgentNames(),
    ]);
    return buildQuality(legs, allowedAgents, names);
  } catch (e) {
    log.warning('quality: %s', e);
    return { summary: null, by_extension: [], by_trunk: [], worst: [] };
  }
}

// ---------------------------------------------------------------------------
// Activity: sessions, availability, pauses, rings not taken
// ---------------------------------------------------------------------------

/** Rings each extension let go (NO ANSWER legs) and declined (BUSY legs), from the CDR legs. */
export function buildRingFails(legs: Row[]): Map<string, { rona: number; rejected: number }> {
  const out = new Map<string, { rona: number; rejected: number }>();
  for (const l of legs) {
    const ext = chanExt(l.dstchannel);
    if (!ext) continue;
    const disp = str(l.disposition);
    if (disp !== 'NO ANSWER' && disp !== 'BUSY') continue;
    const r = out.get(ext) ?? { rona: 0, rejected: 0 };
    if (disp === 'BUSY') r.rejected += 1; else r.rona += 1;
    out.set(ext, r);
  }
  return out;
}

export async function computeActivity(
  dateFrom: string | null | undefined, dateTo: string | null | undefined, allowedAgents: Scope,
): Promise<Row> {
  const [df, dt] = A.defaultDates(dateFrom, dateTo);
  const [adh, legs, membership, names] = await Promise.all([
    A.computeAgentAdherence(df, dt, allowedAgents),
    query(
      `SELECT dstchannel, disposition FROM cdr
        WHERE calldate BETWEEN ? AND ? AND disposition IN ('NO ANSWER', 'BUSY') AND dstchannel <> ''`,
      [`${df} 00:00:00`, `${dt} 23:59:59`], 'cdr',
    ).catch(() => [] as Row[]),
    queueMembership(df, dt),
    A.getAgentNames(),
  ]);
  const fails = buildRingFails(legs);
  const want = inScopeFn(allowedAgents);
  const reasons = ((adh.reasons ?? []) as Row[]).map((r) => ({ code: r.code, label: r.label, productive: !!r.productive }));
  const people = ((adh.agents ?? []) as Row[]).filter((a) => want(str(a.agent))).map((a) => {
    const ext = str(a.agent);
    const f = fails.get(ext) ?? { rona: 0, rejected: 0 };
    const byReason: Record<string, number> = {};
    for (const b of (a.not_ready_breakdown ?? []) as Row[]) byReason[str(b.code)] = int0(b.secs);
    return {
      extension: ext,
      name: str(a.name) || (names[ext] && names[ext] !== ext ? names[ext] : ''),
      kind: membership.has(ext) ? 'agent' : 'extension',
      first_login: a.login, last_logout: a.logout, logged_in: !!a.logged_in,
      sessions: int0(a.sessions),
      registered_secs: int0(a.registered_secs),
      logged_in_secs: int0(a.logged_in_secs),
      queue_login_secs: int0(a.queue_login_secs),
      available_secs: int0(a.available_secs),
      idle_secs: int0(a.idle_secs),
      idle_dnd_secs: int0(a.idle_dnd_secs),
      on_call_secs: int0(a.on_call_secs),
      wrap_secs: int0(a.wrap_secs),
      not_ready_secs: int0(a.not_ready_secs),
      // The unpaid part of paused: reasons not marked productive (lunch, a personal break).
      break_secs: int0(a.break_secs),
      dnd_secs: int0(a.dnd_secs),
      outbound_calls: int0(a.outbound_calls),
      outbound_talk_secs: int0(a.outbound_talk_secs),
      occupancy_pct: a.occupancy_pct ?? null,
      pause_pct: pct(int0(a.not_ready_secs), int0(a.logged_in_secs)),
      ring_no_answer: f.rona,
      rejected: f.rejected,
      pauses_by_reason: byReason,
    };
  });
  // Extensions that only let rings go still belong in the table.
  for (const [ext, f] of fails) {
    if (!want(ext) || people.some((p) => p.extension === ext)) continue;
    people.push({
      extension: ext, name: names[ext] && names[ext] !== ext ? names[ext] : '', kind: membership.has(ext) ? 'agent' : 'extension',
      first_login: null, last_logout: null, logged_in: false, sessions: 0, registered_secs: 0, logged_in_secs: 0,
      queue_login_secs: 0, available_secs: 0, idle_secs: 0, idle_dnd_secs: 0, on_call_secs: 0, wrap_secs: 0, not_ready_secs: 0,
      break_secs: 0, dnd_secs: 0, outbound_calls: 0, outbound_talk_secs: 0, occupancy_pct: null, pause_pct: null, ring_no_answer: f.rona, rejected: f.rejected, pauses_by_reason: {},
    });
  }
  return { people, reasons };
}

// ---------------------------------------------------------------------------
// Queue intervals and login / pause history
// ---------------------------------------------------------------------------

/** '09:00', '09:30': the half hour a moment falls in. */
export const halfHourOf = (d: Date): string => `${String(d.getHours()).padStart(2, '0')}:${d.getMinutes() < 30 ? '00' : '30'}`;

export function buildIntervals(rows: Row[], slaSecsFor: (q: string) => number, queue: string | null, shortSecs = 0): Row[] {
  const queueRows = rows.filter((r) => A.isQueueCall(r) && (!queue || str(r.dst) === queue));
  const by = new Map<string, Row[]>();
  for (const r of queueRows) {
    if (!(r.calldate instanceof Date)) continue;
    const k = halfHourOf(r.calldate);
    by.set(k, [...(by.get(k) ?? []), r]);
  }
  const peaks = peakWaiting(queueRows, halfHourOf);
  const slots = Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`);
  return slots.map((slot) => {
    const list = by.get(slot) ?? [];
    const ans = list.filter((r) => r.status === ANSWERED);
    const ab = list.filter((r) => r.status === ABANDONED).length;
    const waits = ans.map(waitSecs);
    return {
      interval: slot, offered: list.length, answered: ans.length, abandoned: ab, missed: list.length - ans.length - ab,
      answer_pct: pct(ans.length, list.length), sla_pct: slaPct(list, slaSecsFor, shortSecs),
      avg_wait_secs: avg(waits.reduce((s, w) => s + w, 0), waits.length),
      avg_talk_secs: avg(ans.reduce((s, r) => s + int0(r.talk), 0), ans.length),
      max_waiting: peaks.get(slot) ?? 0,
    };
  });
}

export async function computeQueueActivity(
  dateFrom: string | null | undefined, dateTo: string | null | undefined, queue: string | null,
  allowedQueues: Scope, allowedAgents: Scope, limit = 300,
): Promise<Row> {
  const [df, dt] = A.defaultDates(dateFrom, dateTo);
  const want = inScopeFn(allowedAgents);
  const [rows, slaSecsFor, shortSecs, names, logins, pauses] = await Promise.all([
    A.periodCallLogRows(df, dt, allowedQueues, allowedAgents),
    slaLookup(),
    shortAbandonSecs(),
    A.getAgentNames(),
    query(
      `SELECT ext, started_at, ended_at, duration_secs, source FROM queue_login
        WHERE started_at <= ? AND (ended_at IS NULL OR ended_at >= ?) ORDER BY started_at DESC LIMIT 2000`,
      [`${dt} 23:59:59`, `${df} 00:00:00`],
    ).catch(() => [] as Row[]),
    query(
      `SELECT agent_ext, state, reason_code, started_at, ended_at, duration_secs, source FROM agent_activity
        WHERE state IN ('not_ready', 'wrap_up', 'dnd') AND started_at <= ? AND (ended_at IS NULL OR ended_at >= ?)
        ORDER BY started_at DESC LIMIT 2000`,
      [`${dt} 23:59:59`, `${df} 00:00:00`],
    ).catch(() => [] as Row[]),
  ]);
  const label = (ext: string) => (names[ext] && names[ext] !== ext ? names[ext] : '');
  const history = [
    ...logins.filter((l) => want(pyStr(l.ext))).map((l) => ({
      extension: pyStr(l.ext), name: label(pyStr(l.ext)), event: 'queue_login', reason: null,
      started_at: l.started_at, ended_at: l.ended_at, duration_secs: l.duration_secs ?? null, source: l.source,
    })),
    ...pauses.filter((p) => want(pyStr(p.agent_ext))).map((p) => ({
      extension: pyStr(p.agent_ext), name: label(pyStr(p.agent_ext)), event: p.state === 'not_ready' ? 'pause' : p.state,
      reason: p.reason_code ?? null, started_at: p.started_at, ended_at: p.ended_at, duration_secs: p.duration_secs ?? null, source: p.source,
    })),
  ].sort((a, b) => (b.started_at as Date).getTime() - (a.started_at as Date).getTime()).slice(0, limit);
  return { intervals: buildIntervals(rows, slaSecsFor, queue, shortSecs), history };
}

// ---------------------------------------------------------------------------
// One person's page
// ---------------------------------------------------------------------------

export async function computePerson(
  ext: string, dateFrom: string | null | undefined, dateTo: string | null | undefined, allowedQueues: Scope,
): Promise<Row | null> {
  const [df, dt] = A.defaultDates(dateFrom, dateTo);
  const [{ people, short_ring_secs }, activity, queueNames, quality] = await Promise.all([
    computePeople(df, dt, allowedQueues, [ext]),
    computeActivity(df, dt, [ext]),
    dbm.getQueueNamesFromDb().catch(() => ({} as Record<string, string>)),
    computeQuality(df, dt, [ext]),
  ]);
  const person = people.find((p) => p.extension === ext);
  if (!person) return null;
  const rows = (await A.periodCallLogRows(df, dt, allowedQueues, [ext]))
    .filter((r) => str(r.extension) === ext || (isInternal(r) && str(r.src) === ext));
  const byHour = buildDistribution(rows, 'hour', bucketsFor(df, dt, 'hour'), () => Number.MAX_SAFE_INTEGER);
  const byDay = buildDistribution(rows, 'day', bucketsFor(df, dt, 'day'), () => Number.MAX_SAFE_INTEGER);
  const queues = new Map<string, Row>();
  for (const r of rows) {
    if (!A.isQueueCall(r)) continue;
    const q = str(r.dst);
    const row = queues.get(q) ?? { queue: q, name: queueNames[q] ?? null, calls: 0, answered: 0, missed: 0, talk_secs: 0 };
    row.calls += 1;
    if (r.status === ANSWERED) { row.answered += 1; row.talk_secs += int0(r.talk); } else row.missed += 1;
    queues.set(q, row);
  }
  for (const q of person.queues) if (!queues.has(q)) queues.set(q, { queue: q, name: queueNames[q] ?? null, calls: 0, answered: 0, missed: 0, talk_secs: 0 });
  return {
    person,
    short_ring_secs,
    by_hour: byHour,
    by_day: byDay,
    activity: (activity.people as Row[])[0] ?? null,
    reasons: activity.reasons,
    queues: [...queues.values()].sort((a, b) => b.calls - a.calls),
    quality: quality.summary,
  };
}

// ---------------------------------------------------------------------------
// The report catalog: JSON builder + the table its exports write
// ---------------------------------------------------------------------------

export interface ReportParams {
  dateFrom: string | null;
  dateTo: string | null;
  by?: string | null;
  todFrom?: string | null;
  todTo?: string | null;
  queue?: string | null;
  /** One DID (the line callers dialled) for distribution and service level. */
  did?: string | null;
}

export interface ReportDef {
  title: string;
  build: (p: ReportParams, allowedQueues: Scope, allowedAgents: Scope) => Promise<Row>;
  tables: (data: Row) => Array<{ sheet: string; rows: unknown[][] }>;
}

const table = (cols: string[], rows: Row[]): unknown[][] => [cols, ...rows.map((r) => cols.map((c) => r[c] ?? null))];

export const PEOPLE_COLUMNS = [
  'rank', 'extension', 'name', 'kind', 'queues', 'total_calls', 'answered_calls', 'inbound_calls', 'inbound_answered',
  'missed_calls', 'missed_short', 'missed_while_busy', 'answer_rate', 'outbound_calls', 'outbound_answered',
  'internal_calls', 'talk_secs', 'aht_secs', 'sla_pct',
];
const DIST_COLUMNS = [
  'bucket', 'total_calls', 'inbound_calls', 'inbound_answered', 'abandoned_calls', 'missed_calls', 'outbound_calls',
  'outbound_answered', 'internal_calls', 'talk_secs', 'avg_wait_secs', 'max_wait_secs', 'avg_talk_secs', 'answer_pct', 'sla_pct', 'max_waiting',
];

export function distributionBy(v: string | null | undefined): DistributionBy {
  return (DISTRIBUTION_BY as readonly string[]).includes(str(v)) ? (v as DistributionBy) : 'hour';
}

export const REPORTS: Record<string, ReportDef> = {
  people: {
    title: 'People',
    build: (p, q, a) => computePeople(p.dateFrom, p.dateTo, q, a),
    tables: (d) => [{ sheet: 'People', rows: table(PEOPLE_COLUMNS, ((d.people ?? []) as Row[]).map((x) => ({ ...x, queues: (x.queues ?? []).join(' ') }))) }],
  },
  distribution: {
    title: 'Distribution',
    build: (p, q, a) => computeDistribution(p.dateFrom, p.dateTo, distributionBy(p.by), p.todFrom ?? null, p.todTo ?? null, q, a, p.did ?? null),
    tables: (d) => [{ sheet: `By ${d.by}${d.did ? ` - ${d.did}` : ''}`, rows: table(d.by === 'did' ? ['bucket', 'name', ...DIST_COLUMNS.slice(1)] : DIST_COLUMNS, (d.rows ?? []) as Row[]) }],
  },
  service: {
    title: 'Service level',
    build: (p, q, a) => computeServiceLevel(p.dateFrom, p.dateTo, p.todFrom ?? null, p.todTo ?? null, q, a, p.did ?? null),
    tables: (d) => [
      { sheet: 'Answered by wait', rows: table(['within_secs', 'calls', 'delta', 'pct'], d.answered_by_wait ?? []) },
      { sheet: 'Abandoned by wait', rows: table(['within_secs', 'calls', 'delta', 'pct'], d.abandoned_by_wait ?? []) },
      { sheet: 'Unanswered causes', rows: table(['status', 'calls', 'pct'], d.unanswered_causes ?? []) },
      { sheet: 'Call length', rows: table(['from_secs', 'to_secs', 'inbound', 'outbound', 'talk_secs', 'pct'], d.call_length ?? []) },
      ...(d.abandon_position ? [{ sheet: 'Abandon position', rows: table(['position', 'calls', 'pct', 'avg_wait_secs', 'moved_up'], d.abandon_position) }] : []),
    ],
  },
  callers: {
    title: 'Callers',
    build: (p, q, a) => computeCallers(p.dateFrom, p.dateTo, q, a),
    tables: (d) => [
      { sheet: 'Top callers', rows: table(['number', 'name', 'calls', 'answered', 'abandoned', 'missed', 'talk_secs', 'last_call'], d.top_callers ?? []) },
      { sheet: 'Top destinations', rows: table(['number', 'name', 'calls', 'answered', 'talk_secs', 'last_call'], d.top_destinations ?? []) },
      { sheet: 'By DID', rows: table(['did', 'name', 'calls', 'answered', 'abandoned', 'missed', 'answer_pct', 'avg_wait_secs', 'talk_secs'], d.by_did ?? []) },
    ],
  },
  trunks: {
    title: 'Trunks',
    build: (p, _q, a) => computeTrunks(p.dateFrom, p.dateTo, a),
    tables: (d) => [{ sheet: 'Trunks', rows: table(['trunk', 'calls', 'inbound', 'outbound', 'answered', 'talk_secs', 'peak_concurrent', 'peak_at'], d.trunks ?? []) }],
  },
  transfers: {
    title: 'Transfers',
    build: (p, _q, a) => computeTransfers(p.dateFrom, p.dateTo, a),
    tables: (d) => [{ sheet: 'Transfers', rows: table(['from', 'from_name', 'to', 'to_name', 'transfers', 'blind', 'attended', 'last_at'], d.transfers ?? []) }],
  },
  quality: {
    title: 'Call quality',
    build: (p, _q, a) => computeQuality(p.dateFrom, p.dateTo, a),
    tables: (d) => {
      const cols = ['legs', 'good', 'fair', 'poor', 'poor_pct', 'avg_mes', 'avg_jitter_ms', 'avg_loss_pct', 'avg_rtt_ms'];
      return [
        { sheet: 'By extension', rows: table(['extension', 'name', ...cols], d.by_extension ?? []) },
        { sheet: 'By trunk', rows: table(['trunk', ...cols], d.by_trunk ?? []) },
        { sheet: 'Worst legs', rows: table(['at', 'linkedid', 'leg', 'extension', 'channel', 'codec', 'mes', 'jitter_ms', 'loss_pct', 'rtt_ms'], d.worst ?? []) },
      ];
    },
  },
  activity: {
    title: 'Activity and adherence',
    build: (p, _q, a) => computeActivity(p.dateFrom, p.dateTo, a),
    tables: (d) => {
      const reasons = (d.reasons ?? []) as Row[];
      const cols = ['extension', 'name', 'kind', 'first_login', 'last_logout', 'sessions', 'registered_secs', 'logged_in_secs',
        'queue_login_secs', 'available_secs', 'idle_secs', 'idle_dnd_secs', 'on_call_secs', 'wrap_secs', 'not_ready_secs',
        'break_secs', 'dnd_secs', 'outbound_calls', 'outbound_talk_secs', 'occupancy_pct', 'pause_pct', 'ring_no_answer', 'rejected'];
      return [{
        sheet: 'Activity',
        rows: [
          [...cols, ...reasons.map((r) => `pause ${r.label}`)],
          ...((d.people ?? []) as Row[]).map((p) => [...cols.map((c) => p[c] ?? null), ...reasons.map((r) => (p.pauses_by_reason ?? {})[r.code] ?? 0)]),
        ],
      }];
    },
  },
  intervals: {
    title: 'Queue intervals',
    build: (p, q, a) => computeQueueActivity(p.dateFrom, p.dateTo, p.queue ?? null, q, a),
    tables: (d) => [
      { sheet: 'Intervals', rows: table(['interval', 'offered', 'answered', 'abandoned', 'missed', 'answer_pct', 'sla_pct', 'avg_wait_secs', 'avg_talk_secs', 'max_waiting'], d.intervals ?? []) },
      { sheet: 'Login and pauses', rows: table(['extension', 'name', 'event', 'reason', 'started_at', 'ended_at', 'duration_secs', 'source'], d.history ?? []) },
    ],
  },
};

export const REPORT_KEYS = Object.keys(REPORTS);
