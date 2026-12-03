import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2, Save, Timer } from 'lucide-react';
import { api, messageOf } from '../lib/api';
import { Alert, Card, Dropdown, FormField, FormRow } from './ui';

/* Contact-center timing: wrap-up (off, up to a time limit, or until the agent finishes) and
 * the daily shift reset.
 *
 * Two settings, two endpoints, one Save: only the setting that changed is sent, so a shift
 * reset that failed to load can never be saved back as "off". Both apply from the next call /
 * the next boundary on the backend, so nothing restarts.
 *
 * GET is open to any signed-in user; POST is admin-only, so a supervisor sees the values
 * read-only. */

type Message = { type: 'success' | 'error'; text: string } | null;

interface WrapUpConfig { is_enabled?: boolean; max_secs?: number; min_secs?: number; max_secs_limit?: number; message?: string }

/** How wrap-up is set, as the Mode picker shows it. */
type WrapMode = 'off' | 'limit' | 'unlimited';

const DEFAULT_LIMIT = 120;
interface ShiftResetConfig { time?: string; message?: string }

export function ContactCenterSettings({ isAdmin, onWrapUpChange }: {
  isAdmin: boolean;
  /** Reports the stored wrap-up ceiling, for the home card's status line. */
  onWrapUpChange?: (maxSecs: number) => void;
}) {
  const { t } = useTranslation();
  // Bounds come from the server, so the input and the backend clamp never disagree.
  const [wrapUpMax, setWrapUpMax] = useState<number | null>(null);
  const [wrapUpSaved, setWrapUpSaved] = useState<number | null>(null);
  const [wrapOn, setWrapOn] = useState(true);
  const [wrapOnSaved, setWrapOnSaved] = useState(true);
  const [bounds, setBounds] = useState({ min: 0, max: 1800 });
  const [shiftReset, setShiftReset] = useState('');
  const [shiftResetSaved, setShiftResetSaved] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [wrapUpMessage, setWrapUpMessage] = useState<Message>(null);
  const [shiftMessage, setShiftMessage] = useState<Message>(null);

  const load = useCallback(() => {
    api<WrapUpConfig>('/api/agents/wrapup-config')
      .then(d => {
        const v = d.max_secs ?? DEFAULT_LIMIT;
        setWrapUpMax(v);
        setWrapUpSaved(v);
        setWrapOn(d.is_enabled !== false);
        setWrapOnSaved(d.is_enabled !== false);
        setBounds({ min: d.min_secs ?? 0, max: d.max_secs_limit ?? 1800 });
        onWrapUpChange?.(v);
      })
      .catch(e => setWrapUpMessage({ type: 'error', text: messageOf(e, t('settings.contactCenter.wrapUpLoadFailed', 'Could not read the wrap-up setting.')) }));
    api<ShiftResetConfig>('/api/agents/shift-reset')
      .then(d => { setShiftReset(d.time ?? ''); setShiftResetSaved(d.time ?? ''); })
      .catch(e => setShiftMessage({ type: 'error', text: messageOf(e, t('settings.contactCenter.shiftResetLoadFailed', 'Could not read the shift reset time.')) }));
  // onWrapUpChange is a parent callback; reading it fresh each call is fine.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t]);

  useEffect(() => { load(); }, [load]);

  const wrapUpDirty = wrapUpMax !== null && (wrapUpMax !== wrapUpSaved || wrapOn !== wrapOnSaved);
  const mode: WrapMode = !wrapOn ? 'off' : wrapUpMax === 0 ? 'unlimited' : 'limit';
  const setMode = (m: WrapMode) => {
    setWrapOn(m !== 'off');
    if (m === 'unlimited') setWrapUpMax(0);
    // Back to a limit from "until they finish": the saved limit, else the default.
    else if (m === 'limit' && wrapUpMax === 0) setWrapUpMax(wrapUpSaved || DEFAULT_LIMIT);
  };
  const shiftDirty = shiftResetSaved !== null && shiftReset !== shiftResetSaved;

  const saveWrapUp = async () => {
    if (wrapUpMax === null) return;
    setWrapUpMessage(null);
    try {
      const d = await api<WrapUpConfig>('/api/agents/wrapup-config', { method: 'POST', body: { max_secs: wrapUpMax, is_enabled: wrapOn } });
      // Show what the server stored, not what was sent: it clamps.
      const v = d?.max_secs ?? wrapUpMax;
      const on = d?.is_enabled ?? wrapOn;
      setWrapUpMax(v);
      setWrapUpSaved(v);
      setWrapOn(on);
      setWrapOnSaved(on);
      onWrapUpChange?.(v);
      setWrapUpMessage({
        type: 'success',
        text: !on
          ? t('settings.contactCenter.wrapUpDisabledSaved', 'Wrap-up turned off: agents go straight to Ready after every call.')
          : v === 0
            ? t('settings.contactCenter.wrapUpOffSaved', 'Wrap-up has no time limit: agents stay in wrap-up until they finish it.')
            : t('settings.contactCenter.wrapUpSaved', { defaultValue: 'Wrap-up ceiling set to {{n}} s. Applies from the next completed call.', n: v }),
      });
    } catch (e) {
      setWrapUpMessage({ type: 'error', text: messageOf(e, t('settings.contactCenter.wrapUpSaveFailed', 'Could not save the wrap-up setting.')) });
    }
  };

  const saveShiftReset = async () => {
    setShiftMessage(null);
    try {
      const d = await api<ShiftResetConfig>('/api/agents/shift-reset', { method: 'POST', body: { time: shiftReset } });
      // The server normalises the time and blanks an "off".
      const v = d?.time ?? shiftReset;
      setShiftReset(v);
      setShiftResetSaved(v);
      setShiftMessage({
        type: 'success',
        text: v
          ? t('settings.contactCenter.shiftResetSaved', { defaultValue: 'The day restarts at {{time}}.', time: v })
          : t('settings.contactCenter.shiftResetOffSaved', 'Daily shift reset turned off: status timers keep running.'),
      });
    } catch (e) {
      setShiftMessage({ type: 'error', text: messageOf(e, t('settings.contactCenter.shiftResetSaveFailed', 'Could not save the shift reset time.')) });
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      await Promise.all([wrapUpDirty ? saveWrapUp() : null, shiftDirty ? saveShiftReset() : null]);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card
      icon={Timer}
      title={t('settings.contactCenter.title', 'Wrap-up and shift reset')}
      description={t('settings.contactCenter.description', 'After-call work and the daily logout that closes each shift.')}
      footer={isAdmin ? (
        <button type="button" className="btn btn-primary" disabled={saving || (!wrapUpDirty && !shiftDirty)} onClick={save}>
          {saving ? <Loader2 size={14} className="spinner" /> : <Save size={14} />}
          {saving ? t('settings.contactCenter.saving', 'Saving…') : t('settings.contactCenter.save', 'Save changes')}
        </button>
      ) : undefined}
      bodyClassName="u-col u-gap-3"
    >
      <FormRow>
        <FormField
          label={t('settings.contactCenter.wrapUpMode', 'Wrap-up')}
          hint={t('settings.contactCenter.wrapUpModeHelp', 'After-call work after a queue call. Off: the agent is Ready the moment the call ends. Up to a time limit: paused for at most the seconds below, and they can finish sooner. Until the agent finishes: paused until they press Finish. Applies from the next completed call; turning it off also ends wrap-ups in progress.')}
        >
          <Dropdown
            value={mode}
            onChange={v => setMode(v as WrapMode)}
            size="md"
            disabled={wrapUpMax === null || !isAdmin}
            ariaLabel={t('settings.contactCenter.wrapUpMode', 'Wrap-up')}
            options={[
              { value: 'off', label: t('settings.contactCenter.wrapUpModeOff', 'Off') },
              { value: 'limit', label: t('settings.contactCenter.wrapUpModeLimit', 'Up to a time limit') },
              { value: 'unlimited', label: t('settings.contactCenter.wrapUpModeUnlimited', 'Until the agent finishes') },
            ]}
          />
        </FormField>
        {mode === 'limit' && (
          <FormField
            label={t('settings.contactCenter.wrapUpLabel', 'Wrap-up ceiling (seconds)')}
            htmlFor="wrapup-max"
            hint={t('settings.contactCenter.wrapUpLimitHelp', { defaultValue: 'Longest an agent stays in wrap-up before returning to Ready ({{min}}–{{max}} s).', min: Math.max(1, bounds.min), max: bounds.max })}
          >
            <input
              id="wrapup-max"
              aria-label={t('settings.contactCenter.wrapUpLabel', 'Wrap-up ceiling (seconds)')}
              type="number"
              className="form-input"
              value={wrapUpMax ?? ''}
              min={Math.max(1, bounds.min)}
              max={bounds.max}
              disabled={wrapUpMax === null || !isAdmin}
              onChange={e => setWrapUpMax(Math.max(1, bounds.min, Math.min(bounds.max, parseInt(e.target.value, 10) || 1)))}
            />
          </FormField>
        )}
      </FormRow>
      <FormRow>
        <FormField
          label={t('settings.contactCenter.shiftResetLabel', 'Daily shift reset')}
          htmlFor="shift-reset"
          hint={t('settings.contactCenter.shiftResetHelp', 'At this time each day status timers restart and reports split here. Nobody is logged out of their queues. Anyone left idle in Available is signed off until they come back.')}
        >
          <input
            id="shift-reset"
            aria-label={t('settings.contactCenter.shiftResetLabel', 'Daily shift reset')}
            type="time"
            className="form-input"
            dir="ltr"
            value={shiftReset}
            disabled={shiftResetSaved === null || !isAdmin}
            onChange={e => setShiftReset(e.target.value)}
          />
        </FormField>
      </FormRow>
      <Alert tone={wrapUpMessage?.type === 'success' ? 'success' : 'error'}>{wrapUpMessage?.text}</Alert>
      <Alert tone={shiftMessage?.type === 'success' ? 'success' : 'error'}>{shiftMessage?.text}</Alert>
    </Card>
  );
}
