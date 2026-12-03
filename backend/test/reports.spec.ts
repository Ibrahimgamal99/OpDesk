/**
 * services/reports and services/report-schedules: the counting rules of the People table,
 * distribution, service level, callers, trunks, transfers, call quality, ring fails and
 * queue intervals (pure builders over call-history rows), and the schedule's period,
 * next-run and recipient rules. The database is mocked; no builder reads it.
 */

jest.mock('../src/db/pool', () => ({
  query: jest.fn(async () => []),
  queryOne: jest.fn(async () => null),
  execute: jest.fn(async () => ({ affectedRows: 1, insertId: 1 })),
  withTransaction: jest.fn(async (fn: (c: unknown) => unknown) => fn('conn')),
  placeholders: (n: number) => new Array(n).fill('?').join(', '),
}));
jest.mock('../src/db/db-manager', () => ({
  getSetting: jest.fn(async (_k: string, d: unknown) => d),
  getExtensionsFromDb: jest.fn(async () => ['201', '202', '203']),
  getExtensionNamesFromDb: jest.fn(async () => ({})),
  getDidNames: jest.fn(async () => ({})),
  getQueueNamesFromDb: jest.fn(async () => ({})),
}));
jest.mock('../src/services/call-log', () => ({
  callLog: jest.fn(async () => []),
  classifyCdrDirection: jest.fn(() => 'IN'),
  mapCallOutcome: jest.fn(() => 'ANSWERED'),
}));

import * as R from '../src/services/reports';
import * as S from '../src/services/report-schedules';

const at = (s: string) => new Date(s);
const call = (over: Record<string, unknown>) => ({
  calldate: at('2026-12-01T10:00:00'), call_type: 'IN', app: 'queue', status: 'ANSWERED', duration: 100, talk: 80,
  extension: '201', src: '01001234567', dst: '800', phone_number: '01001234567', did: '0225550100', linkedid: 'L1',
  ended_by: 'customer', ...over,
});

describe('reports: People', () => {
  const base = {
    trendRows: [], dateTo: '2026-12-01', pbxExtensions: ['201', '202', '203'],
    names: { '201': 'Mona', '202': '202' }, scope: null, shortRingSecs: 5, slaSecsFor: () => 20,
  };

  it('marks queue workers as agents, lists quiet extensions and ranks by answered calls', () => {
    const rows = [
      call({ linkedid: 'a' }),
      call({ linkedid: 'b', calldate: at('2026-12-01T11:00:00') }),
      call({ linkedid: 'c', extension: '202', call_type: 'OUT', app: 'direct', calldate: at('2026-12-01T12:00:00') }),
    ];
    const people = R.buildPeople({ ...base, rows, membership: new Map([['201', new Set(['800'])]]) });
    expect(people.map((p) => [p.extension, p.kind, p.rank])).toEqual([['201', 'agent', 1], ['202', 'extension', 2], ['203', 'extension', 3]]);
    expect(people[0].queues).toEqual(['800']);
    expect(people[0].name).toBe('Mona');
    // A name that is only the number is no name.
    expect(people[1].name).toBe('');
    expect(people[2].total_calls).toBe(0);
  });

  it('keeps short rings and rings while busy out of the answer rate, but counts them as missed', () => {
    const rows = [
      // Talking 10:00:20 .. 10:01:40.
      call({ linkedid: 'talk' }),
      // Rang while talking.
      call({ linkedid: 'busy', status: 'MISSED', calldate: at('2026-12-01T10:00:30'), duration: 15, talk: 0 }),
      // Rang 3 s.
      call({ linkedid: 'short', status: 'MISSED', calldate: at('2026-12-01T11:00:00'), duration: 3, talk: 0 }),
      // A real miss.
      call({ linkedid: 'miss', status: 'MISSED', calldate: at('2026-12-01T12:00:00'), duration: 30, talk: 0 }),
    ];
    const [p] = R.buildPeople({ ...base, rows, membership: new Map() });
    expect(p.missed_calls).toBe(3);
    expect(p.missed_while_busy).toBe(1);
    expect(p.missed_short).toBe(1);
    expect(p.answer_rate).toBe(50);
    expect(p.sla_pct).toBeNull(); // an extension, not an agent
  });

  it('counts an internal call for both extensions and AHT over customer calls only', () => {
    const rows = [
      call({ linkedid: 'cust', talk: 60, duration: 70 }),
      call({ linkedid: 'int', call_type: 'INTERNAL', app: 'direct', src: '202', extension: '201', talk: 200, duration: 210 }),
    ];
    const people = R.buildPeople({ ...base, rows, membership: new Map() });
    const p201 = people.find((p) => p.extension === '201')!;
    const p202 = people.find((p) => p.extension === '202')!;
    expect(p201.internal_calls).toBe(1);
    expect(p202.internal_calls).toBe(1);
    expect(p201.talk_secs).toBe(260);
    expect(p201.aht_secs).toBe(60);
  });

  it('stays inside the scope', () => {
    const people = R.buildPeople({ ...base, rows: [call({}), call({ extension: '202', linkedid: 'x' })], membership: new Map(), scope: ['202'] });
    expect(people.map((p) => p.extension)).toEqual(['202']);
  });
});

