/**
 * Dated scope (RBAC): who may see which call follows the dates of group membership and
 * assignments; view-only assignments never act; agents see colleagues as presence only;
 * a shared queue's call another team answered is counted, never opened.
 */

jest.mock('../src/db/db-manager', () => ({ linkedidsWithExtensions: jest.fn(async () => new Set()) }));

import * as dbm from '../src/db/db-manager';
import { datedTerms } from '../src/db/manager/call-log';
import {
  callVisible,
  canControlExtension,
  filterLiveState,
  historyExtensions,
  historyQueues,
  inScopeAt,
  periodsCover,
  type HistoryWindows,
  type ScopeLike,
} from '../src/core/scope';
import { maskOtherTeamsCalls } from '../src/services/call-log';

const MOVE = '2026-12-15 14:00:00';

/** Supervisor A: group A, whose agent 1001 moved to group B at 14:00 on Dec 15. Queue 600 is shared, through the group. */
const supA: ScopeLike = {
  role: 'supervisor',
  extension: '200',
  allowed_agent_extensions: ['1001', '1002', '200'],
  allowed_queue_names: ['600'],
  live_agent_extensions: ['1002', '200'],
  live_queue_names: ['600'],
  control_agent_extensions: ['1002', '200'],
  history_windows: {
    ext: { '1001': [[null, MOVE]], '1002': [[null, null]], '200': [[null, null]] },
    queue: { '600': [[null, null]] },
    queue_full: [],
  } as HistoryWindows,
};

/** Supervisor B: group B, which 1001 joined at 14:00. */
const supB: ScopeLike = {
  role: 'supervisor',
  extension: '300',
  allowed_agent_extensions: ['1001', '300'],
  allowed_queue_names: [],
  live_agent_extensions: ['1001', '300'],
  live_queue_names: [],
  control_agent_extensions: ['300'], // view only on group B
  history_windows: { ext: { '1001': [[MOVE, null]], '300': [[null, null]] }, queue: {}, queue_full: [] },
};

const leg = (calldate: string, over: Record<string, unknown> = {}) => ({
  calldate,
  src: '0123456789',
  dst: '1001',
  channel: 'PJSIP/trunk-0001',
  dstchannel: 'PJSIP/1001-0002',
  disposition: 'ANSWERED',
  lastapp: 'Dial',
  dcontext: 'from-internal',
  ...over,
});

describe('periods', () => {
  it('[from, to): the start belongs to the period, the end does not', () => {
    expect(periodsCover([[MOVE, null]], MOVE)).toBe(true);
    expect(periodsCover([[null, MOVE]], MOVE)).toBe(false);
    expect(periodsCover([[null, MOVE]], '2026-12-15 13:59:59')).toBe(true);
    expect(periodsCover(null, '2000-01-01')).toBe(true);
    expect(periodsCover([[null, null]], null)).toBe(true);
    expect(periodsCover([['2026-01-01 00:00:00', null]], null)).toBe(false);
  });

  it('history lists carry their periods', () => {
    const exts = historyExtensions(supA);
    expect(inScopeAt(exts, '1001', '2026-12-15 13:59:00')).toBe(true);
    expect(inScopeAt(exts, '1001', '2026-12-15 14:00:00')).toBe(false);
    expect(inScopeAt(exts, '9999', '2026-12-15 13:59:00')).toBe(false);
    expect(inScopeAt(historyQueues(supA), '600', '2020-01-01')).toBe(true);
  });
});

