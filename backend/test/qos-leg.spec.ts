/** Which side of a call a PJSIP channel's RTP quality belongs to. */
import { pjsipEndpointOf, qosLegOfChannel } from '../src/services/ami';

describe('qosLegOfChannel', () => {
  it('an endpoint named by digits is the agent leg; any other endpoint the carrier leg', () => {
    expect(qosLegOfChannel('PJSIP/1014-00000c76')).toEqual({ leg: 'agent', extension: '1014' });
    expect(qosLegOfChannel('PJSIP/carrier-out-00000c77')).toEqual({ leg: 'carrier', extension: null });
  });
  it('non-PJSIP channels carry no RTP of their own', () => {
    expect(qosLegOfChannel('Local/1014@from-queue-00000001;1')).toBeNull();
    expect(pjsipEndpointOf('SIP/1014-00000001')).toBeNull();
  });
});
