import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Search, X } from 'lucide-react';
import { Dropdown, FormField } from './ui';

/**
 * Call History -> Advanced search: field-by-field investigation of calls. Every field is
 * optional and they combine (a DID, an agent and a talk time over 5 minutes together).
 * Call ID and Unique ID are exact (a Unique ID matches any leg of the call) and, like the
 * free search, reach all history; the rest narrow the chosen date range.
 */
export interface AdvancedFilters {
  call_id?: string;
  unique_id?: string;
  number?: string;
  did?: string;
  agent?: string;
  queue?: string;
  trunk?: string;
  hangup_cause?: string;
  ended_by?: string;
  has_recording?: string;
  min_duration?: string;
  max_duration?: string;
  min_talk?: string;
  max_talk?: string;
  min_wait?: string;
  max_wait?: string;
}

const RANGE_KEYS = ['duration', 'talk', 'wait'] as const;

/** '90', '1:30', '1:02:03' -> seconds; '' -> null; anything else -> NaN. */
export function parseSecs(v: string | undefined): number | null {
  const s = (v ?? '').trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) return Number(s);
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{2})$/.exec(s);
  if (!m) return NaN;
  return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

/** The filters as the /api/call-log query: times in seconds, empty fields left out. */
export function advancedParams(f: AdvancedFilters, params: URLSearchParams): void {
  for (const [k, v] of Object.entries(f)) {
    const val = (v ?? '').trim();
    if (!val) continue;
    if (/^(min|max)_/.test(k)) {
      const secs = parseSecs(val);
      if (secs !== null && !Number.isNaN(secs)) params.set(k, String(secs));
    } else params.set(k, val);
  }
}

export const countAdvanced = (f: AdvancedFilters) => Object.values(f).filter((v) => (v ?? '').trim()).length;
/** An exact id reaches all history, as the free search does. */
export const advancedSpansHistory = (f: AdvancedFilters) => Boolean(f.call_id?.trim() || f.unique_id?.trim());

/** The Q.850 causes a call investigation meets most, by code. */
export const HANGUP_CAUSES: Array<[string, string]> = [
  ['16', 'Normal clearing'], ['17', 'User busy'], ['18', 'No user responding'], ['19', 'No answer'],
  ['20', 'Subscriber absent'], ['21', 'Call rejected'], ['1', 'Unallocated number'], ['3', 'No route to destination'],
  ['27', 'Destination out of order'], ['28', 'Invalid number format'], ['31', 'Normal, unspecified'],
  ['34', 'No circuit available'], ['38', 'Network out of order'], ['41', 'Temporary failure'],
  ['42', 'Switching congestion'], ['127', 'Interworking, unspecified'],
];

export function hangupCauseLabel(t: ReturnType<typeof useTranslation>['t'], code: string | null | undefined): string {
  if (!code) return '—';
  const known = HANGUP_CAUSES.find(([c]) => c === code);
  return known ? `${code} · ${t(`callLog.cause.${code}`, known[1])}` : code;
}