describe('a transfer between groups', () => {
  it('a call before the move is the old team\'s; a call from the move on is the new team\'s', () => {
    const before = [leg('2026-12-15 13:59:00')];
    const after = [leg('2026-12-15 14:00:00')];
    expect(callVisible(supA, before)).toBe(true);
    expect(callVisible(supB, before)).toBe(false);
    expect(callVisible(supA, after)).toBe(false);
    expect(callVisible(supB, after)).toBe(true);
  });

  it('a call across the move belongs to whoever owned the leg when it started', () => {
    // Started 13:55 in A, ended after the move: A's. A later transfer leg to 1001 at 14:05 is B's.
    expect(callVisible(supA, [leg('2026-12-15 13:55:00')])).toBe(true);
    expect(callVisible(supB, [leg('2026-12-15 13:55:00')])).toBe(false);
    const transferred = [leg('2026-12-15 13:58:00', { dstchannel: 'PJSIP/1002-0003' }), leg('2026-12-15 14:05:00')];
    expect(callVisible(supA, transferred)).toBe(true); // through 1002
    expect(callVisible(supB, transferred)).toBe(true); // through 1001's own leg
  });

  it('an admin sees all of it', () => {
    expect(callVisible({ role: 'admin' }, [leg('2026-12-15 14:00:00')])).toBe(true);
  });
});

describe('shared queue through a group', () => {
  const queued = (over: Record<string, unknown>) => [
    leg('2026-12-15 10:00:00', { dst: '600', lastapp: 'Queue', dcontext: 'ext-queues', dstchannel: '', disposition: 'NO ANSWER', ...over }),
  ];

  it('an abandoned call is the queue\'s: fully visible', () => {
    expect(callVisible(supA, queued({}))).toBe(true);
  });

  it('a call another team answered is not opened', () => {
    expect(callVisible(supA, queued({ dstchannel: 'Local/1500@from-queue-0001;1', disposition: 'ANSWERED' }))).toBe(false);
  });

  it('a directly granted queue shows the whole queue', () => {
    const direct: ScopeLike = { ...supA, history_windows: { ...(supA.history_windows as HistoryWindows), queue_full: ['600'] } };
    expect(callVisible(direct, queued({ dstchannel: 'Local/1500@from-queue-0001;1', disposition: 'ANSWERED' }))).toBe(true);
  });

  it('the Call History row stays (it counts) but without caller, agent or recording', async () => {
    const rows = [
      { linkedid: 'L1', calldate: '2026-12-15 10:00:00', dst: '600', status: 'ANSWERED', extension: '1500', src: '0123', phone_number: '0123', recording_file: 'x.wav' },
      { linkedid: 'L2', calldate: '2026-12-15 10:00:00', dst: '600', status: 'ANSWERED', extension: '1002', src: '0456', phone_number: '0456' },
      { linkedid: 'L3', calldate: '2026-12-15 10:00:00', dst: '600', status: 'ABANDONED', extension: null, src: '0789', phone_number: '0789' },
    ];
    await maskOtherTeamsCalls(rows, historyExtensions(supA), historyQueues(supA));
    expect(rows[0]).toMatchObject({ masked: true, src: null, phone_number: null, extension: null, recording_file: null, status: 'ANSWERED' });
    expect(rows[1]).not.toHaveProperty('masked');
    expect(rows[2]).not.toHaveProperty('masked');
    expect(dbm.linkedidsWithExtensions).toHaveBeenCalledWith(['L1'], expect.anything());
  });
});

describe('control', () => {
  it('a view-only assignment shows but never acts; own extension always', () => {
    expect(canControlExtension(supB, '1001')).toBe(false);
    expect(canControlExtension(supB, '300')).toBe(true);
    expect(canControlExtension(supA, '1002')).toBe(true);
    expect(canControlExtension(supA, '1001')).toBe(false); // moved away
  });

  it('an agent controls only their own extension; an admin any', () => {
    const agent: ScopeLike = { role: 'agent', extension: '1001', live_agent_extensions: ['1001', '1002'] };
    expect(canControlExtension(agent, '1001')).toBe(true);
    expect(canControlExtension(agent, '1002')).toBe(false);
    expect(canControlExtension({ role: 'admin' }, '9')).toBe(true);
  });

  it('a limited API key acts only within its grants; an unlimited one anywhere', () => {
    const limited: ScopeLike = { role: 'admin', api_key: true, allowed_agent_extensions: ['1001'], live_agent_extensions: ['1001'], control_agent_extensions: ['1001'] };
    expect(canControlExtension(limited, '1001')).toBe(true);
    expect(canControlExtension(limited, '1002')).toBe(false);
    expect(canControlExtension({ role: 'admin', api_key: true, allowed_agent_extensions: null }, '1002')).toBe(true);
  });
});

