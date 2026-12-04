/**
 * A queue that rings several agents (ring-all) writes a leg for each one it rang. The agent
 * who let it ring keeps the call in their history, as a ring they missed, but the recording,
 * voice analysis and call quality belong to the agent who answered.
 */

jest.mock('../src/db/db-manager', () => ({ linkedidsWithExtensions: jest.fn(async () => new Set()) }));

import * as dbm from '../src/db/db-manager';
import { callVisible, historyExtensions, historyQueues, recordingVisible, type ScopeLike } from '../src/core/scope';
import { hideOthersRecordings } from '../src/services/call-log';

const T = '2026-12-04 10:00:00';
const leg = (over: Record<string, unknown>) => ({ linkedid: 'L1', calldate: T, src: '01001234567', cnum: '01001234567', dst: '800', lastapp: 'Queue', dcontext: 'ext-queues', ...over });

/** Queue 800 rang 201 and 202 (FreePBX member Local channels); 202 answered. */
const ringAll = [
  leg({ channel: 'PJSIP/carrier-00000001', dstchannel: 'Local/201@from-queue-00000002;1', disposition: 'NO ANSWER' }),
  leg({ channel: 'PJSIP/carrier-00000001', dstchannel: 'Local/202@from-queue-00000003;1', disposition: 'ANSWERED' }),
  leg({ channel: 'Local/201@from-queue-00000002;2', dstchannel: 'PJSIP/201-00000004', dst: '201', lastapp: 'Dial', dcontext: 'from-queue', disposition: 'NO ANSWER' }),
  leg({ channel: 'Local/202@from-queue-00000003;2', dstchannel: 'PJSIP/202-00000005', dst: '202', lastapp: 'Dial', dcontext: 'from-queue', disposition: 'ANSWERED' }),
];

const agent = (ext: string): ScopeLike => ({ role: 'agent', extension: ext });

describe('single call (recording, VAD, stream link)', () => {
  it('the agent who only rang cannot open a call a colleague answered (journey, recording)', () => {
    expect(callVisible(agent('201'), ringAll as never)).toBe(false);
    expect(recordingVisible(agent('201'), ringAll as never)).toBe(false);
  });

  it('the agent who answered opens it', () => {
    expect(callVisible(agent('202'), ringAll as never)).toBe(true);
  });

  it('an agent opens a call that rang them and nobody answered (missed, abandoned)', () => {
    const missed = ringAll.map((l) => ({ ...l, disposition: 'NO ANSWER' }));
    expect(callVisible(agent('201'), missed as never)).toBe(true);
  });

  it('a queue that answered the caller itself (MOH, no member) is not "someone answered"', () => {
    const abandoned = [
      leg({ channel: 'PJSIP/carrier-00000001', dstchannel: '', disposition: 'ANSWERED' }),
      ...ringAll.filter((l) => String((l as Record<string, unknown>).dstchannel).includes('201')),
    ];
    expect(callVisible(agent('201'), abandoned as never)).toBe(true);
  });

  it('an agent opens a call they placed, answered or not', () => {
    const out = [{ linkedid: 'O1', calldate: T, src: '201', dst: '01001234567', channel: 'PJSIP/201-00000010', dstchannel: 'PJSIP/carrier-00000011', disposition: 'ANSWERED' }];
    expect(callVisible(agent('201'), out as never)).toBe(true);
    expect(callVisible(agent('201'), [{ ...out[0], disposition: 'NO ANSWER' }] as never)).toBe(true);
  });

  it('the agent who answered hears it', () => {
    expect(recordingVisible(agent('202'), ringAll as never)).toBe(true);
  });

  it('an agent who answered and then transferred keeps the whole call', () => {
    const transferred = [
      ...ringAll.slice(0, 1).map((l) => ({ ...l, disposition: 'ANSWERED' })),
      ...ringAll.slice(2, 3).map((l) => ({ ...l, disposition: 'ANSWERED' })),
      leg({ channel: 'PJSIP/201-00000004', dstchannel: 'PJSIP/203-00000009', dst: '203', lastapp: 'Dial', dcontext: 'from-internal-xfer', disposition: 'ANSWERED' }),
    ];
    expect(recordingVisible(agent('201'), transferred as never)).toBe(true);
  });

  it('a call nobody answered stays theirs whole (nothing of anyone else to hear)', () => {
    const missed = ringAll.map((l) => ({ ...l, disposition: 'NO ANSWER' }));
    expect(recordingVisible(agent('201'), missed as never)).toBe(true);
  });

  it('a supervisor of the agent who only rang does not hear another team\'s answer', () => {
    const sup: ScopeLike = { role: 'supervisor', extension: '300', allowed_agent_extensions: ['201', '300'], allowed_queue_names: [] };
    expect(callVisible(sup, ringAll as never)).toBe(true);
    expect(recordingVisible(sup, ringAll as never)).toBe(false);
  });

  it('a queue granted directly covers the whole queue, recordings included', () => {
    const sup: ScopeLike = {
      role: 'supervisor',
      extension: '300',
      allowed_agent_extensions: ['201', '300'],
      allowed_queue_names: ['800'],
      history_windows: { ext: { '201': [[null, null]], '300': [[null, null]] }, queue: { '800': [[null, null]] }, queue_full: ['800'] },
    };
    expect(recordingVisible(sup, ringAll as never)).toBe(true);
  });

  it('admins hear everything', () => {
    expect(recordingVisible({ role: 'admin' }, ringAll as never)).toBe(true);
  });
});

