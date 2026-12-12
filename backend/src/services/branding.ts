/**
 * Branding: the product name, tagline, brand colour and logo an admin sets in
 * Settings -> Branding. Display only: the client shows them in the header, on the sign-in
 * page and in the browser tab; nothing server-side is renamed.
 *
 * Four ordinary OpDesk_settings rows, each empty/unset = the built-in default (the client
 * keeps the defaults, so an install that never sets branding looks exactly as before):
 *   BRAND_NAME     plain text, at most NAME_MAX characters
 *   BRAND_TAGLINE  plain text, at most TAGLINE_MAX characters
 *   BRAND_COLOR    "#rrggbb"; the client derives the hover/tint/theme shades from it
 *   BRAND_LOGO     a data: URL (PNG, JPEG, WebP or SVG), at most LOGO_MAX_BYTES decoded.
 *                  The cap keeps the base64 inside setting_value's TEXT (64 KB); the
 *                  Branding page shrinks raster logos to 256 px before sending them.
 *
 * Every value is re-checked on read, so a row written some other way (the generic
 * /api/settings route, SQL) can never reach the public logo route unchecked.
 */

import { createHash } from 'crypto';
import * as dbm from '../db/db-manager';

export const BRAND_NAME = 'BRAND_NAME';
export const BRAND_TAGLINE = 'BRAND_TAGLINE';
export const BRAND_COLOR = 'BRAND_COLOR';
export const BRAND_LOGO = 'BRAND_LOGO';

/** The product name when no brand name is set. */
export const DEFAULT_NAME = 'OpDesk';
export const NAME_MAX = 40;
export const TAGLINE_MAX = 80;
export const LOGO_MAX_BYTES = 45 * 1024;

const COLOR_RE = /^#[0-9a-f]{6}$/i;
export const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'] as const;
export type LogoType = (typeof LOGO_TYPES)[number];

export interface Branding {
  name: string | null;
  tagline: string | null;
  color: string | null;
  /** Versioned by the logo's hash, so a new logo is a new URL (and each one caches for good). */
  logo_url: string | null;
}

export interface Logo {
  type: LogoType;
  bytes: Buffer;
  hash: string;
}

/** One line of display text: control characters out, whitespace runs collapsed, trimmed. */
export function cleanText(raw: string): string {
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** The colour as stored ("#rrggbb", lower case), "" to reset, or null when it is not a colour. */
export function normalizeColor(raw: string): string | null {
  const s = raw.trim();
  if (!s) return '';
  return COLOR_RE.test(s) ? s.toLowerCase() : null;
}

function sniffs(type: LogoType, b: Buffer): boolean {
  switch (type) {
    case 'image/png':
      return b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    case 'image/jpeg':
      return b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    case 'image/webp':
      return b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP';
    case 'image/svg+xml':
      return /<svg[\s>]/i.test(b.toString('utf8', 0, Math.min(b.length, 4096)));
  }
}

/**
 * A logo data: URL decoded and checked: an allowed type whose bytes really are that type,
 * within the size limit. Returns the problem as text when it is refused.
 */
export function parseLogo(dataUrl: string): Logo | string {
  const m = /^data:([a-z+/.-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl.trim());
  if (!m) return 'The logo must be an image file (PNG, JPEG, WebP or SVG).';
  const type = m[1].toLowerCase() as LogoType;
  if (!LOGO_TYPES.includes(type)) return 'The logo must be a PNG, JPEG, WebP or SVG image.';
  const bytes = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
  if (!bytes.length) return 'The logo file is empty.';
  if (bytes.length > LOGO_MAX_BYTES) return `The logo is too large: at most ${LOGO_MAX_BYTES / 1024} KB.`;
  if (!sniffs(type, bytes)) return 'The logo file is not a valid image of its type.';
  return { type, bytes, hash: createHash('sha256').update(bytes).digest('hex').slice(0, 16) };
}

/** The stored logo, or null when none is set (or what is stored does not pass the checks). */
export async function readLogo(): Promise<Logo | null> {
  const raw = await dbm.getSetting(BRAND_LOGO);
  if (!raw) return null;
  const logo = parseLogo(raw);
  return typeof logo === 'string' ? null : logo;
}

/** The branding as every client reads it; null fields mean "use the default". */
export async function readBranding(): Promise<Branding> {
  const [name, tagline, color, logo] = await Promise.all([
    dbm.getSetting(BRAND_NAME),
    dbm.getSetting(BRAND_TAGLINE),
    dbm.getSetting(BRAND_COLOR),
    readLogo(),
  ]);
  return {
    name: name ? cleanText(name).slice(0, NAME_MAX) || null : null,
    tagline: tagline ? cleanText(tagline).slice(0, TAGLINE_MAX) || null : null,
    color: (color && normalizeColor(color)) || null,
    logo_url: logo ? `/api/branding/logo?v=${logo.hash}` : null,
  };
}

/** The product name to put on what people see outside the app (exported files): the brand name, or OpDesk. */
export async function displayName(): Promise<string> {
  try {
    const raw = await dbm.getSetting(BRAND_NAME);
    return (raw && cleanText(raw).slice(0, NAME_MAX)) || DEFAULT_NAME;
  } catch {
    return DEFAULT_NAME; // a file's Author is never worth failing an export over
  }
}
