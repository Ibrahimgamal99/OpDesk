/**
 * Branding (Settings -> Branding): the name, tagline, colour and logo the UI shows.
 *
 *   GET /api/branding        public: the sign-in page shows the brand before anyone signs in
 *   GET /api/branding/logo   public: the logo bytes (the URL carries ?v=<hash>, so it caches)
 *   PUT /api/branding        admin: a field left out is kept; "" or null resets it
 *
 * See services/branding for the stored keys and the checks.
 */

import { Controller, Req } from '@nestjs/common';
import type { Request } from 'express';
import { setRedactedAuditDetail } from '../../core/audit';
import * as dbm from '../../db/db-manager';
import {
  BRAND_COLOR,
  BRAND_LOGO,
  BRAND_NAME,
  BRAND_TAGLINE,
  cleanText,
  NAME_MAX,
  normalizeColor,
  parseLogo,
  readBranding,
  readLogo,
  TAGLINE_MAX,
} from '../../services/branding';
import { HttpError } from '../http-error';
import { RawResponse, respond } from '../respond';
import { Auth, Get, Put } from '../routing';
import { parseBody, qStr, v } from '../validation';

export const BrandingBody = v.model({
  name: v.str().nullish(),
  tagline: v.str().nullish(),
  color: v.str().nullish(),
  /** A data: URL to set, "" or null to remove. */
  logo: v.str().nullish(),
});

@Controller()
export class BrandingController {
  @Get('/api/branding')
  @Auth('public')
  async getBranding() {
    return respond(await readBranding());
  }

  @Get('/api/branding/logo')
  @Auth('public')
  async getLogo(@Req() req: Request) {
    const logo = await readLogo();
    if (!logo) throw new HttpError(404, 'No logo is set');
    const versioned = qStr(req.query, 'v', '') === logo.hash;
    return new RawResponse(logo.bytes, {
      contentType: logo.type,
      headers: {
        'Cache-Control': versioned ? 'public, max-age=31536000, immutable' : 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        // An SVG opened on its own runs nothing and loads nothing.
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      },
    });
  }

  @Put('/api/branding')
  @Auth('admin')
  async setBranding(@Req() req: Request) {
    const body = parseBody(BrandingBody, req.body);
    const writes: Record<string, string> = {};

    if (body.name !== undefined) {
      const name = cleanText(body.name ?? '');
      if (name.length > NAME_MAX) throw new HttpError(400, `The name is too long: at most ${NAME_MAX} characters.`);
      writes[BRAND_NAME] = name;
    }
    if (body.tagline !== undefined) {
      const tagline = cleanText(body.tagline ?? '');
      if (tagline.length > TAGLINE_MAX) throw new HttpError(400, `The tagline is too long: at most ${TAGLINE_MAX} characters.`);
      writes[BRAND_TAGLINE] = tagline;
    }
    if (body.color !== undefined) {
      const color = normalizeColor(body.color ?? '');
      if (color === null) throw new HttpError(400, 'The color must be a hex color such as #1669ea.');
      writes[BRAND_COLOR] = color;
    }
    if (body.logo !== undefined) {
      const raw = (body.logo ?? '').trim();
      if (raw) {
        const logo = parseLogo(raw);
        if (typeof logo === 'string') throw new HttpError(400, logo);
      }
      writes[BRAND_LOGO] = raw;
    }

    if (Object.keys(writes).length && !(await dbm.setSettings(writes))) {
      throw new HttpError(500, 'Failed to save the branding');
    }
    // The audit row names the logo change, not its bytes.
    const { [BRAND_LOGO]: logo, ...rest } = writes;
    setRedactedAuditDetail(req, { ...rest, ...(logo !== undefined ? { [BRAND_LOGO]: logo ? 'set' : 'removed' } : {}) });
    return respond(await readBranding());
  }
}
