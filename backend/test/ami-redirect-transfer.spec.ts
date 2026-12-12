/**
 * OpDesk's own transfer (AMI Redirect) of a call that reached the agent through Local legs (a
 * queue, a ring group, an originated call).
 *
 * The extension's entry sits on a Local/<ext>@... leg, not on the phone. Redirecting the
 * caller's side (the Local;2 half bridged to the phone) makes that leg Dial the target, which
 * moved the entry onto it; then the phone's channel hung up, but it was not the entry's
 * channel, so nothing ended. The agent's card and Active Calls row stayed "in call" for as
 * long as the caller talked to the new agent. Asterisk raises no transfer event for a
 * Redirect, so no resync came to fix it. Replayed from a real call captured on FreePBX.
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
  for (const e of ['1001', '1002']) m.extensions.set(e, { Exten: e, Status: '0' });
  m.setCallOutcomeCallback((ext, status, linkedid) => {
    outcomes.push([ext, status, linkedid]);
  });
  jest.spyOn(m, 'notifyMissedCall').mockImplementation(() => undefined);
  const ev = async (fields: AmiMessage) => {
    await m.dispatchAsync(fields);
    await drain();
  };
  const card = (ext: string) => {
    const s = new AMIEventBridge(m).buildState(null, null) as {
      extensions: Record<string, { status: string }>;
    };
    return s.extensions[ext].status;
  };
  /** The Active Calls panel's rows, by extension. */
  const rows = () => {
    const s = new AMIEventBridge(m).buildState(null, null) as { active_calls: Record<string, unknown> };
    return Object.keys(s.active_calls).sort();
  };
  return { m, pushes, outcomes, ev, card, rows };
}

const L = '5000.1';
const TRUNK = 'PJSIP/trunk-00000001';
const L1 = 'Local/1001@from-queue-00000001;1';
const L2 = 'Local/1001@from-queue-00000001;2';
const P1001 = 'PJSIP/1001-00000002';
const P1002 = 'PJSIP/1002-00000003';

/** An outside caller reaches 1001 through a queue's Local legs; 1001 answers. */
async function queueCallAnswered(ev: (f: AmiMessage) => Promise<void>) {
  await ev({ Event: 'Newchannel', Channel: TRUNK, Uniqueid: L, Linkedid: L, ChannelState: '4', ChannelStateDesc: 'Ring', CallerIDNum: '0791234567', Exten: '0225550100', Context: 'from-trunk' });
  await ev({ Event: 'Newchannel', Channel: L1, Uniqueid: '5000.2', Linkedid: L, ChannelState: '0', ChannelStateDesc: 'Down', CallerIDNum: '0791234567', Exten: '1001', Context: 'from-queue' });
  await ev({ Event: 'Newchannel', Channel: L2, Uniqueid: '5000.3', Linkedid: L, ChannelState: '4', ChannelStateDesc: 'Ring', CallerIDNum: '0791234567', Exten: '1001', Context: 'from-queue' });
  await ev({ Event: 'DialBegin', Channel: TRUNK, Uniqueid: L, Linkedid: L, CallerIDNum: '0791234567', DestChannel: L1, DestUniqueid: '5000.2', DestLinkedid: L, DestExten: '1001', DialString: 'Local/1001@from-queue/n' });
  await ev({ Event: 'Newchannel', Channel: P1001, Uniqueid: '5000.4', Linkedid: L, ChannelState: '0', ChannelStateDesc: 'Down', CallerIDNum: '1001', ConnectedLineNum: '0791234567', Exten: 's', Context: 'from-internal' });
  await ev({ Event: 'Newstate', Channel: P1001, Uniqueid: '5000.4', Linkedid: L, ChannelState: '5', ChannelStateDesc: 'Ringing' });
  await ev({ Event: 'DialBegin', Channel: L2, Uniqueid: '5000.3', Linkedid: L, CallerIDNum: '0791234567', Exten: '1001', DestChannel: P1001, DestUniqueid: '5000.4', DestLinkedid: L, DestExten: '1001', DialString: 'PJSIP/1001' });
  await ev({ Event: 'Newstate', Channel: P1001, Uniqueid: '5000.4', Linkedid: L, ChannelState: '6', ChannelStateDesc: 'Up' });
  await ev({ Event: 'DialEnd', Channel: L2, Uniqueid: '5000.3', Linkedid: L, Exten: '1001', DestChannel: P1001, DestUniqueid: '5000.4', DestLinkedid: L, DialStatus: 'ANSWER' });
  await ev({ Event: 'Newstate', Channel: L2, Uniqueid: '5000.3', Linkedid: L, ChannelState: '6', ChannelStateDesc: 'Up' });
  await ev({ Event: 'Newstate', Channel: L1, Uniqueid: '5000.2', Linkedid: L, ChannelState: '6', ChannelStateDesc: 'Up' });
  await ev({ Event: 'DialEnd', Channel: TRUNK, Uniqueid: L, Linkedid: L, DestChannel: L1, DestUniqueid: '5000.2', DestLinkedid: L, DialStatus: 'ANSWER' });
}

