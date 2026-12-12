/**
 * A slow event consumer must not hold the call tracker.
 *
 * Agent presence writes to MySQL on call events, and the AMI pipeline awaited it: when the
 * disk stalled (seen on the FreePBX VM: the ext4 journal stuck, commits hanging for minutes)
 * every later AMI event waited behind that write, Hangups included, and the cards and Active
 * Calls kept showing calls that were over. A detached callback gets its own ordered queue.
 */

jest.mock('../src/db/db-manager', () => ({
  insertCallNotification: jest.fn(async () => 1),
  getAgentNameByExtension: jest.fn(async () => null),
}));
jest.mock('../src/services/vad-runner', () => ({ schedule: jest.fn() }));

import { AMIExtensionsMonitor, type AmiMessage } from '../src/services/ami';

const L = '4000.1';
const callEvents: AmiMessage[] = [
  { Event: 'Newchannel', Channel: 'PJSIP/1001-00000001', Uniqueid: L, Linkedid: L, ChannelState: '4', ChannelStateDesc: 'Ring', CallerIDNum: '1001', Exten: '*43', Context: 'from-internal' },
  { Event: 'Newstate', Channel: 'PJSIP/1001-00000001', Uniqueid: L, Linkedid: L, ChannelState: '6', ChannelStateDesc: 'Up' },
  { Event: 'Hangup', Channel: 'PJSIP/1001-00000001', Uniqueid: L, Linkedid: L, Cause: '16' },
];

function monitor() {
  const m = new AMIExtensionsMonitor({ host: '127.0.0.1', port: 1 });
  m.monitored = new Set(['1001']);
  return m;
}

/** A consumer whose first call blocks (a stalled DB write) until released. */
function stalledConsumer() {
  const seen: string[] = [];
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const cb = async (p: AmiMessage) => {
    seen.push(String(p['Event']));
    if (seen.length === 1) await gate;
  };
  return { cb, seen, release: () => release() };
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
};

test('a detached consumer that stalls does not hold the Hangup: the call is gone at once', async () => {
  const m = monitor();
  const slow = stalledConsumer();
  m.registerEventCallback(slow.cb, { detached: true });

  for (const ev of callEvents.slice(0, 2)) await m.dispatchAsync(ev);
  expect(m.activeCalls.get('1001')).toMatchObject({ channel: 'PJSIP/1001-00000001' });
  await m.dispatchAsync(callEvents[2]);
  // The tracker already knows the call is over, while the consumer is still stuck on event 1.
  expect(m.activeCalls.has('1001')).toBe(false);
  expect(slow.seen).toEqual(['Newchannel']);

  // Once the write completes, the consumer catches up: every event, once, in order.
  slow.release();
  await flush();
  expect(slow.seen).toEqual(['Newchannel', 'Newstate', 'Hangup']);
});

test('an awaited consumer still holds the pipeline (what detached avoids)', async () => {
  const m = monitor();
  const slow = stalledConsumer();
  m.registerEventCallback(slow.cb);
  const first = m.dispatchAsync(callEvents[0]);
  let done = false;
  void first.then(() => {
    done = true;
  });
  await flush();
  expect(done).toBe(false);
  slow.release();
  await first;
});

test('an error in a detached consumer does not stop the events after it', async () => {
  const m = monitor();
  const seen: string[] = [];
  m.registerEventCallback(
    async (p) => {
      seen.push(String(p['Event']));
      if (p['Event'] === 'Newchannel') throw new Error('DB down');
    },
    { detached: true },
  );
  for (const ev of callEvents) await m.dispatchAsync(ev);
  await flush();
  expect(seen).toEqual(['Newchannel', 'Newstate', 'Hangup']);
});

test('a detached consumer can be unregistered with the function it was registered with', async () => {
  const m = monitor();
  const seen: string[] = [];
  const cb = (p: AmiMessage) => {
    seen.push(String(p['Event']));
  };
  m.registerEventCallback(cb, { detached: true });
  await m.dispatchAsync(callEvents[0]);
  m.unregisterEventCallback(cb);
  await m.dispatchAsync(callEvents[1]);
  await flush();
  expect(seen).toEqual(['Newchannel']);
  expect(m.eventCallbacks).toHaveLength(0);
});
