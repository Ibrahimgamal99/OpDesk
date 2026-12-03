/**
 * Call History's investigation filters (services/call-log): DID, queue, trunk, hangup
 * cause, who ended it, agent, number, recording and the duration / talk / wait ranges, and
 * the trunk and hangup cause each row carries.
 */
import { callWaitSecs, hangupCauseOf, hasCallLogFilters, matchesCallLogFilters, trunkOfChannel } from '../src/services/call-log';

const row = (over: Record<string, unknown> = {}) => ({
  call_type: 'IN', app: 'queue', dst: '800', did: '0225550100', trunk: 'vodafone', hangup_cause: '16', ended_by: 'customer',
  extension: '201', phone_number: '+20 100 123 4567', src: '01001234567', recording_file: 'q-800.wav',
  status: 'ANSWERED', duration: 400, talk: 380, ...over,
});

describe('investigation filters', () => {
  it('an empty filter set is no filter', () => {
    expect(hasCallLogFilters({})).toBe(false);
    expect(hasCallLogFilters({ duration: { min: null, max: null } })).toBe(false);
    expect(hasCallLogFilters({ hasRecording: false })).toBe(true);
    expect(hasCallLogFilters({ talk: { min: 300 } })).toBe(true);
  });

  it('combines DID, agent and a talk range', () => {
    const f = { did: new Set(['0225550100']), agent: new Set(['201']), talk: { min: 300 } };
    expect(matchesCallLogFilters(row(), f)).toBe(true);
    expect(matchesCallLogFilters(row({ talk: 120 }), f)).toBe(false);
    expect(matchesCallLogFilters(row({ did: '0225550199' }), f)).toBe(false);
    expect(matchesCallLogFilters(row({ extension: '202' }), f)).toBe(false);
  });

  it('queue, trunk, cause and ended-by', () => {
    expect(matchesCallLogFilters(row(), { queue: new Set(['800']) })).toBe(true);
    expect(matchesCallLogFilters(row({ app: 'direct' }), { queue: new Set(['800']) })).toBe(false);
    expect(matchesCallLogFilters(row({ trunk: 'Vodafone' }), { trunk: new Set(['vodafone']) })).toBe(true);
    expect(matchesCallLogFilters(row(), { hangupCause: new Set(['17']) })).toBe(false);
    expect(matchesCallLogFilters(row({ ended_by: null }), { endedBy: new Set(['unknown']) })).toBe(true);
  });

  it('number matches digits anywhere, whatever the formatting', () => {
    expect(matchesCallLogFilters(row(), { number: '100 123' })).toBe(true);
    expect(matchesCallLogFilters(row(), { number: '0111' })).toBe(false);
  });

  it('recording yes / no', () => {
    expect(matchesCallLogFilters(row(), { hasRecording: true })).toBe(true);
    expect(matchesCallLogFilters(row({ recording_file: null }), { hasRecording: true })).toBe(false);
    expect(matchesCallLogFilters(row({ recording_file: null }), { hasRecording: false })).toBe(true);
  });

  it('wait is the inbound wait: duration less talk, or the whole ring when unanswered', () => {
    expect(callWaitSecs(row())).toBe(20);
    expect(callWaitSecs(row({ status: 'ABANDONED', talk: 0, duration: 95 }))).toBe(95);
    expect(matchesCallLogFilters(row(), { wait: { max: 30 } })).toBe(true);
    expect(matchesCallLogFilters(row({ status: 'ABANDONED', talk: 0, duration: 95 }), { wait: { min: 60, max: 120 } })).toBe(true);
    expect(matchesCallLogFilters(row({ call_type: 'OUT' }), { wait: { max: 30 } })).toBe(false);
  });
});

describe('row facts', () => {
  it('names trunks, never extensions or Local channels', () => {
    expect(trunkOfChannel('PJSIP/vodafone-0000002a')).toBe('vodafone');
    expect(trunkOfChannel('SIP/we-trunk-00ab')).toBe('we-trunk');
    expect(trunkOfChannel('PJSIP/201-0000002a')).toBeNull();
    expect(trunkOfChannel('Local/201@from-queue-0001;1')).toBeNull();
    expect(trunkOfChannel(null)).toBeNull();
  });

  it('takes the callee channel cause first, and skips a 0', () => {
    const facts = { 'PJSIP/201-1': { cause: '0' }, 'PJSIP/we-2': { cause: '17' } };
    expect(hangupCauseOf(facts, 'PJSIP/201-1', 'PJSIP/we-2')).toBe('17');
    expect(hangupCauseOf({}, 'x')).toBeNull();
  });
});
