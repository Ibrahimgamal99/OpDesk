import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Loader2, RotateCcw, Save, Trash2, Undo2 } from 'lucide-react';
import { api, messageOf } from '../lib/api';
import {
  accentTokens, BRAND_PRESETS, DEFAULT_NAME, hexToRgb, NAME_MAX, onColor, prepareLogo, TAGLINE_MAX, type Branding,
} from '../lib/branding';
import { useBranding } from '../contexts/BrandingContext';
import { BrandMark } from './BrandMark';
import type { SectionCard } from './SettingsPanel';
import { Alert, Card, FileUpload, FormField, FormRow, FormSection, useConfirm } from './ui';

/* Settings -> Branding (admin only): the product name, tagline, logo and brand color shown in
 * the header, on the sign-in page and in the browser tab. Display only: nothing is renamed on
 * the server. Each field left empty falls back to the built-in default.
 *
 * The preview applies the draft colour to its own box only (the accent tokens are plain CSS
 * variables, so they cascade), so nothing outside it changes until Save. */

type Message = { type: 'success' | 'error'; text: string } | null;

interface Draft {
  name: string;
  tagline: string;
  color: string | null;
  /** What the preview shows: a saved logo URL, a picked data: URL, or null for none. */
  logo: string | null;
  /** The logo differs from the saved one (picked or removed), so Save sends it. */
  logoChanged: boolean;
}

const fromBranding = (b: Branding): Draft => ({
  name: b.name ?? '', tagline: b.tagline ?? '', color: b.color, logo: b.logo_url, logoChanged: false,
});

