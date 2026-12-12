/**
 * Call waiting: a second call rings an extension that is already talking.
 *
 * active_calls holds one entry per extension, and the second call's legs wrote into the entry
 * of the call in progress. When the second call ended first (rejected, or the caller gave
 * up) its final hangup deleted the extension's entry, or re-pointed it at the first call's
 * channel with the second call's caller and Linkedid: the card lost the call it was on (or
 * showed the wrong party), and the rejected call went out as ANSWERED with the first call's
 * answer time. Found with real calls between two phones on FreePBX.
 *
 * Every scenario: 1001 talks to 1002 (call A); an outside caller rings 1001 (call B).
 */

jest.mock('../src/db/db-manager', () => ({
  insertCallNotification: jest.fn(async () => 1),
  getAgentNameByExtension: jest.fn(async () => null),
  insertWebhookDelivery: jest.fn(async () => 1),
  recordSupervision: jest.fn(async () => true),
  getSetting: jest.fn(async (_k: string, d: unknown) => d),
}));
jest.mock('../src/services/call-log', () => ({
  ...jest.requireActual('../src/services/call-log'),
  crmIdentityFromCdr: jest.fn(async () => ({})),
}));
jest.mock('../src/services/vad-runner', () => ({ schedule: jest.fn() }));

import { AMIEventBridge } from '../src/core/event-bridge';
import { CRMSyncConfig } from '../src/integrations/crm';
import { AMIExtensionsMonitor, type AmiMessage } from '../src/services/ami';

const drain = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r));
};

function setup() {
  const pushes: Record<string, unknown>[] = [];
  const outcomes: Array<[string, string, string]> = [];
  const m = new AMIExtensionsMonitor({
    host: '127.0.0.1',
    port: 1,
    crmConnector: {
      serverUrl: 'http://crm.test',
      endpointPath: '/api/calls',
      sendCallData: async (data: Record<string, unknown>) => {
        pushes.push({ ...data });
        return { success: true, status_code: 200, data: null };
      },
    } as never,
    crmSyncConfig: new CRMSyncConfig({ enabled: true, fields: [] }),
  });
  m.monitored = new Set(['1001', '1002']);
  // Hints Idle: the card follows the tracked calls alone.
  for (const e of ['1001', '1002']) m.extensions.set(e, { Exten: e, Status: '0' });
  m.setCallOutcomeCallback((ext, status, linkedid) => {
    outcomes.push([ext, status, linkedid]);
  });
  const missed: string[] = [];
  jest.spyOn(m, 'notifyMissedCall').mockImplementation((ext: string, caller: string | null) => {
    missed.push(`${ext} <- ${caller}`);
  });
  const ev = async (fields: AmiMessage) => {
    await m.dispatchAsync(fields);
    await drain();
  };
  /** What the 1001 card shows: status and far end. */
  const card = () => {
    const s = new AMIEventBridge(m).buildState(null, null) as {
      extensions: Record<string, { status: string; call_info: { talking_to?: string } | null }>;
    };
    const e = s.extensions['1001'];
    return { status: e.status, talking_to: e.call_info?.talking_to ?? null };
  };
  return { m, pushes, outcomes, missed, ev, card };
}

const A = '3000.1';
const B = '3100.1';

async function callAInProgress(ev: (f: AmiMessage) => Promise<void>) {
  await ev({ Event: 'Newchannel', Channel: 'PJSIP/1001-0000000a', Uniqueid: A, Linkedid: A, ChannelState: '4', ChannelStateDesc: 'Ring', CallerIDNum: '1001', Exten: '1002', Context: 'from-internal' });
  await ev({ Event: 'Newchannel', Channel: 'PJSIP/1002-0000000b', Uniqueid: '3000.2', Linkedid: A, ChannelState: '0', ChannelStateDesc: 'Down', CallerIDNum: '1002', ConnectedLineNum: '1001', Exten: 's', Context: 'from-internal' });
  await ev({ Event: 'DialBegin', Channel: 'PJSIP/1001-0000000a', Uniqueid: A, Linkedid: A, CallerIDNum: '1001', DestChannel: 'PJSIP/1002-0000000b', DestUniqueid: '3000.2', DestExten: '1002', DialString: 'PJSIP/1002' });
  await ev({ Event: 'Newstate', Channel: 'PJSIP/1002-0000000b', Uniqueid: '3000.2', Linkedid: A, ChannelState: '6', ChannelStateDesc: 'Up' });
  await ev({ Event: 'DialEnd', Channel: 'PJSIP/1001-0000000a', Uniqueid: A, Linkedid: A, DestChannel: 'PJSIP/1002-0000000b', DestUniqueid: '3000.2', DestExten: '1002', DialStatus: 'ANSWER' });
  await ev({ Event: 'Newstate', Channel: 'PJSIP/1001-0000000a', Uniqueid: A, Linkedid: A, ChannelState: '6', ChannelStateDesc: 'Up' });
}