/** OpDesk redirects the caller's half (L2, bridged to 1001's phone) to 1002, which answers. */
async function redirectCallerTo1002(ev: (f: AmiMessage) => Promise<void>) {
  await ev({ Event: 'Newchannel', Channel: P1002, Uniqueid: '5000.5', Linkedid: L, ChannelState: '0', ChannelStateDesc: 'Down', CallerIDNum: '1002', Exten: 's', Context: 'from-internal' });
  await ev({ Event: 'Newstate', Channel: P1002, Uniqueid: '5000.5', Linkedid: L, ChannelState: '5', ChannelStateDesc: 'Ringing' });
  await ev({ Event: 'DialBegin', Channel: L2, Uniqueid: '5000.3', Linkedid: L, Exten: '1002', Context: 'dialOne-with-exten', DestChannel: P1002, DestUniqueid: '5000.5', DestLinkedid: L, DestExten: '1002', DialString: 'PJSIP/1002' });
  await ev({ Event: 'NewConnectedLine', Channel: L2, Uniqueid: '5000.3', Linkedid: L, ConnectedLineNum: '1002' });
  // The phone left the bridge when its peer was redirected; Asterisk hangs it up.
  await ev({ Event: 'Hangup', Channel: P1001, Uniqueid: '5000.4', Linkedid: L, Cause: '16' });
}

async function newAgentAnswers(ev: (f: AmiMessage) => Promise<void>) {
  await ev({ Event: 'Newstate', Channel: P1002, Uniqueid: '5000.5', Linkedid: L, ChannelState: '6', ChannelStateDesc: 'Up' });
  await ev({ Event: 'DialEnd', Channel: L2, Uniqueid: '5000.3', Linkedid: L, Exten: '1002', DestChannel: P1002, DestUniqueid: '5000.5', DestLinkedid: L, DialStatus: 'ANSWER' });
}

async function everyoneHangsUp(ev: (f: AmiMessage) => Promise<void>) {
  await ev({ Event: 'Hangup', Channel: P1002, Uniqueid: '5000.5', Linkedid: L, Cause: '16' });
  await ev({ Event: 'Hangup', Channel: L2, Uniqueid: '5000.3', Linkedid: L, Cause: '16' });
  await ev({ Event: 'Hangup', Channel: L1, Uniqueid: '5000.2', Linkedid: L, Cause: '16' });
  await ev({ Event: 'Hangup', Channel: TRUNK, Uniqueid: L, Linkedid: L, Cause: '16' });
}