function currentTheme(): 'dark' | 'light' {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

export function BrandingSettings({ card }: { card: SectionCard }) {
  const { t } = useTranslation();
  const { branding, setBranding } = useBranding();
  const [draft, setDraft] = useState<Draft>(() => fromBranding(branding));
  const [hexInput, setHexInput] = useState(branding.color ?? '');
  const [saving, setSaving] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const [confirm, confirmDialog] = useConfirm();
  const touched = useRef(false);

  // The saved branding can land after the page opened (first visit: nothing cached yet, so
  // /api/branding answers after the first render). Follow it until the admin edits a field.
  useEffect(() => {
    if (touched.current) return;
    setDraft(fromBranding(branding));
    setHexInput(branding.color ?? '');
  }, [branding]);

  const saved = fromBranding(branding);
  const dirty = draft.name.trim() !== saved.name || draft.tagline.trim() !== saved.tagline
    || draft.color !== saved.color || draft.logoChanged;
  const isDefault = !branding.name && !branding.tagline && !branding.color && !branding.logo_url;

  const defaultTagline = t('app.subtitle');
  const theme = currentTheme();
  const previewStyle = useMemo(
    () => (draft.color ? accentTokens(draft.color, theme) ?? {} : {}) as CSSProperties,
    [draft.color, theme],
  );
  // The chosen colour was lightened/darkened for one theme to keep text readable.
  const adjusted = useMemo(() => {
    if (!draft.color) return false;
    return (['dark', 'light'] as const).some(th => accentTokens(draft.color!, th)?.['--accent-primary'] !== draft.color);
  }, [draft.color]);

  const set = (patch: Partial<Draft>) => { touched.current = true; setDraft(d => ({ ...d, ...patch })); setMessage(null); };
  const pickColor = (c: string | null) => { set({ color: c }); setHexInput(c ?? ''); };

  const onHexInput = (raw: string) => {
    setHexInput(raw);
    const v = raw.trim().startsWith('#') ? raw.trim() : `#${raw.trim()}`;
    if (hexToRgb(v)) set({ color: v.toLowerCase() });
  };

  const onLogo = async (file: File) => {
    setMessage(null);
    setPreparing(true);
    try {
      set({ logo: await prepareLogo(file), logoChanged: true });
    } catch (e) {
      const code = e instanceof Error ? e.message : '';
      setMessage({
        type: 'error',
        text: code === 'bad-type'
          ? t('settings.branding.logoBadType', 'Choose a PNG, JPEG, WebP or SVG image.')
          : code === 'too-large'
            ? t('settings.branding.logoTooLarge', 'This image is too large even after scaling. Try a simpler image or an SVG under 45 KB.')
            : t('settings.branding.logoBadImage', 'This file could not be read as an image.'),
      });
    } finally {
      setPreparing(false);
    }
  };

  const send = async (body: Record<string, string | null>, ok: string) => {
    setSaving(true);
    setMessage(null);
    try {
      const b = await api<Branding>('/api/branding', { method: 'PUT', body });
      touched.current = false;
      setBranding(b);
      setDraft(fromBranding(b));
      setHexInput(b.color ?? '');
      setMessage({ type: 'success', text: ok });
    } catch (e) {
      setMessage({ type: 'error', text: messageOf(e, t('settings.branding.saveFailed', 'Could not save the branding.')) });
    } finally {
      setSaving(false);
    }
  };

  const save = () => {
    const body: Record<string, string | null> = {
      name: draft.name.trim(), tagline: draft.tagline.trim(), color: draft.color ?? '',
    };
    // A saved logo is sent back only when it changed: its URL is not a data: URL.
    if (draft.logoChanged) body.logo = draft.logo ?? '';
    void send(body, t('settings.branding.saved', 'Branding saved. Everyone sees it the next time a page loads.'));
  };

  const reset = async () => {
    const ok = await confirm({
      title: t('settings.branding.resetTitle', 'Reset branding?'),
      message: t('settings.branding.resetMessage', 'The name, tagline, logo and color go back to the defaults for everyone.'),
      confirmLabel: t('settings.branding.reset', 'Reset to defaults'),
    });
    if (ok) void send({ name: '', tagline: '', color: '', logo: '' }, t('settings.branding.resetDone', 'Branding reset to the defaults.'));
  };

  const shownName = draft.name.trim() || DEFAULT_NAME;
  const shownTagline = draft.tagline.trim() || defaultTagline;

  return (
    <Card
      {...card}
      bodyClassName="u-col u-gap-3"
      footer={
        <div className="u-row u-gap-2">
          <button type="button" className="btn btn-ghost" disabled={saving || isDefault} onClick={reset}>
            <RotateCcw size={14} /> {t('settings.branding.reset', 'Reset to defaults')}
          </button>
          <button type="button" className="btn btn-primary" disabled={saving || preparing || !dirty} onClick={save}>
            {saving ? <Loader2 size={14} className="spinner" /> : <Save size={14} />}
            {saving ? t('settings.branding.saving', 'Saving…') : t('settings.branding.save', 'Save changes')}
          </button>
        </div>
      }
    >
      {/* ── Live preview: the header and a primary button, in the draft colour. A picture of
             the result, not controls, so it is hidden from assistive tech and the tab order. ── */}
      <FormSection title={t('settings.branding.preview', 'Preview')} first>
        <div className="brand-preview" style={previewStyle} aria-hidden="true">
          <div className="brand-preview-header">
            <BrandMark className="header-logo" logoUrl={draft.logo} />
            <div className="u-min-w-0">
              <div className="header-title u-truncate">{shownName}</div>
              <div className="header-subtitle u-truncate">{shownTagline}</div>
            </div>
          </div>
          <div className="brand-preview-body">
            <button type="button" className="btn btn-primary" tabIndex={-1}>{t('settings.branding.previewButton', 'Primary action')}</button>
            <span className="brand-preview-link">{t('settings.branding.previewLink', 'Link and selected text')}</span>
          </div>
        </div>
      </FormSection>

      <FormSection title={t('settings.branding.identity', 'Name and tagline')}>
        <FormRow>
          <FormField
            label={t('settings.branding.name', 'Product name')}
            htmlFor="brand-name"
            hint={t('settings.branding.nameHint', { defaultValue: 'Shown in the header, on the sign-in page, in the browser tab and in sentences across the app. Empty uses {{def}}.', def: DEFAULT_NAME })}
          >
            <input
              id="brand-name"
              aria-label={t('settings.branding.name', 'Product name')}
              className="form-input"
              value={draft.name}
              maxLength={NAME_MAX}
              placeholder={DEFAULT_NAME}
              onChange={e => set({ name: e.target.value })}
            />
          </FormField>
          <FormField
            label={t('settings.branding.tagline', 'Tagline')}
            htmlFor="brand-tagline"
            hint={t('settings.branding.taglineHint', 'The line under the name, the same in every language. Empty keeps the translated default.')}
          >
            <input
              id="brand-tagline"
              aria-label={t('settings.branding.tagline', 'Tagline')}
              className="form-input"
              value={draft.tagline}
              maxLength={TAGLINE_MAX}
              placeholder={defaultTagline}
              onChange={e => set({ tagline: e.target.value })}
            />
          </FormField>
        </FormRow>
      </FormSection>

      <FormSection title={t('settings.branding.logo', 'Logo')}>
        <div className="brand-logo-row">
          <BrandMark className="brand-logo-tile" logoUrl={draft.logo} />
          <div className="u-col u-gap-2">
            <div className="u-row u-gap-2">
              <FileUpload
                onFile={onLogo}
                accept="image/png,image/jpeg,image/webp,image/svg+xml"
                loading={preparing}
                label={draft.logo ? t('settings.branding.replaceLogo', 'Replace logo') : t('settings.branding.uploadLogo', 'Upload logo')}
              />
              {draft.logo && (
                <button type="button" className="btn btn-ghost" onClick={() => set({ logo: null, logoChanged: !!saved.logo })}>
                  <Trash2 size={14} /> {t('settings.branding.removeLogo', 'Remove')}
                </button>
              )}
            </div>
            <p className="u-text-sm u-fg-secondary">
              {t('settings.branding.logoHint', 'A square image: PNG, JPEG, WebP or SVG. Images are scaled to 256 × 256. Also used as the browser tab icon.')}
            </p>
          </div>
        </div>
      </FormSection>

      <FormSection title={t('settings.branding.color', 'Brand color')}>
        <div className="brand-swatches" role="group" aria-label={t('settings.branding.color', 'Brand color')}>
          <button
            type="button"
            aria-pressed={draft.color === null}
            className="brand-swatch brand-swatch--default"
            aria-label={t('settings.branding.colorDefault', 'Default')}
            title={t('settings.branding.colorDefault', 'Default')}
            onClick={() => pickColor(null)}
          >
            {draft.color === null ? <Check size={14} aria-hidden /> : <Undo2 size={14} aria-hidden />}
          </button>
          {BRAND_PRESETS.map(p => (
            <button
              key={p.key}
              type="button"
              aria-pressed={draft.color === p.color}
              className="brand-swatch"
              style={{ '--swatch': p.color, '--swatch-on': onColor(p.color) } as CSSProperties}
              aria-label={t(`settings.branding.preset.${p.key}`, p.key)}
              title={t(`settings.branding.preset.${p.key}`, p.key)}
              onClick={() => pickColor(p.color)}
            >
              {draft.color === p.color && <Check size={14} aria-hidden />}
            </button>
          ))}
        </div>
        <FormRow>
          <FormField label={t('settings.branding.customColor', 'Custom color')} htmlFor="brand-hex">
            <div className="brand-color-row">
              <input
                type="color"
                className="form-input brand-color-input"
                aria-label={t('settings.branding.pickColor', 'Pick a color')}
                value={draft.color ?? BRAND_PRESETS[0].color}
                onChange={e => pickColor(e.target.value.toLowerCase())}
              />
              <input
                id="brand-hex"
                aria-label={t('settings.branding.hexCode', 'Hex code')}
                className="form-input u-mono"
                dir="ltr"
                value={hexInput}
                placeholder={BRAND_PRESETS[0].color}
                maxLength={7}
                onChange={e => onHexInput(e.target.value)}
              />
            </div>
          </FormField>
        </FormRow>
        {adjusted && (
          <p className="u-text-sm u-fg-secondary">
            {t('settings.branding.colorAdjusted', 'This color is made slightly lighter or darker in one of the themes so text on it stays readable.')}
          </p>
        )}
      </FormSection>

      <Alert tone={message?.type === 'success' ? 'success' : 'error'}>{message?.text}</Alert>
      {confirmDialog}
    </Card>
  );
}
