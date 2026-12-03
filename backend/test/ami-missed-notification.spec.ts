/**
 * Missed-call notifications (the bell, and the "Missed call" browser pop-up pushed with it)
 * must never be written for a device leg that answered.
 *
 * Replays 2026-11-24 15:52 on extension 1055: call A rings the browser leg and the mobile-wake
 * fork; the phone answers (the browser leg is cleared with cause 26). While they talk, call B
 * rings 1055 and takes over its active_calls entry. A then ends normally (cause 16), and its
 * hangup was read against B's entry -- no answer_time there -- so A, 3.5 minutes of talk,
 * was notified as MISSED.
 */

import { AMIExtensionsMonitor } from '../src/services/ami';

type Notified = { ext: string; uniqueid: string; reason: string };

// The notification row is the only thing stubbed, so notifyMissedCall's own checks run.
const mockNotified: Notified[] = [];
jest.mock('../src/db/db-manager', () => ({
  ...jest.requireActual('../src/db/db-manager'),
  insertCallNotification: jest.fn(async (extension: string, opts: Record<string, unknown> = {}) => {
    mockNotified.push({ ext: extension, uniqueid: String(opts.callId ?? ''), reason: String(opts.reason ?? '') });
    return 1;
  }),
}));

const A = '1795528360.445';
const B = '1795528581.462';

/** notifyMissedCall inserts on a fire-and-forget task: let it land. */
const settle = () => new Promise((r) => setImmediate(r));

function monitor(monitored = ['1055']) {
  const m = new AMIExtensionsMonitor({ host: '127.0.0.1', port: 9, username: 't', secret: 't' });
  m.monitored = new Set(monitored);
  // Private: the CRM / call-outcome send the hangup paths fire. Recorded, not run.
  const crm: Array<[string, string]> = [];
  (m as unknown as { scheduleCrmSend: (ext: string, info: Record<string, unknown>) => void }).scheduleCrmSend =
    (ext, info) => { crm.push([ext, String(info['linkedid'] ?? '')]); };
  mockNotified.length = 0;
  return { m, notified: mockNotified, crm };
}

function chan(m: AMIExtensionsMonitor, ch: string, uniqueid: string, linkedid: string, opts: { cid?: string; exten?: string; context?: string } = {}): void {
  m.evNewchannel(
    {
      Channel: ch,
      Uniqueid: uniqueid,
      Linkedid: linkedid,
      CallerIDNum: opts.cid ?? '01112100197',
      Exten: opts.exten ?? '1055',
      Context: opts.context ?? 'from-internal',
    },
    '00:00:00',
  );
}

function up(m: AMIExtensionsMonitor, ch: string): void {
  m.evNewstate({ Channel: ch, ChannelStateDesc: 'Up' }, '00:00:00');
}

function hangup(m: AMIExtensionsMonitor, ch: string, uniqueid: string, linkedid: string, cause: string): void {
  m.evHangup({ Channel: ch, Uniqueid: uniqueid, Linkedid: linkedid, Cause: cause }, '00:00:00');
}

/** Call A: the trunk rings the browser leg and the mobile fork; the phone answers. */
function callAnsweredOnPhone(m: AMIExtensionsMonitor): void {
  chan(m, 'PJSIP/opensips-000000b2', A, A, { exten: '0233001122', context: 'from-trunk' });
  chan(m, 'PJSIP/1055-000000b3', '1795528360.446', A);
  chan(m, 'Local/1055@opdesk-mobile-wake-00000037;1', '1795528360.447', A, { context: 'opdesk-mobile-wake' });
  chan(m, 'Local/1055@opdesk-mobile-wake-00000037;2', '1795528360.448', A, { context: 'opdesk-mobile-wake' });
  chan(m, 'PJSIP/1055-000000b4', '1795528363.449', A);
  up(m, 'PJSIP/1055-000000b4');
  up(m, 'Local/1055@opdesk-mobile-wake-00000037;2');
  up(m, 'Local/1055@opdesk-mobile-wake-00000037;1');
  hangup(m, 'PJSIP/1055-000000b3', '1795528360.446', A, '26'); // answered elsewhere
  up(m, 'PJSIP/opensips-000000b2');
}

