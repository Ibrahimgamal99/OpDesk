/**
 * /api/branding: the public read (defaults as null, every stored value re-checked), the
 * admin write (partial, "" resets, logo validated by content) and the logo route. The
 * controller is called directly; db-manager is mocked with an in-memory settings map.
 */

const store: Record<string, string> = {};
jest.mock('../src/db/db-manager', () => ({
  getSetting: jest.fn(async (k: string) => store[k] || null),
  setSettings: jest.fn(async (values: Record<string, string>) => {
    Object.assign(store, values);
    return true;
  }),
}));
jest.mock('../src/core/audit', () => ({ setRedactedAuditDetail: jest.fn() }));

import { setRedactedAuditDetail } from '../src/core/audit';
import { RawResponse } from '../src/api/respond';
import { AUTH_POLICY } from '../src/api/routing';
import { BrandingController } from '../src/api/routes/branding.controller';
import * as dbm from '../src/db/db-manager';
import { displayName, LOGO_MAX_BYTES, parseLogo } from '../src/services/branding';

const ctl = new BrandingController();
const req = (over: Record<string, unknown> = {}) => ({ params: {}, query: {}, body: {}, ...over }) as never;

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
const pngUrl = (b: Buffer = PNG) => `data:image/png;base64,${b.toString('base64')}`;
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>';
const svgUrl = `data:image/svg+xml;base64,${Buffer.from(SVG).toString('base64')}`;

beforeEach(() => {
  for (const k of Object.keys(store)) delete store[k];
  jest.clearAllMocks();
});

describe('policies', () => {
  test('reads are public, the write is admin-only', () => {
    const policy = (name: keyof BrandingController) => Reflect.getMetadata(AUTH_POLICY, BrandingController.prototype[name]);
    expect(policy('getBranding')).toBe('public');
    expect(policy('getLogo')).toBe('public');
    expect(policy('setBranding')).toBe('admin');
  });
});

describe('GET /api/branding', () => {
  test('nothing set: every field null (the client keeps its defaults)', async () => {
    expect(await ctl.getBranding()).toEqual({ data: { name: null, tagline: null, color: null, logo_url: null } });
  });

  test('a row written some other way is re-checked on read', async () => {
    Object.assign(store, { BRAND_NAME: '  Acme\n Desk ', BRAND_COLOR: 'red', BRAND_LOGO: 'data:text/html;base64,PGgxPg==' });
    expect((await ctl.getBranding()).data).toEqual({ name: 'Acme Desk', tagline: null, color: null, logo_url: null });
  });
});

describe('PUT /api/branding', () => {
  test('stores the fields sent, cleaned, and answers with the new branding', async () => {
    const out = await ctl.setBranding(req({ body: { name: ' Acme ', tagline: 'Call centre', color: '#1669EA', logo: pngUrl() } }));
    expect(store).toMatchObject({ BRAND_NAME: 'Acme', BRAND_TAGLINE: 'Call centre', BRAND_COLOR: '#1669ea' });
    expect(out.data).toMatchObject({ name: 'Acme', tagline: 'Call centre', color: '#1669ea' });
    expect(out.data.logo_url).toMatch(/^\/api\/branding\/logo\?v=[0-9a-f]{16}$/);
    // The audit row says the logo changed, never its bytes.
    expect(setRedactedAuditDetail).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ BRAND_LOGO: 'set' }));
  });

  test('a field left out is kept; "" resets it', async () => {
    Object.assign(store, { BRAND_NAME: 'Acme', BRAND_COLOR: '#0d9488' });
    await ctl.setBranding(req({ body: { color: '' } }));
    expect(store).toEqual({ BRAND_NAME: 'Acme', BRAND_COLOR: '' });
  });

  test.each([
    ['a 41-character name', { name: 'x'.repeat(41) }, /name is too long/],
    ['an 81-character tagline', { tagline: 'x'.repeat(81) }, /tagline is too long/],
    ['a colour name', { color: 'blue' }, /hex color/],
    ['an HTML data: URL', { logo: 'data:text/html;base64,PGgxPg==' }, /PNG, JPEG, WebP or SVG/],
    ['text labelled as PNG', { logo: `data:image/png;base64,${Buffer.from('not a png at all').toString('base64')}` }, /not a valid image/],
    ['a logo over the size limit', { logo: pngUrl(Buffer.concat([PNG, Buffer.alloc(LOGO_MAX_BYTES)])) }, /too large/],
  ])('refuses %s', async (_label, body, message) => {
    await expect(ctl.setBranding(req({ body }))).rejects.toMatchObject({ status: 400, message: expect.stringMatching(message) });
    expect(store).toEqual({});
  });
});

describe('GET /api/branding/logo', () => {
  test('404 when no logo is set', async () => {
    await expect(ctl.getLogo(req())).rejects.toMatchObject({ status: 404 });
  });

  test('serves the bytes with their type; the versioned URL caches for good', async () => {
    store.BRAND_LOGO = svgUrl;
    const hash = (parseLogo(svgUrl) as { hash: string }).hash;
    const res = (await ctl.getLogo(req({ query: { v: hash } }))) as RawResponse;
    expect(res.body.toString()).toBe(SVG);
    expect(res.init.contentType).toBe('image/svg+xml');
    expect(res.init.headers).toMatchObject({
      'Cache-Control': 'public, max-age=31536000, immutable',
      'Content-Security-Policy': expect.stringContaining('sandbox'),
      'X-Content-Type-Options': 'nosniff',
    });
    const stale = (await ctl.getLogo(req({ query: { v: 'old' } }))) as RawResponse;
    expect(stale.init.headers).toMatchObject({ 'Cache-Control': 'no-cache' });
  });
});

describe('displayName (exported files)', () => {
  test('the brand name, cleaned; OpDesk when none is set', async () => {
    expect(await displayName()).toBe('OpDesk');
    store.BRAND_NAME = '  Acme\tSupport ';
    expect(await displayName()).toBe('Acme Support');
  });

  test('a failing read never fails the export', async () => {
    (dbm.getSetting as jest.Mock).mockRejectedValueOnce(new Error('db down'));
    expect(await displayName()).toBe('OpDesk');
  });
});