async function callBRings(ev: (f: AmiMessage) => Promise<void>) {
  await ev({ Event: 'Newchannel', Channel: 'PJSIP/trunk-0000000c', Uniqueid: B, Linkedid: B, ChannelState: '4', ChannelStateDesc: 'Ring', CallerIDNum: '0791234567', Exten: '0225550100', Context: 'from-trunk' });
  await ev({ Event: 'Newchannel', Channel: 'PJSIP/1001-0000000d', Uniqueid: '3100.2', Linkedid: B, ChannelState: '0', ChannelStateDesc: 'Down', CallerIDNum: '1001', ConnectedLineNum: '0791234567', Exten: 's', Context: 'from-internal' });
  await ev({ Event: 'DialBegin', Channel: 'PJSIP/trunk-0000000c', Uniqueid: B, Linkedid: B, CallerIDNum: '0791234567', DestChannel: 'PJSIP/1001-0000000d', DestUniqueid: '3100.2', DestExten: '1001', DialString: '1001' });
  await ev({ Event: 'Newstate', Channel: 'PJSIP/1001-0000000d', Uniqueid: '3100.2', Linkedid: B, ChannelState: '5', ChannelStateDesc: 'Ringing' });
}

async function callAEnds(ev: (f: AmiMessage) => Promise<void>) {
  await ev({ Event: 'Hangup', Channel: 'PJSIP/1002-0000000b', Uniqueid: '3000.2', Linkedid: A, Cause: '16' });
  await ev({ Event: 'Hangup', Channel: 'PJSIP/1001-0000000a', Uniqueid: A, Linkedid: A, Cause: '16' });
}

test('the second call is rejected: the card stays on the call in progress', async () => {
  const { m, pushes, outcomes, missed, ev, card } = setup();
  await callAInProgress(ev);
  expect(card()).toEqual({ status: 'in_call', talking_to: '1002' });

  await callBRings(ev);
  // While it rings, the card still shows the call 1001 is talking on.
  expect(card()).toEqual({ status: 'in_call', talking_to: '1002' });

  // 1001 rejects it; the trunk goes on (voicemail), then hangs up.
  await ev({ Event: 'DialEnd', Channel: 'PJSIP/trunk-0000000c', Uniqueid: B, Linkedid: B, DestChannel: 'PJSIP/1001-0000000d', DestUniqueid: '3100.2', DestExten: '1001', DialStatus: 'BUSY' });
  await ev({ Event: 'Hangup', Channel: 'PJSIP/1001-0000000d', Uniqueid: '3100.2', Linkedid: B, Cause: '17' });
  expect(card()).toEqual({ status: 'in_call', talking_to: '1002' });
  expect(m.activeCalls.get('1001')).toMatchObject({ channel: 'PJSIP/1001-0000000a', linkedid: A });
  await ev({ Event: 'Hangup', Channel: 'PJSIP/trunk-0000000c', Uniqueid: B, Linkedid: B, Cause: '16' });
  expect(card()).toEqual({ status: 'in_call', talking_to: '1002' });
  // The rejected call is 1001's missed call from the outside caller (as without call
  // waiting), never an answered one.
  expect(outcomes.filter(([e, s, l]) => e === '1001' && s === 'ANSWERED' && l === B)).toEqual([]);
  expect(missed.filter((n) => n.startsWith('1001 '))).toEqual(['1001 <- 0791234567']);

  await callAEnds(ev);
  expect(outcomes.filter(([e, , l]) => e === '1001' && l === A)).toEqual([['1001', 'ANSWERED', A]]);
  expect(pushes.map((x) => [x.caller, x.destination, x.call_status])).toEqual([['1001', '1002', 'ANSWERED']]);
  expect(m.activeCalls.has('1001')).toBe(false);
  expect(m.heldCalls.size).toBe(0);
  expect(card().status).toBe('idle');
});