test('the caller is redirected to another agent: the first agent is free as soon as its phone hangs up', async () => {
  const { m, outcomes, ev, card, rows } = setup();
  await queueCallAnswered(ev);
  expect(card('1001')).toBe('in_call');
  expect(rows()).toContain('1001');

  await redirectCallerTo1002(ev);
  expect(card('1001')).toBe('idle');
  // Kept for the call's final report, flagged ended: no card, no row.
  expect(m.displayCall('1001')?.['ended']).toBe(true);

  await newAgentAnswers(ev);
  // Still free while the caller talks to 1002 (the Local leg's later events don't bring it back).
  expect(card('1001')).toBe('idle');
  expect(card('1002')).toBe('in_call');
  expect(rows()).not.toContain('1001');

  await everyoneHangsUp(ev);
  expect(card('1001')).toBe('idle');
  expect(card('1002')).toBe('idle');
  expect(m.activeCalls.size).toBe(0);
  expect(m.heldCalls.size).toBe(0);
  // 1001's part of the call is still reported, once, as answered.
  expect(outcomes.filter(([e, , l]) => e === '1001' && l === L)).toEqual([['1001', 'ANSWERED', L]]);
});

test('the redirect target never answers: the first agent stays free while it rings', async () => {
  const { m, ev, card } = setup();
  await queueCallAnswered(ev);
  await redirectCallerTo1002(ev);
  expect(card('1001')).toBe('idle');
  await ev({ Event: 'DialEnd', Channel: L2, Uniqueid: '5000.3', Linkedid: L, Exten: '1002', DestChannel: P1002, DestUniqueid: '5000.5', DestLinkedid: L, DialStatus: 'NOANSWER' });
  await ev({ Event: 'Hangup', Channel: P1002, Uniqueid: '5000.5', Linkedid: L, Cause: '19' });
  expect(card('1001')).toBe('idle');
  await ev({ Event: 'Hangup', Channel: L2, Uniqueid: '5000.3', Linkedid: L, Cause: '16' });
  await ev({ Event: 'Hangup', Channel: L1, Uniqueid: '5000.2', Linkedid: L, Cause: '16' });
  await ev({ Event: 'Hangup', Channel: TRUNK, Uniqueid: L, Linkedid: L, Cause: '16' });
  expect(m.activeCalls.size).toBe(0);
});

test('the agent hangs up on a queue call: the entry ends as before', async () => {
  const { m, outcomes, ev, card } = setup();
  await queueCallAnswered(ev);
  await ev({ Event: 'Hangup', Channel: P1001, Uniqueid: '5000.4', Linkedid: L, Cause: '16' });
  expect(card('1001')).toBe('idle');
  await ev({ Event: 'Hangup', Channel: L2, Uniqueid: '5000.3', Linkedid: L, Cause: '16' });
  await ev({ Event: 'Hangup', Channel: L1, Uniqueid: '5000.2', Linkedid: L, Cause: '16' });
  await ev({ Event: 'Hangup', Channel: TRUNK, Uniqueid: L, Linkedid: L, Cause: '16' });
  expect(m.activeCalls.size).toBe(0);
  expect(outcomes.filter(([e, , l]) => e === '1001' && l === L)).toEqual([['1001', 'ANSWERED', L]]);
});

test("a phone leg that only rang (another device of the extension answered) doesn't end the call", async () => {
  const { m, ev, card } = setup();
  await queueCallAnswered(ev);
  // A second registered device of 1001 rang on the same call and is cancelled.
  await ev({ Event: 'Newchannel', Channel: 'PJSIP/1001-00000009', Uniqueid: '5000.9', Linkedid: L, ChannelState: '0', ChannelStateDesc: 'Down', CallerIDNum: '1001', Exten: 's', Context: 'from-internal' });
  await ev({ Event: 'Hangup', Channel: 'PJSIP/1001-00000009', Uniqueid: '5000.9', Linkedid: L, Cause: '26' });
  expect(card('1001')).toBe('in_call');
  expect(m.displayCall('1001')).toBeDefined();
});