describe('reports: distribution and service level', () => {
  it('buckets by hour, day of week, week and month', () => {
    const d = at('2026-12-03T09:45:00'); // a Thursday
    expect(R.bucketOf(d, 'hour')).toBe('09');
    expect(R.bucketOf(d, 'dow')).toBe('Thu');
    expect(R.bucketOf(d, 'week')).toBe('2026-11-30');
    expect(R.bucketOf(d, 'month')).toBe('2026-12');
    expect(R.bucketsFor('2026-11-29', '2026-12-02', 'week')).toEqual(['2026-11-23', '2026-11-30']);
    expect(R.bucketsFor('2026-12-01', '2026-12-01', 'hour')).toHaveLength(24);
  });

  it('keeps a time-of-day window, also across midnight', () => {
    const rows = ['08:59', '09:00', '16:59', '17:00', '23:30'].map((t) => call({ calldate: at(`2026-12-01T${t}:00`) }));
    expect(R.inTimeOfDay(rows, '09:00', '17:00')).toHaveLength(2);
    expect(R.inTimeOfDay(rows, '22:00', '09:00')).toHaveLength(2);
    expect(R.inTimeOfDay(rows, null, null)).toHaveLength(5);
  });

  it('counts a bucket, its SLA without short abandons, and the most callers waiting', () => {
    const rows = [
      call({ linkedid: 'a', duration: 100, talk: 90 }), // waited 10
      call({ linkedid: 'b', calldate: at('2026-12-01T10:00:05'), duration: 100, talk: 50 }), // waited 50
      call({ linkedid: 'c', calldate: at('2026-12-01T10:00:06'), status: 'ABANDONED', duration: 2, talk: 0 }), // short
      call({ linkedid: 'd', calldate: at('2026-12-01T10:30:00'), call_type: 'OUT', app: 'direct', duration: 40, talk: 30 }),
    ];
    const [h10] = R.buildDistribution(rows, 'hour', ['10'], () => 20, 5);
    expect(h10).toMatchObject({
      total_calls: 4, inbound_calls: 3, inbound_answered: 2, abandoned_calls: 1, missed_calls: 0,
      outbound_calls: 1, outbound_answered: 1, avg_wait_secs: 30, max_wait_secs: 50, sla_pct: 50, max_waiting: 3,
    });
  });

  it('groups inbound calls by DID, busiest line first, each with its own peak', () => {
    const rows = [
      call({ linkedid: 'a', did: '0225550100' }),
      call({ linkedid: 'b', did: '0225550100', calldate: at('2026-12-01T10:00:10'), status: 'ABANDONED', talk: 0, duration: 30 }),
      call({ linkedid: 'c', did: '0225550199', calldate: at('2026-12-01T11:00:00') }),
      call({ linkedid: 'd', did: null, call_type: 'OUT', app: 'direct' }),
    ];
    const out = R.buildDistribution(rows, 'did', R.bucketsFor('2026-12-01', '2026-12-01', 'did'), () => 20, 5);
    expect(out.map((r) => [r.bucket, r.total_calls, r.inbound_answered, r.abandoned_calls, r.max_waiting])).toEqual([
      ['0225550100', 2, 1, 1, 2], ['0225550199', 1, 1, 0, 1],
    ]);
    expect(R.didList(rows, { '0225550100': 'Sales line' })).toEqual([
      { did: '0225550100', name: 'Sales line', calls: 2 }, { did: '0225550199', name: null, calls: 1 },
    ]);
    expect(R.distributionBy('did')).toBe('did');
  });

  it('builds cumulative wait steps and call length bands', () => {
    const steps = R.waitSteps([5, 15, 400], [10, 20]);
    expect(steps).toEqual([
      { within_secs: 10, calls: 1, delta: 1, pct: 33.3 },
      { within_secs: 20, calls: 2, delta: 1, pct: 66.7 },
      { within_secs: null, calls: 3, delta: 1, pct: 100 },
    ]);
    const sl = R.buildServiceLevel([call({ talk: 45 }), call({ status: 'BUSY', linkedid: 'x', talk: 0 })], null);
    expect(sl.unanswered_causes).toEqual([{ status: 'BUSY', calls: 1, pct: 100 }]);
    expect((sl.call_length as Array<{ inbound: number }>)[1].inbound).toBe(1);
    expect(sl.ended_by.inbound).toEqual({ customer: 1 });
  });
});