describe('Call History rows', () => {
  const rows = () => [
    { linkedid: 'L1', calldate: T, dst: '800', status: 'ANSWERED', extension: '202', src: '0100', phone_number: '0100', recording_file: 'q-800.wav', recording_path: null, QoS: 'ssrc=1' },
    { linkedid: 'L2', calldate: T, dst: '800', status: 'ANSWERED', extension: '201', src: '0101', phone_number: '0101', recording_file: 'mine.wav', QoS: 'ssrc=2' },
    { linkedid: 'L3', calldate: T, dst: '800', status: 'MISSED', extension: '202', src: '0102', phone_number: '0102', recording_file: null },
    { linkedid: 'L4', calldate: T, dst: '800', status: 'ANSWERED', extension: '203', src: '0103', phone_number: '0103', recording_file: 'xfer.wav' },
  ];

  beforeEach(() => (dbm.linkedidsWithExtensions as jest.Mock).mockReset());

  it('keeps the row and its caller, drops the other agent\'s recording and QoS', async () => {
    // L4: 201 answered first, then transferred to 203.
    (dbm.linkedidsWithExtensions as jest.Mock).mockResolvedValue(new Set(['L4']));
    const r = rows();
    const p = agent('201');
    await hideOthersRecordings(r, historyExtensions(p), historyQueues(p));
    expect(r[0]).toMatchObject({ recording_hidden: true, recording_file: null, recording_path: null, QoS: null, src: '0100', extension: '202', status: 'ANSWERED' });
    expect(r[1]).not.toHaveProperty('recording_hidden');
    expect(r[1].recording_file).toBe('mine.wav');
    expect(r[2]).not.toHaveProperty('recording_hidden');
    expect(r[3]).not.toHaveProperty('recording_hidden');
    expect(r[3].recording_file).toBe('xfer.wav');
    expect(dbm.linkedidsWithExtensions).toHaveBeenCalledWith(['L1', 'L4'], ['201'], { answered: true });
  });

  it('hides when the lookup fails (never shows by accident)', async () => {
    (dbm.linkedidsWithExtensions as jest.Mock).mockRejectedValue(new Error('db down'));
    const r = rows();
    await hideOthersRecordings(r, ['201'], []);
    expect(r[0].recording_file).toBeNull();
    expect(r[3].recording_file).toBeNull();
  });

  it('does nothing for an unrestricted viewer', async () => {
    const r = rows();
    await hideOthersRecordings(r, null, null);
    expect(r[0].recording_file).toBe('q-800.wav');
    expect(dbm.linkedidsWithExtensions).not.toHaveBeenCalled();
  });
});