export function CallAdvancedSearch({ value, onApply, onClose }: {
  value: AdvancedFilters; onApply: (f: AdvancedFilters) => void; onClose: () => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<AdvancedFilters>(value);
  const set = (k: keyof AdvancedFilters, v: string) => setDraft((d) => ({ ...d, [k]: v }));
  const bad = RANGE_KEYS.flatMap((k) => [`min_${k}`, `max_${k}`] as (keyof AdvancedFilters)[])
    .filter((k) => Number.isNaN(parseSecs(draft[k])));
  const input = (k: keyof AdvancedFilters, label: string, placeholder?: string, hint?: string) => (
    <FormField label={label} htmlFor={`cl-adv-${k}`} hint={hint} error={bad.includes(k) ? t('callLog.adv.badTime', 'Seconds, or m:ss') : undefined}>
      <input id={`cl-adv-${k}`} className="form-input" dir="ltr" value={draft[k] ?? ''} placeholder={placeholder}
             onChange={(e) => set(k, e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !bad.length) onApply(draft); }} />
    </FormField>
  );
  const range = (k: (typeof RANGE_KEYS)[number], label: string) => (
    <div className="cl-adv-range">
      <span className="cl-adv-range-label">{label}</span>
      <div className="u-row u-gap-1h">
        {input(`min_${k}` as keyof AdvancedFilters, t('callLog.adv.min', 'At least'), '0:30')}
        {input(`max_${k}` as keyof AdvancedFilters, t('callLog.adv.max', 'At most'), '5:00')}
      </div>
    </div>
  );

  return (
    <section className="cl-adv" aria-label={t('callLog.adv.title', 'Advanced search')}>
      <div className="cl-adv-head">
        <strong><Search size={14} /> {t('callLog.adv.title', 'Advanced search')}</strong>
        <span className="u-fg-muted u-text-xs">{t('callLog.adv.hint', 'Every field is optional and they combine. Call ID and Unique ID are exact and search all history.')}</span>
        <button type="button" className="btn btn-ghost btn-sm btn-icon" onClick={onClose} aria-label={t('common.close', 'Close')}><X size={14} /></button>
      </div>
      <div className="cl-adv-grid">
        {input('call_id', t('callLog.adv.callId', 'Call ID (exact)'), '1796312469.0')}
        {input('unique_id', t('callLog.adv.uniqueId', 'Unique ID (exact, any leg)'), '1796312469.3')}
        {input('number', t('callLog.adv.number', 'Number'), t('callLog.adv.numberPh', 'Caller or destination'))}
        {input('did', t('callLog.adv.did', 'DID (the number dialled)'), '0225550100')}
        {input('agent', t('callLog.adv.agent', 'Agent extension'), '201')}
        {input('queue', t('callLog.adv.queue', 'Queue'), '800')}
        {input('trunk', t('callLog.adv.trunk', 'Trunk'), 'vodafone')}
        <FormField label={t('callLog.adv.cause', 'Hangup cause')}>
          <Dropdown value={draft.hangup_cause ?? ''} onChange={(v) => set('hangup_cause', v)} size="md" ariaLabel={t('callLog.adv.cause', 'Hangup cause')}
                    options={[{ value: '', label: t('callLog.adv.any', 'Any') }, ...HANGUP_CAUSES.map(([c]) => ({ value: c, label: hangupCauseLabel(t, c) }))]} />
        </FormField>
        <FormField label={t('callLog.adv.endedBy', 'Ended by')}>
          <Dropdown value={draft.ended_by ?? ''} onChange={(v) => set('ended_by', v)} size="md" ariaLabel={t('callLog.adv.endedBy', 'Ended by')}
                    options={[
                      { value: '', label: t('callLog.adv.any', 'Any') },
                      { value: 'agent', label: t('analytics.endedBy.agent', 'Agent') },
                      { value: 'customer', label: t('analytics.endedBy.customer', 'Customer') },
                      { value: 'system', label: t('analytics.endedBy.system', 'System') },
                      { value: 'unknown', label: t('analytics.endedBy.unknown', 'Not recorded') },
                    ]} />
        </FormField>
        <FormField label={t('callLog.adv.recording', 'Recording')}>
          <Dropdown value={draft.has_recording ?? ''} onChange={(v) => set('has_recording', v)} size="md" ariaLabel={t('callLog.adv.recording', 'Recording')}
                    options={[
                      { value: '', label: t('callLog.adv.any', 'Any') },
                      { value: '1', label: t('callLog.adv.recorded', 'Recorded') },
                      { value: '0', label: t('callLog.adv.notRecorded', 'Not recorded') },
                    ]} />
        </FormField>
      </div>
      <div className="cl-adv-ranges">
        {range('duration', t('callLog.adv.duration', 'Duration'))}
        {range('talk', t('callLog.adv.talk', 'Talk time'))}
        {range('wait', t('callLog.adv.wait', 'Wait (inbound)'))}
      </div>
      <div className="cl-adv-actions">
        <button type="button" className="btn btn-ghost" onClick={() => { setDraft({}); onApply({}); }}>{t('callLog.adv.reset', 'Reset')}</button>
        <button type="button" className="btn btn-primary" disabled={bad.length > 0} onClick={() => onApply(draft)}>
          <Search size={14} />{t('callLog.adv.apply', 'Search')}
        </button>
      </div>
    </section>
  );
}