test('the second caller gives up while it rings: the call in progress is kept', async () => {
  const { m, outcomes, ev, card } = setup();
  await callAInProgress(ev);
  await callBRings(ev);

  await ev({ Event: 'Hangup', Channel: 'PJSIP/trunk-0000000c', Uniqueid: B, Linkedid: B, Cause: '16' });
  await ev({ Event: 'DialEnd', Channel: 'PJSIP/trunk-0000000c', Uniqueid: B, Linkedid: B, DestChannel: 'PJSIP/1001-0000000d', DestUniqueid: '3100.2', DestExten: '1001', DialStatus: 'CANCEL' });
  await ev({ Event: 'Hangup', Channel: 'PJSIP/1001-0000000d', Uniqueid: '3100.2', Linkedid: B, Cause: '0' });
  expect(card()).toEqual({ status: 'in_call', talking_to: '1002' });
  expect(m.activeCalls.get('1001')).toMatchObject({ channel: 'PJSIP/1001-0000000a', linkedid: A });
  expect(outcomes.filter(([e, s, l]) => e === '1001' && s === 'ANSWERED' && l === B)).toEqual([]);

  await callAEnds(ev);
  expect(outcomes.filter(([e, , l]) => e === '1001' && l === A)).toEqual([['1001', 'ANSWERED', A]]);
  expect(m.activeCalls.has('1001')).toBe(false);
});

test('the second call is answered, then each call ends: one answered outcome each, nothing left', async () => {
  const { m, pushes, outcomes, ev, card } = setup();
  await callAInProgress(ev);
  await callBRings(ev);
  // 1001 answers B (A on hold on the phone).
  await ev({ Event: 'Newstate', Channel: 'PJSIP/1001-0000000d', Uniqueid: '3100.2', Linkedid: B, ChannelState: '6', ChannelStateDesc: 'Up' });
  await ev({ Event: 'DialEnd', Channel: 'PJSIP/trunk-0000000c', Uniqueid: B, Linkedid: B, DestChannel: 'PJSIP/1001-0000000d', DestUniqueid: '3100.2', DestExten: '1001', DialStatus: 'ANSWER' });
  expect(card()).toEqual({ status: 'in_call', talking_to: '0791234567' });

  // 1002 hangs up A: 1001 is still on B (A's outcome frame is withheld while it talks, see
  // ami-call-outcome-guard.spec.ts).
  await callAEnds(ev);
  expect(card()).toEqual({ status: 'in_call', talking_to: '0791234567' });

  await ev({ Event: 'Hangup', Channel: 'PJSIP/1001-0000000d', Uniqueid: '3100.2', Linkedid: B, Cause: '16' });
  await ev({ Event: 'Hangup', Channel: 'PJSIP/trunk-0000000c', Uniqueid: B, Linkedid: B, Cause: '16' });
  expect(outcomes.filter(([e, , l]) => e === '1001' && l === B)).toEqual([['1001', 'ANSWERED', B]]);
  expect(m.activeCalls.has('1001')).toBe(false);
  expect(m.heldCalls.size).toBe(0);
  expect(card().status).toBe('idle');
  expect(pushes.map((x) => [x.caller, x.destination, x.call_status, x.call_type])).toEqual([
    ['1001', '1002', 'ANSWERED', 'internal'],
    ['0791234567', '1001', 'ANSWERED', 'inbound'],
  ]);
});

test('the second call is answered and ends first: the card goes back to the first call', async () => {
  const { m, ev, card } = setup();
  await callAInProgress(ev);
  await callBRings(ev);
  await ev({ Event: 'Newstate', Channel: 'PJSIP/1001-0000000d', Uniqueid: '3100.2', Linkedid: B, ChannelState: '6', ChannelStateDesc: 'Up' });
  await ev({ Event: 'DialEnd', Channel: 'PJSIP/trunk-0000000c', Uniqueid: B, Linkedid: B, DestChannel: 'PJSIP/1001-0000000d', DestUniqueid: '3100.2', DestExten: '1001', DialStatus: 'ANSWER' });

  await ev({ Event: 'Hangup', Channel: 'PJSIP/trunk-0000000c', Uniqueid: B, Linkedid: B, Cause: '16' });
  await ev({ Event: 'Hangup', Channel: 'PJSIP/1001-0000000d', Uniqueid: '3100.2', Linkedid: B, Cause: '16' });
  expect(card()).toEqual({ status: 'in_call', talking_to: '1002' });
  expect(m.activeCalls.get('1001')).toMatchObject({ channel: 'PJSIP/1001-0000000a', linkedid: A });

  await callAEnds(ev);
  expect(m.activeCalls.has('1001')).toBe(false);
});

