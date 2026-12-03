/** A supervisor may open a call that entered one of their queues, answered or not. */
import { assertCallVisible } from '../src/core/scope';

const sup = { role: 'supervisor', allowed_agent_extensions: ['201'], allowed_queue_names: ['800'] };
const abandoned = [{ linkedid: 'L', dst: '800', lastapp: 'Queue', dcontext: 'ext-queues', channel: 'PJSIP/carrier-0001', dstchannel: '' }];

test('an abandoned call in their queue is visible to the supervisor', () => {
  expect(() => assertCallVisible(sup as never, abandoned as never)).not.toThrow();
});
test('another queue, or a direct dial to a number that happens to match, is not', () => {
  expect(() => assertCallVisible(sup as never, [{ ...abandoned[0], dst: '801' }] as never)).toThrow();
  expect(() => assertCallVisible(sup as never, [{ ...abandoned[0], lastapp: 'Dial', dcontext: 'from-did-direct' }] as never)).toThrow();
});
test('an agent never gets queue calls this way', () => {
  expect(() => assertCallVisible({ role: 'agent', extension: '202' } as never, abandoned as never)).toThrow();
});
