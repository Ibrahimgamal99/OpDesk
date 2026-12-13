/**
 * Who is an extension in the live view: a trunk named with digits (SIP/4321-...), a 3-5 digit
 * DID, a supervisor limited to a group, a Down entry. The agent's row, its caller and its CRM
 * record must not depend on how a trunk or a DID is numbered. Invented numbers; no AMI, no DB.
 */
jest.mock('../src/db/db-manager', () => ({ getSetting: jest.fn(async (_k: string, d: unknown) => d) }));
jest.mock('../src/services/vad-runner', () => ({ schedule: jest.fn() }));

import { AMIEventBridge } from '../src/core/event-bridge';
import { setTrunkNames } from '../src/core/pbx-trunks';
import { AMIExtensionsMonitor, extFromChannel } from '../src/services/ami';

type State = { extensions: Record<string, { status: string }>; active_calls: Record<string, unknown> };

function monitor(exts = ['201', '202', '203']): AMIExtensionsMonitor {
  const m = new AMIExtensionsMonitor({ host: '127.0.0.1', port: 1 });
  m.monitored = new Set(exts);
  return m;
}
const state = (m: AMIExtensionsMonitor, scope: string[] | null = null) => new AMIEventBridge(m).buildState(scope, null) as unknown as State;
const rows = (m: AMIExtensionsMonitor, scope: string[] | null = null) => Object.keys(state(m, scope).active_calls);
const flush = () => new Promise((r) => setImmediate(r));

/** Caller -> trunk channel -> DID -> PJSIP/<ext>, answered. */
async function inbound(m: AMIExtensionsMonitor, n: number, ext: string, caller: string, trunkCh: string, did: string) {
  const L = `17000000${n}0.1`;
  const pch = `PJSIP/${ext}-000000${n}2`;
  const ev = (e: Record<string, string>) => m.dispatchAsync({ Linkedid: L, ...e });
  await ev({ Event: 'Newchannel', Channel: trunkCh, CallerIDNum: caller, Exten: did, Context: 'from-trunk', Uniqueid: L });
  await ev({ Event: 'Newchannel', Channel: pch, CallerIDNum: caller, Exten: 's', Context: 'from-internal', Uniqueid: L + '2' });
  await ev({ Event: 'DialBegin', Channel: trunkCh, DestChannel: pch, DestExten: ext, DialString: ext, Uniqueid: L, DestLinkedid: L });
  await ev({ Event: 'Newstate', Channel: pch, ChannelState: '6', ChannelStateDesc: 'Up' });
  await ev({ Event: 'DialEnd', Channel: trunkCh, DestChannel: pch, DialStatus: 'ANSWER', Uniqueid: L, DestLinkedid: L });
  return { L, pch };
}

beforeEach(() => setTrunkNames(['4321', 'carrier']));
afterEach(() => setTrunkNames([]));

describe('a trunk named with digits only', () => {
  it('names no extension', () => {
    expect(extFromChannel('SIP/4321-00000011')).toBeNull();
    expect(extFromChannel('PJSIP/201-00000012')).toBe('201');
  });

  it('an inbound call lists the agent, with the outside caller', async () => {
    const m = monitor();
    await inbound(m, 1, '201', '0551111111', 'SIP/4321-00000011', '0114445555');
    expect(rows(m)).toEqual(['201']);
    expect(m.activeCalls.get('201')!['caller']).toBe('0551111111');
    expect(m.activeCalls.has('4321')).toBe(false);
  });

  it('two calls at once list both agents', async () => {
    const m = monitor();
    await inbound(m, 1, '201', '0551111111', 'SIP/4321-00000011', '0114445555');
    await inbound(m, 2, '202', '0552222222', 'SIP/4321-00000021', '0114445555');
    expect(rows(m).sort()).toEqual(['201', '202']);
  });

  it("the agent's CRM record is sent, never one for the trunk", async () => {
    const m = monitor();
    const sent = jest.spyOn(m, 'sendCrmData').mockResolvedValue(undefined);
    const { L, pch } = await inbound(m, 3, '201', '0551234567', 'SIP/4321-00000031', '0114445555');
    await m.dispatchAsync({ Event: 'Hangup', Channel: pch, Uniqueid: L + '2', Linkedid: L, Cause: '16' });
    await m.dispatchAsync({ Event: 'Hangup', Channel: 'SIP/4321-00000031', Uniqueid: L, Linkedid: L, Cause: '16' });
    await flush(); await flush();
    const keys = sent.mock.calls.map((c) => c[0]);
    expect(keys).toContain('201');
    expect(keys).not.toContain('4321');
  });

  it('without a trunk list (read failed), the extension list still keeps the agent listed', async () => {
    setTrunkNames([]);
    const m = monitor();
    await inbound(m, 1, '201', '0551111111', 'SIP/4321-00000011', '0114445555');
    expect(rows(m)).toEqual(['201']);
    expect(m.activeCalls.get('201')!['caller']).toBe('0551111111');
  });
});

describe('a DID of 3-5 digits', () => {
  it('is not the caller: the agent is listed (named trunk)', async () => {
    const m = monitor();
    await inbound(m, 4, '201', '0551234567', 'PJSIP/carrier-00000041', '7000');
    expect(rows(m)).toEqual(['201']);
    expect(m.activeCalls.get('201')!['caller']).toBe('0551234567');
  });
});

describe('Active Calls rules', () => {
  async function internal201to202(m: AMIExtensionsMonitor) {
    const L = '1700000400.1';
    const ev = (e: Record<string, string>) => m.dispatchAsync({ Linkedid: L, ...e });
    await ev({ Event: 'Newchannel', Channel: 'PJSIP/201-00000041', CallerIDNum: '201', Exten: '202', Context: 'from-internal', Uniqueid: L });
    await ev({ Event: 'Newchannel', Channel: 'PJSIP/202-00000042', CallerIDNum: '201', Exten: 's', Context: 'from-internal', Uniqueid: L + '2' });
    await ev({ Event: 'DialBegin', Channel: 'PJSIP/201-00000041', DestChannel: 'PJSIP/202-00000042', DestExten: '202', DialString: '202', Uniqueid: L, DestLinkedid: L });
    await ev({ Event: 'Newstate', Channel: 'PJSIP/202-00000042', ChannelState: '6', ChannelStateDesc: 'Up' });
    await ev({ Event: 'Newstate', Channel: 'PJSIP/201-00000041', ChannelState: '6', ChannelStateDesc: 'Up' });
  }

  it('an internal call shows once to an admin', async () => {
    const m = monitor();
    await internal201to202(m);
    expect(rows(m)).toEqual(['201']);
  });

  it('a supervisor whose group has only the callee still sees the call', async () => {
    const m = monitor();
    await internal201to202(m);
    expect(rows(m, ['202'])).toEqual(['202']);
  });

  it('a supervisor whose group has both sees it once, from the caller', async () => {
    const m = monitor();
    await internal201to202(m);
    expect(rows(m, ['201', '202'])).toEqual(['201']);
  });

  it('a Down entry is neither a card call nor a row', () => {
    const m = monitor(['203']);
    m.activeCalls.set('203', { channel: 'PJSIP/203-00000051', state: 'Down', start_time: new Date() });
    const s = state(m);
    expect(['in_call', 'dialing', 'ringing']).not.toContain(s.extensions['203'].status);
    expect(Object.keys(s.active_calls)).toEqual([]);
  });
});