test('a DialEnd that comes after the rejected leg is gone leaves the call in progress alone', async () => {
  const { m, ev, card } = setup();
  await callAInProgress(ev);
  await callBRings(ev);
  // The leg's Hangup first, the Dial's DialEnd after: 1001's entry is call A again by then.
  await ev({ Event: 'Hangup', Channel: 'PJSIP/1001-0000000d', Uniqueid: '3100.2', Linkedid: B, Cause: '17' });
  await ev({ Event: 'DialEnd', Channel: 'PJSIP/trunk-0000000c', Uniqueid: B, Linkedid: B, DestChannel: 'PJSIP/1001-0000000d', DestUniqueid: '3100.2', DestExten: '1001', DialStatus: 'BUSY' });
  expect(m.activeCalls.get('1001')).toMatchObject({ channel: 'PJSIP/1001-0000000a', linkedid: A });
  expect(m.activeCalls.get('1001')?.dialstatus).not.toBe('BUSY');
  await ev({ Event: 'Hangup', Channel: 'PJSIP/trunk-0000000c', Uniqueid: B, Linkedid: B, Cause: '16' });
  expect(card()).toEqual({ status: 'in_call', talking_to: '1002' });

  // A's own hangup still finds it: nothing is left behind to show a call that is over.
  await callAEnds(ev);
  expect(m.activeCalls.has('1001')).toBe(false);
  expect(card().status).toBe('idle');
});

test('a queue ringing an agent who is talking sets the call in progress aside', async () => {
  const { m, ev, card } = setup();
  await callAInProgress(ev);
  await ev({ Event: 'AgentCalled', Queue: '800', Interface: 'PJSIP/1001', DestChannel: 'PJSIP/1001-0000000e', CallerIDNum: '0790000000', Linkedid: '3200.1' });
  expect(m.activeCalls.get('1001')).toMatchObject({ caller: '0790000000' });
  // Call A, untouched by the queue caller.
  expect(m.heldCalls.get('1001')).toEqual([expect.objectContaining({ channel: 'PJSIP/1001-0000000a', linkedid: A })]);
  expect(m.heldCalls.get('1001')![0].caller).toBeUndefined();
  expect(card()).toEqual({ status: 'in_call', talking_to: '1002' });
});

