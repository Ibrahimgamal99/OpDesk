/** Recording stream links: signed for one file, expiring, and not forgeable. */
jest.mock('../src/db/db-manager', () => ({}));
import { signStreamToken, STREAM_LINK_TTL_SECS, verifyStreamToken } from '../src/api/routes/call-history.controller';

describe('stream link tokens', () => {
  const file = '/var/spool/asterisk/monitor/2026/12/03/in-100-200-1795000000.1.wav';
  const now = Date.now();
  const exp = Math.floor(now / 1000) + STREAM_LINK_TTL_SECS;

  it('verifies to the file it was signed for', () => {
    expect(verifyStreamToken(signStreamToken(file, exp), now)).toBe(file);
  });

  it('refuses an expired link', () => {
    expect(verifyStreamToken(signStreamToken(file, Math.floor(now / 1000) - 1), now)).toBeNull();
  });

  it('refuses a payload swapped for another file, and junk', () => {
    const [, sig] = signStreamToken(file, exp).split('.');
    const other = Buffer.from(JSON.stringify({ f: '/etc/passwd', e: exp })).toString('base64url');
    expect(verifyStreamToken(`${other}.${sig}`, now)).toBeNull();
    expect(verifyStreamToken('nope', now)).toBeNull();
    expect(verifyStreamToken('.abc', now)).toBeNull();
  });
});