describe('agents see colleagues as presence only', () => {
  const agent: ScopeLike = { role: 'agent', extension: '1001', presence_only: true, live_agent_extensions: ['1001', '1002'], live_queue_names: ['600'] };
  const state = {
    extensions: {
      '1001': { extension: '1001', name: 'Me', status: 'in_call', dnd: false, status_since: 't', call_info: { callerid: '0123' } },
      '1002': { extension: '1002', name: 'Bo', status: 'in_call', dnd: false, status_since: 't', call_info: { callerid: '0456', contact_name: 'Acme' } },
    },
    active_calls: { '1001': { callerid: '0123' }, '1002': { callerid: '0456' } },
    agent_states: {
      '1001': { extension: '1001', state: 'on_call', reason_code: null, since: 't', duration_secs: 30, linkedid: 'L1' },
      '1002': { extension: '1002', state: 'not_ready', reason_code: 'LUNCH', since: 't', duration_secs: 900, held_break: null, queues: ['600'] },
    },
    queues: {
      '600': { extension: '600', name: 'Sales', calls_waiting: 2, longest_wait_secs: 40, sla_secs: 20,
        members: { 'PJSIP/1001': { status: 'busy' }, 'PJSIP/1002': { status: 'busy' } } },
    },
    queue_members: { a: { queue: '600', interface: 'PJSIP/1001' }, b: { queue: '600', interface: 'PJSIP/1002' } },
    queue_entries: { u1: { queue: '600', callerid: '0999', position: 1 } },
    stats: {},
  };

  it('keeps their own extension whole and strips everything else down to presence', () => {
    const out = filterLiveState(agent, JSON.parse(JSON.stringify(state))) as typeof state;
    expect(out.extensions['1001'].call_info).toEqual({ callerid: '0123' });
    expect(out.extensions['1002']).toEqual({ extension: '1002', name: 'Bo', status: 'in_call', dnd: false });
    expect(Object.keys(out.active_calls)).toEqual(['1001']);
    expect(out.agent_states['1002']).toEqual({ extension: '1002', state: 'not_ready', reason_code: 'LUNCH' });
    expect(out.queue_entries).toEqual({});
    expect(Object.keys(out.queue_members)).toEqual(['a']);
    expect(out.queues['600']).toEqual({ extension: '600', name: 'Sales', calls_waiting: 2, longest_wait_secs: 40, sla_secs: 20, members: { 'PJSIP/1001': { status: 'busy' } } });
    expect(JSON.stringify(out)).not.toContain('0456');
    expect(JSON.stringify(out)).not.toContain('Acme');
    expect(JSON.stringify(out)).not.toContain('0999');
  });

  it('a supervisor keeps the details', () => {
    const out = filterLiveState(supA, JSON.parse(JSON.stringify(state))) as typeof state;
    expect(out.extensions['1002'].call_info).toEqual({ callerid: '0456', contact_name: 'Acme' });
  });
});

describe('dated SQL', () => {
  const match = (keys: unknown[]): [string, unknown[]] => [`ext IN (${keys.map(() => '?').join(',')})`, [...keys]];

  it('no limit at all: one term, exactly the old SQL', () => {
    expect(datedTerms(['1001', '1002'], { '1001': [[null, null]] }, match as never)).toEqual([['ext IN (?,?)', ['1001', '1002']]]);
  });

  it('keys sharing a period share a term bounded by the leg start', () => {
    const terms = datedTerms(['1001', '1002', '1003'], { '1001': [[null, MOVE]], '1002': [[null, MOVE]], '1003': [[null, null]] }, match as never);
    expect(terms).toEqual([
      ['ext IN (?)', ['1003']],
      ['(calldate < ? AND ext IN (?,?))', [MOVE, '1001', '1002']],
    ]);
  });

  it('a key with no period left matches nothing', () => {
    expect(datedTerms(['1001'], { '1001': [] }, match as never)).toEqual([['1=0', []]]);
  });
});
