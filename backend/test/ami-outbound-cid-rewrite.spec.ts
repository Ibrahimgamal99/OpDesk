/**
 * An outbound route rewrites the calling extension's caller id to the trunk number
 * (NewCallerid on the extension's own leg). That number is not an incoming caller: the
 * tracker must not keep it, or the hangup push reports the call as inbound "<cid> -> <ext>".
 * No AMI connection: events are fed to the handlers by hand.
 */

import { AMIExtensionsMonitor } from '../src/services/ami';

function monitor(): AMIExtensionsMonitor {
  const m = new AMIExtensionsMonitor({ host: '127.0.0.1', port: 9, username: 't', secret: 't' });
  m.activeCalls.set('1059', { channel: 'PJSIP/1059-000009f8', callerid: '1059', linkedid: 'L1' });
  m.ch2ext.set('PJSIP/1059-000009f8', '1059');
  return m;
}

test("the trunk caller id written on the extension's own leg is not kept as its caller", () => {
  const m = monitor();
  m.evNewCallerid({ Channel: 'PJSIP/1059-000009f8', CallerIDNum: '4550', CallerIDName: '<unknown>' }, '');
  const info = m.activeCalls.get('1059')!;
  expect(info['callerid']).toBe('1059');
  expect(info['caller']).toBeUndefined();
});

test('a caller id on a leg that is not the extension\'s own endpoint is still recorded', () => {
  const m = monitor();
  m.ch2ext.set('Local/1059@from-queue-00000001;1', '1059');
  m.evNewCallerid({ Channel: 'Local/1059@from-queue-00000001;1', CallerIDNum: '01012345678' }, '');
  expect(m.activeCalls.get('1059')!['callerid']).toBe('01012345678');
});
