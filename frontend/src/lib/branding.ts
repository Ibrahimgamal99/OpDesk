/**
 * Branding: the name, tagline, colour and logo an admin sets in Settings -> Branding.
 *
 * GET /api/branding is public, so the sign-in page is branded too. Every field is null
 * until an admin sets it, and null means "the built-in default": an install that never
 * sets branding looks exactly as before.
 *
 * The colour is ONE hex value. Everything the themes need is derived from it here (hover,
 * pressed, tint, the rgb triple, the text colour that sits on it), separately for the dark
 * and the light theme, and nudged until it reads against that theme's surfaces. Only the
 * accent family is replaced: status, chart and "info" colours keep their meaning.
 *
 * The last branding seen is cached in localStorage as ready-to-apply CSS, title and icon,
 * and index.html applies that cache before first paint, so a reload never flashes the
 * default look.
 */

export interface Branding {
  name: string | null;
  tagline: string | null;
  color: string | null;
  logo_url: string | null;
}

export const EMPTY_BRANDING: Branding = { name: null, tagline: null, color: null, logo_url: null };

export const DEFAULT_NAME = 'NSS';
/** The default square mark (white circuit ring on an orange tile), used when no logo is set. */
export const DEFAULT_LOGO = '/brand/nss-mark.svg';
export const NAME_MAX = 40;
export const TAGLINE_MAX = 80;
/** Must match LOGO_MAX_BYTES in backend/src/services/branding.ts. */
export const LOGO_MAX_BYTES = 45 * 1024;
/** Raster logos are scaled to fit this square before upload. */
export const LOGO_SIZE = 256;

/** The swatches offered on the Branding page; each passes the contrast checks below untouched or nearly so. */
/* eslint-disable no-restricted-syntax -- brand colour values an admin picks and stores, not theme colours */
export const BRAND_PRESETS: { key: string; color: string }[] = [
  { key: 'blue', color: '#1669ea' },
  { key: 'teal', color: '#0d9488' },
  { key: 'green', color: '#16a34a' },
  { key: 'indigo', color: '#4f46e5' },
  { key: 'purple', color: '#9333ea' },
  { key: 'rose', color: '#e11d48' },
  { key: 'orange', color: '#ea580c' },
  { key: 'slate', color: '#475569' },
];
/* eslint-enable no-restricted-syntax */

const CACHE_KEY = 'opdesk:brand';
const STYLE_ID = 'brand-vars';
const DEFAULT_FAVICON = '/favicon.svg';

// ---------------------------------------------------------------------------
// Colour maths (sRGB, WCAG contrast, HSL lightness steps)
// ---------------------------------------------------------------------------

type RGB = [number, number, number];

export function hexToRgb(hex: string): RGB | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex([r, g, b]: RGB): string {
  return '#' + [r, g, b].map(c => Math.round(c).toString(16).padStart(2, '0')).join('');
}

function luminance([r, g, b]: RGB): number {
  const lin = (c: number) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export function contrast(a: RGB, b: RGB): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function rgbToHsl([r, g, b]: RGB): [number, number, number] {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
}

function hslToRgb([h, s, l]: [number, number, number]): RGB {
  if (s === 0) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t: number) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [f(h + 1 / 3) * 255, f(h) * 255, f(h - 1 / 3) * 255];
}

/** `rgb` with its HSL lightness moved by `dl` (-1..1), clamped. */
function shift(rgb: RGB, dl: number): RGB {
  const [h, s, l] = rgbToHsl(rgb);
  return hslToRgb([h, s, Math.min(0.97, Math.max(0.03, l + dl))]).map(Math.round) as RGB;
}

/** Step `rgb` lighter (dir 1) or darker (dir -1) until it reaches `min` contrast with `bg`. */
function untilReadable(rgb: RGB, bg: RGB, min: number, dir: 1 | -1): RGB {
  let out = rgb;
  for (let i = 0; i < 40 && contrast(out, bg) < min; i++) out = shift(out, dir * 0.02);
  return out;
}

// The surfaces the accent is read against (variables.css: --bg-card in each theme).
const DARK_CARD: RGB = [0x14, 0x18, 0x1e];
const LIGHT_CARD: RGB = [0xff, 0xff, 0xff];
const WHITE: RGB = [0xff, 0xff, 0xff];
const INK: RGB = [0x0d, 0x10, 0x14];

/** The text colour that reads on `hex` as a fill: white while it holds 3:1, otherwise near-black. */
export function onColor(hex: string): string {
  const rgb = hexToRgb(hex);
  return rgbToHex(rgb && contrast(WHITE, rgb) < 3 ? INK : WHITE);
}

