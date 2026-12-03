// Parses the Asterisk RTP QoS string OpDesk's qos-handler saves in the CDR userfield:
//
//   QoS:ssrc=..;themssrc=..;lp=..;rxjitter=..;rxcount=..;txjitter=..;txcount=..;rlp=..;rtt=..;rxmes=..;txmes=..[,Codec:opus],Caller:1234
//
// This is Asterisk's RTPAUDIOQOS, and its units are easy to misread:
//   lp       packets WE did not receive (incoming loss), a COUNT, not a percentage
//   rlp      packets the far end reports it did not receive (outgoing loss), a COUNT
//   rxcount  packets received; txcount packets sent
//   rxjitter / txjitter / rtt   SECONDS (0.0025 = 2.5 ms)
//   rxmes / txmes   Media Experience Score, 0-100; exactly 0 means "not measured"
//                   (no RTCP arrived: every 0 on this PBX has rtt=0 too)
import type { CallLogRecord, CallQosLeg, QoSData } from '../types';

const num = (v: string | undefined): number | null => {
  if (v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const ms = (seconds: number | null): number | null => (seconds === null ? null : seconds * 1000);

const pct = (lost: number | null, total: number | null): number | null => {
  if (lost === null || total === null || total <= 0) return null;
  return Math.min(100, Math.max(0, (lost / total) * 100));
};

export function parseAsteriskQos(raw: string | null | undefined): QoSData | null {
  if (!raw || !raw.startsWith('QoS:')) return null;
  const parts = raw.split(',');
  const metrics: Record<string, string> = {};
  for (const pair of parts[0].slice('QoS:'.length).split(';')) {
    const i = pair.indexOf('=');
    if (i > 0) metrics[pair.slice(0, i).trim()] = pair.slice(i + 1).trim();
  }
  const callerPart = parts.find((p) => p.startsWith('Caller:'));
  const codecPart = parts.find((p) => p.startsWith('Codec:'))?.slice('Codec:'.length).trim();

  const rxPackets = num(metrics.rxcount);
  const txPackets = num(metrics.txcount);
  const rxLostPackets = num(metrics.lp);
  const txLostPackets = num(metrics.rlp);
  const rxMes = num(metrics.rxmes);
  const txMes = num(metrics.txmes);
  const rtt = num(metrics.rtt);

  return {
    rxJitterMs: ms(num(metrics.rxjitter)),
    txJitterMs: ms(num(metrics.txjitter)),
    rxPackets,
    txPackets,
    rxLostPackets,
    txLostPackets,
    // Lost incoming packets never arrived, so they are not in rxcount; lost outgoing ones were sent.
    rxLossPct: pct(rxLostPackets, rxPackets === null || rxLostPackets === null ? null : rxPackets + rxLostPackets),
    txLossPct: pct(txLostPackets, txPackets),
    rxMes: rxMes ? rxMes : null,
    txMes: txMes ? txMes : null,
    // rtt=0 is Asterisk's "no RTCP report yet", not a 0 ms network.
    rttMs: rtt ? ms(rtt) : null,
    caller: callerPart ? callerPart.slice('Caller:'.length).trim() : null,
    codec: codecPart ? codecPart.split('|').join(' / ') : null,
    raw,
  };
}

/** Good / fair / poor, or none when nothing was measured. */
export type QosGrade = 'good' | 'fair' | 'poor' | 'none';

const RANK: Record<QosGrade, number> = { none: -1, good: 0, fair: 1, poor: 2 };

/** The worst of the measured grades; none when nothing was measured. */
export function worstGrade(...grades: QosGrade[]): QosGrade {
  return grades.reduce<QosGrade>((w, g) => (RANK[g] > RANK[w] ? g : w), 'none');
}

// The limits OpDesk uses: loss 1 % / 5 % and jitter 30 / 60 ms (softphone and Call
// History), MES 80 / 60 (Call History), one-way delay 150 / 300 ms (ITU-T G.114).
export const gradeLoss = (pct: number | null): QosGrade => (pct === null ? 'none' : pct <= 1 ? 'good' : pct <= 5 ? 'fair' : 'poor');
export const gradeJitter = (ms: number | null): QosGrade => (ms === null ? 'none' : ms <= 30 ? 'good' : ms <= 60 ? 'fair' : 'poor');
export const gradeMes = (mes: number | null): QosGrade => (mes === null ? 'none' : mes >= 80 ? 'good' : mes >= 60 ? 'fair' : 'poor');
export const gradeDelay = (ms: number | null): QosGrade => (ms === null ? 'none' : ms <= 150 ? 'good' : ms <= 300 ? 'fair' : 'poor');

/** One direction of one hop: audio into the PBX (rx) or out of it (tx). */
export interface QosLane {
  grade: QosGrade;
  lossPct: number | null;
  lostPackets: number | null;
  packets: number | null;
  jitterMs: number | null;
  mes: number | null;
}

function lane(lossPct: number | null, lostPackets: number | null, packets: number | null, jitterMs: number | null, mes: number | null): QosLane {
  return { grade: worstGrade(gradeLoss(lossPct), gradeJitter(jitterMs), gradeMes(mes)), lossPct, lostPackets, packets, jitterMs, mes };
}

/** Audio the PBX received on this leg. Measured whenever packets arrived. */
const rxLane = (q: QoSData): QosLane =>
  q.rxPackets ? lane(q.rxLossPct, q.rxLostPackets, q.rxPackets, q.rxJitterMs, q.rxMes) : lane(null, null, null, null, null);

/** Audio the PBX sent on this leg. Its loss and jitter come from the far end's RTCP reports:
 *  without them (no score and no round trip) the lane is not measured, not clean. */
const txLane = (q: QoSData): QosLane =>
  q.txMes === null && q.rttMs === null
    ? { ...lane(null, null, q.txPackets, null, null), packets: q.txPackets }
    : lane(q.txLossPct, q.txLostPackets, q.txPackets, q.txJitterMs, q.txMes);

export interface QosLegReport {
  qos: QoSData;
  channel: string | null;
  extension: string | null;
  codec: string | null;
  mediaAddr: string | null;
  signalAddr: string | null;
  connectedSeconds: number | null;
  /** Audio the PBX received from this side / sent to this side. */
  toPbx: QosLane;
  fromPbx: QosLane;
}

export interface QosReport {
  /** legs: agent and/or customer known. single: an older call's one leg, side unknown. */
  kind: 'legs' | 'single';
  agent: QosLegReport | null;
  customer: QosLegReport | null;
  single: QosLegReport | null;
  overall: QosGrade;
  /** The worst lane only (loss, jitter, score), without delay: decides "breakups" wording. */
  lanesGrade: QosGrade;
  /** The hop(s) whose lanes are not good. */
  where: 'agent' | 'customer' | 'both' | null;
  /** Mouth-to-ear network delay, one way: half of each leg's round trip, added. */
  oneWayDelayMs: number | null;
  delayGrade: QosGrade;
  mode: 'transcoding' | 'passthrough' | null;
  caller: string | null;
}

/**
 * Everything the Call quality window shows, from a Call History row. Per-leg figures
 * (qos_legs, since 2026-12-01) win; without them the CDR userfield is one leg of unknown
 * side ('single'). Null when the call has no QoS at all.
 */
export function buildQosReport(call: Pick<CallLogRecord, 'QoS' | 'qos_legs' | 'extension'>): QosReport | null {
  const fromCdr = parseAsteriskQos(call.QoS);
  const legs = call.qos_legs ?? [];
  const pick = (kind: 'agent' | 'carrier') =>
    (kind === 'agent' ? legs.find(l => l.leg === 'agent' && l.extension === call.extension) : undefined)
    ?? legs.find(l => l.leg === kind);
  const report = (raw: CallQosLeg | undefined, fallbackCodec: string | null): QosLegReport | null => {
    const q = raw ? parseAsteriskQos(`QoS:${raw.qos}`) : null;
    if (!raw || !q) return null;
    return {
      qos: q, channel: raw.channel ?? null, extension: raw.extension, codec: raw.codec ?? fallbackCodec,
      mediaAddr: raw.media_addr ?? null, signalAddr: raw.signal_addr ?? null, connectedSeconds: raw.connected_seconds ?? null,
      toPbx: rxLane(q), fromPbx: txLane(q),
    };
  };
  const agent = report(pick('agent'), fromCdr?.codec ?? null);
  const customer = report(pick('carrier'), null);
  const caller = fromCdr?.caller ?? null;

  if (!agent && !customer) {
    if (!fromCdr) return null;
    const single: QosLegReport = {
      qos: fromCdr, channel: null, extension: null, codec: fromCdr.codec, mediaAddr: null, signalAddr: null,
      connectedSeconds: null, toPbx: rxLane(fromCdr), fromPbx: txLane(fromCdr),
    };
    const delay = fromCdr.rttMs === null ? null : fromCdr.rttMs / 2;
    return {
      kind: 'single', agent: null, customer: null, single,
      overall: worstGrade(single.toPbx.grade, single.fromPbx.grade, gradeDelay(delay)),
      lanesGrade: worstGrade(single.toPbx.grade, single.fromPbx.grade),
      where: null, oneWayDelayMs: delay, delayGrade: gradeDelay(delay), mode: null, caller,
    };
  }

  const bad = (l: QosLegReport | null) => !!l && (RANK[l.toPbx.grade] > 0 || RANK[l.fromPbx.grade] > 0);
  const where = bad(agent) && bad(customer) ? 'both' : bad(agent) ? 'agent' : bad(customer) ? 'customer' : null;
  const rtts = [agent?.qos.rttMs, customer?.qos.rttMs].filter((v): v is number => typeof v === 'number');
  const delay = rtts.length ? rtts.reduce((a, b) => a + b, 0) / 2 : null;
  const codecs = [agent?.codec, customer?.codec];
  const mode = codecs.every(c => !!c) ? (codecs[0] === codecs[1] ? 'passthrough' : 'transcoding') : null;
  const lanes = [agent?.toPbx, agent?.fromPbx, customer?.toPbx, customer?.fromPbx].map(l => l?.grade ?? 'none');
  return {
    kind: 'legs', agent, customer, single: null,
    overall: worstGrade(...lanes, gradeDelay(delay)),
    lanesGrade: worstGrade(...lanes),
    where, oneWayDelayMs: delay, delayGrade: gradeDelay(delay), mode, caller,
  };
}