/** Call A ends normally, in the order Asterisk reported it. */
function callAEnds(m: AMIExtensionsMonitor): void {
  hangup(m, 'Local/1055@opdesk-mobile-wake-00000037;2', '1795528360.448', A, '16');
  hangup(m, 'Local/1055@opdesk-mobile-wake-00000037;1', '1795528360.447', A, '16');
  hangup(m, 'PJSIP/1055-000000b4', '1795528363.449', A, '16');
  hangup(m, 'PJSIP/opensips-000000b2', A, A, '16');
}

test('a call answered on the phone is not notified as missed when it ends during a second ring', async () => {
  const { m, notified, crm } = monitor();
  callAnsweredOnPhone(m);

  // Call B rings 1055 (call waiting) while A is in progress, and is still ringing when A ends.
  chan(m, 'PJSIP/opensips-000000bd', B, B, { cid: '01006124545', exten: '0233001122', context: 'from-trunk' });
  chan(m, 'PJSIP/1055-000000be', '1795528581.463', B, { cid: '01006124545' });
  // As logged live: by the time A ended, only its two Local legs were still tracked under A,
  // so the phone leg's hangup took the "final hangup, channel mismatch" path against B's entry.
  const tracked = (m as unknown as { linkedid2channels: Map<string, Set<string>> }).linkedid2channels.get(A);
  tracked?.delete('PJSIP/opensips-000000b2');
  tracked?.delete('PJSIP/1055-000000b4');

  callAEnds(m);
  await settle();
  expect(notified.filter((n) => n.ext === '1055' && n.uniqueid !== '1795528581.463')).toEqual([]);
  // A's end leaves the ringing call B alone: no CRM push of B's entry, and B stays live.
  expect(crm.filter(([, l]) => l === B)).toEqual([]);
  expect(m.activeCalls.get('1055')?.['linkedid']).toBe(B);
});

test('a call answered on the phone with nothing else ringing is not notified as missed', async () => {
  const { m, notified } = monitor();
  callAnsweredOnPhone(m);
  callAEnds(m);
  await settle();
  expect(notified).toEqual([]);
});

test('a call that only rang is still notified as missed, and only on the extension', async () => {
  const { m, notified } = monitor();
  chan(m, 'PJSIP/opensips-000000bd', B, B, { cid: '01006124545', exten: '0233001122', context: 'from-trunk' });
  chan(m, 'PJSIP/1055-000000be', '1795528581.463', B, { cid: '01006124545' });
  // The caller gives up while it rings.
  hangup(m, 'PJSIP/1055-000000be', '1795528581.463', B, '16');
  hangup(m, 'PJSIP/opensips-000000bd', B, B, '16');
  await settle();
  // Not also on the trunk leg's dialled number (0233001122), which no one has a bell for.
  expect(notified.map((n) => [n.ext, n.uniqueid])).toEqual([['1055', '1795528581.463']]);
});

test('a queue ring a colleague answered is not notified as missed (cause 26)', async () => {
  const { m, notified } = monitor(['1055', '1026']);
  const Q = '1794476883.6080';
  chan(m, 'PJSIP/opensips-00000300', Q, Q, { cid: '01006124545', exten: '0233001122', context: 'from-trunk' });
  chan(m, 'PJSIP/1055-00000301', `${Q}1`, Q, { cid: '01006124545', exten: '1055' });
  chan(m, 'PJSIP/1026-00000302', `${Q}2`, Q, { cid: '01006124545', exten: '1026' });
  // 1026 answers; Asterisk clears 1055's ring with cause 26.
  up(m, 'PJSIP/1026-00000302');
  up(m, 'PJSIP/opensips-00000300');
  hangup(m, 'PJSIP/1055-00000301', `${Q}1`, Q, '26');
  hangup(m, 'PJSIP/1026-00000302', `${Q}2`, Q, '16');
  hangup(m, 'PJSIP/opensips-00000300', Q, Q, '16');
  await settle();
  expect(notified).toEqual([]);
});
