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
import type { QoSData } from '../types';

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