describe('reports: callers, trunks, transfers', () => {
  it('finds repeat callers, top destinations and DID figures', () => {
    const rows = [
      call({ linkedid: '1' }), call({ linkedid: '2', status: 'ABANDONED', talk: 0 }),
      call({ linkedid: '3', phone_number: '0111', did: '0225550199' }),
      call({ linkedid: '4', call_type: 'OUT', phone_number: '0122', did: null }),
    ];
    const c = R.buildCallers(rows, { '0225550100': 'Sales line' });
    expect(c).toMatchObject({ unique_callers: 2, repeat_callers: 1, repeat_pct: 50, unique_destinations: 1 });
    expect(c.top_callers[0]).toMatchObject({ number: '01001234567', calls: 2, answered: 1, abandoned: 1 });
    expect(c.by_did[0]).toMatchObject({ did: '0225550100', name: 'Sales line', calls: 2, answer_pct: 50 });
  });

  it('names trunks, not extensions or Local channels, and finds the busiest moment', () => {
    expect(R.trunkOf('PJSIP/vodafone-0000002a')).toBe('vodafone');
    expect(R.trunkOf('PJSIP/201-0000002a')).toBeNull();
    expect(R.trunkOf('Local/201@from-queue-0001;1')).toBeNull();
    const legs = [
      { calldate: at('2026-12-01T10:00:00'), channel: 'PJSIP/we-01', dstchannel: 'PJSIP/201-02', disposition: 'ANSWERED', duration: 100, billsec: 90, linkedid: 'a' },
      { calldate: at('2026-12-01T10:00:30'), channel: 'PJSIP/202-03', dstchannel: 'PJSIP/we-04', disposition: 'ANSWERED', duration: 60, billsec: 50, linkedid: 'b' },
      { calldate: at('2026-12-01T11:00:00'), channel: 'PJSIP/203-05', dstchannel: 'PJSIP/we-06', disposition: 'NO ANSWER', duration: 20, billsec: 0, linkedid: 'c' },
    ];
    const [we] = R.buildTrunks(legs);
    expect(we).toMatchObject({ trunk: 'we', calls: 3, inbound: 1, outbound: 2, answered: 2, talk_secs: 140, peak_concurrent: 2 });
  });

  it('reads blind and attended transfers from CEL', () => {
    const t = R.buildTransfers([
      { eventtype: 'BLINDTRANSFER', channame: 'PJSIP/201-01', extra: '{"extension":"202"}', eventtime: at('2026-12-01T10:00:00') },
      { eventtype: 'ATTENDEDTRANSFER', channame: 'PJSIP/201-02', extra: '{"transfer_target_channel_name":"PJSIP/202-09"}', eventtime: at('2026-12-01T11:00:00') },
      { eventtype: 'BLINDTRANSFER', channame: 'PJSIP/203-03', extra: '{"extension":"800"}' },
    ], ['201']);
    expect(t).toEqual([{ from: '201', to: '202', blind: 1, attended: 1, transfers: 2, last_at: at('2026-12-01T11:00:00') }]);
  });
});