test('an originated call (Local legs) rejected while talking: the dial API DialEnd leaves the call in progress alone', async () => {
  // As FreePBX does it for an Originate to Local/1001@from-internal (a ring group or queue
  // member leg looks the same): both Local halves are keyed to 1001 by their Exten, and the
  // dial API's own DialEnd carries no Channel and no Linkedid.
  const { m, ev, card } = setup();
  await callAInProgress(ev);
  const L = '3300.1';
  await ev({ Event: 'Newchannel', Channel: 'Local/1001@from-internal-0000000b;1', Uniqueid: L, Linkedid: L, ChannelState: '0', ChannelStateDesc: 'Down', CallerIDNum: '', Exten: '1001', Context: 'from-internal' });
  await ev({ Event: 'Newchannel', Channel: 'Local/1001@from-internal-0000000b;2', Uniqueid: '3300.2', Linkedid: L, ChannelState: '4', ChannelStateDesc: 'Ring', CallerIDNum: '', Exten: '1001', Context: 'from-internal' });
  await ev({ Event: 'Newchannel', Channel: 'PJSIP/1001-00000033', Uniqueid: '3300.3', Linkedid: L, ChannelState: '0', ChannelStateDesc: 'Down', CallerIDNum: '1001', Exten: 's', Context: 'from-internal' });
  await ev({ Event: 'DialBegin', Channel: 'Local/1001@from-internal-0000000b;2', Uniqueid: '3300.2', Linkedid: L, CallerIDNum: '', DestChannel: 'PJSIP/1001-00000033', DestUniqueid: '3300.3', DestLinkedid: L, DestExten: '1001', DialString: 'PJSIP/1001' });
  await ev({ Event: 'Newstate', Channel: 'PJSIP/1001-00000033', Uniqueid: '3300.3', Linkedid: L, ChannelState: '5', ChannelStateDesc: 'Ringing' });
  expect(card()).toEqual({ status: 'in_call', talking_to: '1002' });

  // 1001 rejects it.
  await ev({ Event: 'DialEnd', Channel: 'Local/1001@from-internal-0000000b;2', Uniqueid: '3300.2', Linkedid: L, DestChannel: 'PJSIP/1001-00000033', DestUniqueid: '3300.3', DestLinkedid: L, DestExten: '1001', DialStatus: 'BUSY' });
  await ev({ Event: 'Hangup', Channel: 'PJSIP/1001-00000033', Uniqueid: '3300.3', Linkedid: L, Cause: '17' });
  await ev({ Event: 'DialEnd', DestChannel: 'Local/1001@from-internal-0000000b;1', DestUniqueid: L, DestExten: '1001', DialStatus: 'BUSY' });
  expect(m.activeCalls.get('1001')).toMatchObject({ channel: 'PJSIP/1001-0000000a', linkedid: A });
  await ev({ Event: 'Hangup', Channel: 'Local/1001@from-internal-0000000b;1', Uniqueid: L, Linkedid: L, Cause: '0' });
  await ev({ Event: 'Hangup', Channel: 'Local/1001@from-internal-0000000b;2', Uniqueid: '3300.2', Linkedid: L, Cause: '17' });
  expect(m.activeCalls.get('1001')).toMatchObject({ channel: 'PJSIP/1001-0000000a', linkedid: A });
  expect(card()).toEqual({ status: 'in_call', talking_to: '1002' });

  await callAEnds(ev);
  expect(m.activeCalls.has('1001')).toBe(false);
  expect(card().status).toBe('idle');
});

/** A Status reply listing these channels (Up), as syncActiveCalls / pruneStaleCalls read it. */
function statusReply(m: AMIExtensionsMonitor, channels: Array<[string, string]>) {
  jest.spyOn(m, 'sendActionWithEvents').mockResolvedValue([
    { Response: 'Success' },
    ...channels.map(([Channel, Linkedid]) => ({ Event: 'Status', Channel, Linkedid, ChannelState: '6', ChannelStateDesc: 'Up', CallerIDNum: '' })),
  ] as never);
}

test('a resync keeps the active call active and the other one held aside', async () => {
  const { m, ev, card } = setup();
  await callAInProgress(ev);
  await callBRings(ev);
  await ev({ Event: 'Newstate', Channel: 'PJSIP/1001-0000000d', Uniqueid: '3100.2', Linkedid: B, ChannelState: '6', ChannelStateDesc: 'Up' });
  statusReply(m, [['PJSIP/1001-0000000a', A], ['PJSIP/1002-0000000b', A], ['PJSIP/1001-0000000d', B], ['PJSIP/trunk-0000000c', B]]);
  await m.syncActiveCalls();
  expect(m.activeCalls.get('1001')).toMatchObject({ channel: 'PJSIP/1001-0000000d', linkedid: B });
  expect(m.heldCalls.get('1001')).toEqual([expect.objectContaining({ channel: 'PJSIP/1001-0000000a', linkedid: A })]);
  expect(card()).toEqual({ status: 'in_call', talking_to: '0791234567' });
});

test('a held call whose Hangup never came is pruned once its channel is gone', async () => {
  const { m, ev, card } = setup();
  await callAInProgress(ev);
  await callBRings(ev);
  await ev({ Event: 'Newstate', Channel: 'PJSIP/1001-0000000d', Uniqueid: '3100.2', Linkedid: B, ChannelState: '6', ChannelStateDesc: 'Up' });
  // A's channels vanished without events (an AMI blip); B goes on.
  statusReply(m, [['PJSIP/1001-0000000d', B], ['PJSIP/trunk-0000000c', B]]);
  expect(await m.pruneStaleCalls(new Date(Date.now() + 60_000))).toContain('1001');
  expect(m.heldCalls.has('1001')).toBe(false);
  expect(m.activeCalls.get('1001')).toMatchObject({ channel: 'PJSIP/1001-0000000d' });
  expect(card()).toEqual({ status: 'in_call', talking_to: '0791234567' });
});