/** The accent tokens one theme gets from one brand colour. */
export function accentTokens(hex: string, theme: 'dark' | 'light'): Record<string, string> | null {
  const base = hexToRgb(hex);
  if (!base) return null;
  const dark = theme === 'dark';
  // Accent text on cards needs 4.5:1 (links, the scope line, selected tabs); the
  // default blues meet it in both themes, so a brand colour is held to the same bar.
  const primary = untilReadable(base, dark ? DARK_CARD : LIGHT_CARD, 4.5, dark ? 1 : -1);
  const hover = shift(primary, dark ? 0.08 : -0.06);
  const deep = shift(primary, dark ? -0.1 : -0.06);
  // Button text: white as long as it holds 3:1 (bold UI text), otherwise near-black.
  const onAccent = onColor(rgbToHex(primary));
  const [r, g, b] = primary;
  return {
    '--accent': rgbToHex(primary),
    '--accent-primary': rgbToHex(primary),
    '--accent-primary-hover': rgbToHex(hover),
    '--accent-hover': rgbToHex(hover),
    '--accent-secondary': rgbToHex(deep),
    '--accent-light': `rgba(${r}, ${g}, ${b}, ${dark ? 0.14 : 0.1})`,
    '--accent-primary-rgb': `${r} ${g} ${b}`,
    '--text-on-accent': onAccent,
  };
}

/**
 * The stylesheet that puts a brand colour over both themes. `html:root[data-theme]` outranks
 * variables.css's `:root[data-theme]`, so the order of the two sheets never matters.
 */
export function brandCss(color: string | null): string {
  if (!color) return '';
  const block = (theme: 'dark' | 'light') => {
    const tokens = accentTokens(color, theme);
    if (!tokens) return '';
    const body = Object.entries(tokens).map(([k, val]) => `  ${k}: ${val};`).join('\n');
    return `html:root[data-theme="${theme}"] {\n${body}\n}`;
  };
  return [block('dark'), block('light')].filter(Boolean).join('\n');
}

// ---------------------------------------------------------------------------
// Applying to the document
// ---------------------------------------------------------------------------

/** What index.html's pre-paint script reads back: keep the field names in step with it. */
interface BrandCache {
  css: string;
  title: string;
  icon: string;
  branding: Branding;
}

export function displayName(b: Branding): string {
  return b.name || DEFAULT_NAME;
}

/** Puts the branding on the page: colour tokens, tab title, tab icon. Caches it for the next load. */
export function applyBranding(b: Branding): void {
  const css = brandCss(b.color);
  let style = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (css) {
    if (!style) {
      style = document.createElement('style');
      style.id = STYLE_ID;
      document.head.appendChild(style);
    }
    if (style.textContent !== css) style.textContent = css;
  } else {
    style?.remove();
  }

  const title = displayName(b);
  if (document.title !== title) document.title = title;

  const icon = b.logo_url || DEFAULT_FAVICON;
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) {
    link = document.createElement('link');
    link.rel = 'icon';
    document.head.appendChild(link);
  }
  if (link.getAttribute('href') !== icon) {
    link.removeAttribute('type');
    link.href = icon;
  }

  try {
    const cache: BrandCache = { css, title, icon, branding: b };
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch { /* private mode / quota: the page is still branded, just not before paint */ }
}

/** The branding the last visit saw, for the first render before /api/branding answers. */
export function cachedBranding(): Branding {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    const b = raw ? (JSON.parse(raw) as Partial<BrandCache>).branding : null;
    if (b && typeof b === 'object') return { ...EMPTY_BRANDING, ...b };
  } catch { /* unreadable cache: defaults */ }
  return EMPTY_BRANDING;
}

export async function fetchBranding(): Promise<Branding> {
  const res = await fetch('/api/branding', { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`GET /api/branding: ${res.status}`);
  const d = (await res.json()) as Partial<Branding> & { data?: Partial<Branding> };
  return { ...EMPTY_BRANDING, ...(d.data ?? d) };
}

// ---------------------------------------------------------------------------
// Logo preparation (Branding page)
// ---------------------------------------------------------------------------

function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

/** Approximate decoded size of a base64 data: URL. */
export function dataUrlBytes(dataUrl: string): number {
  const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  return Math.floor((b64.length * 3) / 4);
}

/**
 * A picked image file as the data: URL to upload. SVG is sent as it is (it scales and is
 * usually tiny); PNG/JPEG/WebP are drawn into a LOGO_SIZE square (aspect kept, centred,
 * transparent padding) and re-encoded as PNG, or WebP when PNG would not fit the limit.
 * Throws an Error whose message says what is wrong.
 */
export async function prepareLogo(file: File): Promise<string> {
  const type = file.type.toLowerCase();
  if (type === 'image/svg+xml') {
    const url = await readAsDataUrl(file);
    if (dataUrlBytes(url) > LOGO_MAX_BYTES) throw new Error('too-large');
    return url;
  }
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(type)) throw new Error('bad-type');

  const src = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('bad-image'));
      el.src = src;
    });
    const scale = Math.min(1, LOGO_SIZE / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const side = Math.max(w, h);
    const canvas = document.createElement('canvas');
    canvas.width = side;
    canvas.height = side;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('bad-image');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, (side - w) / 2, (side - h) / 2, w, h);

    const png = canvas.toDataURL('image/png');
    if (dataUrlBytes(png) <= LOGO_MAX_BYTES) return png;
    for (const q of [0.92, 0.8, 0.65]) {
      const webp = canvas.toDataURL('image/webp', q);
      if (webp.startsWith('data:image/webp') && dataUrlBytes(webp) <= LOGO_MAX_BYTES) return webp;
    }
    throw new Error('too-large');
  } finally {
    URL.revokeObjectURL(src);
  }
}