describe('reports: quality, ring fails, intervals', () => {
  it('parses QoS and grades by the worst figure', () => {
    const q = R.parseQos('QoS:ssrc=1;lp=2;rxjitter=0.004;rxcount=98;rtt=0.03;rxmes=88,Caller:1')!;
    expect(q).toEqual({ mes: 88, jitter_ms: 4, loss_pct: 2, rtt_ms: 30 });
    expect(R.qosGrade(q)).toBe('fair');
    expect(R.parseQos('nothing')).toBeNull();
  });

  it('shows a scoped reader the carrier legs of their own calls only', () => {
    const legs = [
      { leg: 'agent', extension: '201', linkedid: 'a', channel: 'PJSIP/201-1', qos: 'QoS:rxmes=90;rxjitter=0.001;rxcount=100;lp=0' },
      { leg: 'carrier', extension: null, linkedid: 'a', channel: 'PJSIP/we-2', qos: 'QoS:rxmes=50;rxjitter=0.001;rxcount=100;lp=0' },
      { leg: 'carrier', extension: null, linkedid: 'b', channel: 'PJSIP/we-3', qos: 'QoS:rxmes=90' },
    ];
    const out = R.buildQuality(legs, ['201'], {});
    expect(out.summary).toMatchObject({ legs: 2, good: 1, poor: 1 });
    expect(out.by_trunk[0]).toMatchObject({ trunk: 'we', legs: 1, poor: 1 });
    expect(out.worst).toHaveLength(1);
  });

  it('counts rings let go and declined per extension', () => {
    const f = R.buildRingFails([
      { dstchannel: 'PJSIP/201-1', disposition: 'NO ANSWER' }, { dstchannel: 'Local/201@from-queue-2;1', disposition: 'NO ANSWER' },
      { dstchannel: 'PJSIP/201-3', disposition: 'BUSY' }, { dstchannel: 'PJSIP/we-4', disposition: 'BUSY' },
    ]);
    expect(Object.fromEntries(f)).toEqual({ '201': { rona: 2, rejected: 1 } });
  });

  it('builds 48 half-hour intervals for queue calls only', () => {
    const rows = [call({ calldate: at('2026-12-01T09:40:00') }), call({ calldate: at('2026-12-01T09:50:00'), app: 'direct', linkedid: 'x' })];
    const iv = R.buildIntervals(rows, () => 20, null);
    expect(iv).toHaveLength(48);
    expect(iv.find((i) => i.interval === '09:30')).toMatchObject({ offered: 1, answered: 1, avg_wait_secs: 20, sla_pct: 100 });
  });

  it('reads a queue member extension from its interface', () => {
    expect(R.memberExtension('Local/201@from-queue/n')).toBe('201');
    expect(R.memberExtension('PJSIP/305')).toBe('305');
    expect(R.memberExtension('PJSIP/trunk-1')).toBeNull();
  });
});

describe('report schedules', () => {
  const thu = at('2026-12-03T08:00:00');

  it('covers the right period', () => {
    expect(S.periodRange('previous_day', thu)).toEqual(['2026-12-02', '2026-12-02']);
    expect(S.periodRange('previous_week', thu)).toEqual(['2026-11-23', '2026-11-29']);
    expect(S.periodRange('previous_month', thu)).toEqual(['2026-11-01', '2026-11-30']);
    expect(S.periodRange('month_to_date', thu)).toEqual(['2026-12-01', '2026-12-03']);
    expect(S.periodRange('last_7_days', thu)).toEqual(['2026-11-27', '2026-12-03']);
  });

  it('finds the next run', () => {
    const base = { weekday: null, monthday: null };
    expect(S.nextRunAfter({ ...base, frequency: 'daily', run_time: '07:00' }, thu)).toEqual(at('2026-12-04T07:00:00'));
    expect(S.nextRunAfter({ ...base, frequency: 'daily', run_time: '09:00' }, thu)).toEqual(at('2026-12-03T09:00:00'));
    // Sunday.
    expect(S.nextRunAfter({ ...base, frequency: 'weekly', run_time: '07:00', weekday: 0 }, thu)).toEqual(at('2026-12-06T07:00:00'));
    // The 31st in a 30-day month runs on its last day.
    expect(S.nextRunAfter({ ...base, frequency: 'monthly', run_time: '07:00', monthday: 31 }, at('2026-11-02T00:00:00'))).toEqual(at('2026-11-30T07:00:00'));
  });

  it('checks recipients', () => {
    expect(S.parseRecipients('a@x.com, B@x.com; a@x.com')).toEqual(['a@x.com', 'b@x.com']);
    expect(() => S.parseRecipients('nope')).toThrow('Not an email address');
    expect(() => S.parseRecipients('')).toThrow('at least one');
  });

  it('names sheets the way Excel accepts', () => {
    const taken = new Set<string>();
    expect(S.sheetName('People - People', taken)).toBe('People - People');
    expect(S.sheetName('People - People', taken)).toBe('People - People 2');
    expect(S.sheetName('A/B: very long name that goes past thirty-one', new Set()).length).toBeLessThanOrEqual(31);
  });

  it('builds a multipart message with the attachment', () => {
    const m = S.mimeMessage({ from: 'a@x', to: ['b@x'], subject: 'تقرير', text: 'hi', filename: 'r.xlsx', attachment: Buffer.from('xyz'), contentType: 'application/octet-stream' });
    expect(m).toContain('Subject: =?UTF-8?B?');
    expect(m).toContain('filename="r.xlsx"');
    expect(m).toContain(Buffer.from('xyz').toString('base64'));
  });
});
