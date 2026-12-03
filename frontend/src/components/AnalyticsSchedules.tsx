import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CalendarClock, Mail, Pencil, Plus, Send, Trash2 } from 'lucide-react';
import { Alert, Badge, Card, EmptyState, FormField, FormRow, Loading, Modal, Table, Toggle, useConfirm, type Column } from './ui';
import { api, messageOf } from '../lib/api';
import { getUser } from '../auth';

interface Schedule {
  id: number; name: string; owner_user_id: number; owner_name: string | null; enabled: boolean; reports: string[];
  frequency: 'daily' | 'weekly' | 'monthly'; run_time: string; weekday: number | null; monthday: number | null;
  period: string; recipients: string[]; next_run_at: string | null; last_run_at: string | null; last_status: string | null; last_error: string | null;
}
interface ListResponse { schedules: Schedule[]; reports: { key: string; title: string }[]; periods: string[] }
interface Draft {
  name: string; reports: string[]; frequency: Schedule['frequency']; run_time: string; weekday: number; monthday: number;
  period: string; recipients: string; enabled: boolean;
}

const EMPTY: Draft = { name: '', reports: ['people'], frequency: 'weekly', run_time: '07:00', weekday: 0, monthday: 1, period: 'previous_week', recipients: '', enabled: true };

/**
 * Analytics -> Reports: scheduled email reports. Each schedule mails an Excel workbook of
 * the chosen reports for its period (yesterday, last week, last month, ...) to its
 * recipients, daily, weekly or monthly, built in the owner's scope at every run. "Send now"
 * sends it at once without moving its usual time. An admin sees and manages everyone's.
 */
export function AnalyticsSchedules() {
  const { t } = useTranslation();
  const [data, setData] = useState<ListResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [editing, setEditing] = useState<{ id: number | null; draft: Draft } | null>(null);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState<number | null>(null);
  const [confirm, confirmDialog] = useConfirm();
  const isAdmin = getUser()?.role === 'admin';

  const load = useCallback(async () => {
    try {
      setData(await api<ListResponse>('/api/report-schedules'));
      setError(null);
    } catch (e) {
      setError(messageOf(e, t('analytics.error')));
    }
  }, [t]);
  useEffect(() => { void load(); }, [load]);

  const reportTitle = (k: string) => t(`analytics.schedules.report.${k}`, data?.reports.find((r) => r.key === k)?.title ?? k);
  const periodLabel = (p: string) => t(`analytics.schedules.period.${p}`, p.replace(/_/g, ' '));
  const days = [0, 1, 2, 3, 4, 5, 6].map((d) => t(`analytics.schedules.weekday.${d}`, ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d]));
  const when = (s: Schedule) =>
    s.frequency === 'daily' ? t('analytics.schedules.daily', { defaultValue: 'Every day at {{time}}', time: s.run_time })
      : s.frequency === 'weekly' ? t('analytics.schedules.weekly', { defaultValue: 'Every {{day}} at {{time}}', day: days[s.weekday ?? 1], time: s.run_time })
      : t('analytics.schedules.monthly', { defaultValue: 'Day {{day}} of every month at {{time}}', day: s.monthday ?? 1, time: s.run_time });

  const save = async () => {
    if (!editing) return;
    setSaving(true);
    setMessage(null);
    const d = editing.draft;
    const body = {
      name: d.name, reports: d.reports, frequency: d.frequency, run_time: d.run_time, weekday: d.weekday, monthday: d.monthday,
      period: d.period, recipients: d.recipients, enabled: d.enabled,
    };
    try {
      await api(editing.id ? `/api/report-schedules/${editing.id}` : '/api/report-schedules', { method: 'POST', body });
      setEditing(null);
      setMessage({ tone: 'success', text: t('analytics.schedules.saved', 'Schedule saved.') });
      await load();
    } catch (e) {
      setMessage({ tone: 'error', text: messageOf(e, t('analytics.schedules.saveFailed', 'The schedule was not saved.')) });
    } finally {
      setSaving(false);
    }
  };
  const sendNow = async (s: Schedule) => {
    setBusy(s.id);
    setMessage(null);
    try {
      await api(`/api/report-schedules/${s.id}/run`, { method: 'POST' });
      setMessage({ tone: 'success', text: t('analytics.schedules.sent', { defaultValue: '“{{name}}” was sent to {{n}} recipients.', name: s.name, n: s.recipients.length }) });
    } catch (e) {
      setMessage({ tone: 'error', text: messageOf(e, t('analytics.schedules.sendFailed', 'The report was not sent.')) });
    } finally {
      setBusy(null);
      await load();
    }
  };
  const toggle = async (s: Schedule, on: boolean) => {
    setBusy(s.id);
    try {
      await api(`/api/report-schedules/${s.id}`, { method: 'POST', body: { enabled: on } });
      await load();
    } catch (e) {
      setMessage({ tone: 'error', text: messageOf(e, t('analytics.schedules.saveFailed', 'The schedule was not saved.')) });
    } finally {
      setBusy(null);
    }
  };
  const remove = async (s: Schedule) => {
    const ok = await confirm({
      title: t('analytics.schedules.deleteTitle', 'Delete this schedule?'),
      message: t('analytics.schedules.deleteMessage', { defaultValue: '“{{name}}” stops being sent. This cannot be undone.', name: s.name }),
      confirmLabel: t('common.delete', 'Delete'), cancelLabel: t('common.cancel', 'Cancel'), tone: 'danger',
    });
    if (!ok) return;
    try {
      await api(`/api/report-schedules/${s.id}`, { method: 'DELETE' });
      await load();
    } catch (e) {
      setMessage({ tone: 'error', text: messageOf(e, t('common.deleteFailed', 'Delete failed')) });
    }
  };

  const columns: Column<Schedule>[] = [
    { key: 'name', header: t('analytics.schedules.name', 'Name'), primary: true,
      cell: (s) => <div className="u-col"><span className="u-semibold">{s.name}</span>{isAdmin && s.owner_name && <span className="u-fg-muted u-text-xs">{s.owner_name}</span>}</div> },
    { key: 'reports', header: t('analytics.schedules.reports', 'Reports'), cell: (s) => <div className="u-row u-gap-1 u-wrap">{s.reports.map((k) => <Badge key={k} tone="neutral">{reportTitle(k)}</Badge>)}</div> },
    { key: 'when', header: t('analytics.schedules.when', 'When'), cell: (s) => <div className="u-col"><span>{when(s)}</span><span className="u-fg-muted u-text-xs">{periodLabel(s.period)}</span></div> },
    { key: 'to', header: t('analytics.schedules.recipients', 'Recipients'), hideOnMobile: true, cell: (s) => <span className="u-text-sm">{s.recipients.join(', ')}</span> },
    { key: 'last', header: t('analytics.schedules.last', 'Last sent'),
      cell: (s) => (!s.last_run_at ? '—' : (
        <div className="u-col">
          <Badge tone={s.last_status === 'sent' ? 'success' : 'danger'}>{s.last_status === 'sent' ? t('analytics.schedules.ok', 'Sent') : t('analytics.schedules.failed', 'Failed')}</Badge>
          <span className="u-fg-muted u-text-xs" title={s.last_error ?? undefined}>{new Date(s.last_run_at).toLocaleString()}</span>
        </div>
      )) },
    { key: 'next', header: t('analytics.schedules.next', 'Next'), hideOnMobile: true, cell: (s) => (s.enabled && s.next_run_at ? new Date(s.next_run_at).toLocaleString() : '—') },
    { key: 'on', header: t('analytics.schedules.enabled', 'On'), cell: (s) => <Toggle checked={s.enabled} disabled={busy === s.id} onChange={(v) => void toggle(s, v)} label={s.enabled ? t('common.on', 'On') : t('common.off', 'Off')} /> },
    { key: 'actions', header: t('common.actions', 'Actions'), align: 'end',
      cell: (s) => (
        <div className="u-row u-gap-1 u-justify-end">
          <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} aria-busy={busy === s.id} onClick={() => void sendNow(s)} title={t('analytics.schedules.sendNow', 'Send now')}>
            <Send size={14} />{t('analytics.schedules.sendNow', 'Send now')}
          </button>
          <button type="button" className="btn btn-ghost btn-sm btn-icon" aria-label={t('common.edit', 'Edit')} title={t('common.edit', 'Edit')}
                  onClick={() => setEditing({ id: s.id, draft: { ...EMPTY, ...s, weekday: s.weekday ?? 0, monthday: s.monthday ?? 1, recipients: s.recipients.join(', ') } })}>
            <Pencil size={14} />
          </button>
          <button type="button" className="btn btn-ghost btn-sm btn-icon" aria-label={t('common.delete', 'Delete')} title={t('common.delete', 'Delete')} onClick={() => void remove(s)}>
            <Trash2 size={14} />
          </button>
        </div>
      ) },
  ];

  if (error) return <Alert>{error}</Alert>;
  if (!data) return <Loading size="sm" label={t('analytics.loading')} />;
  const d = editing?.draft;
  const set = (patch: Partial<Draft>) => setEditing((e) => (e ? { ...e, draft: { ...e.draft, ...patch } } : e));

  return (
    <Card
      icon={CalendarClock}
      title={t('analytics.schedules.title', 'Scheduled reports')}
      description={t('analytics.schedules.desc', 'Excel reports sent by email on a schedule, built with the owner’s access at every send.')}
      actions={<button type="button" className="btn btn-primary btn-sm" onClick={() => setEditing({ id: null, draft: { ...EMPTY } })}><Plus size={14} />{t('analytics.schedules.new', 'New schedule')}</button>}
    >
      <div className="u-col u-gap-3">
        {message && <Alert tone={message.tone} onDismiss={() => setMessage(null)}>{message.text}</Alert>}
        <Table caption={t('analytics.schedules.title', 'Scheduled reports')} framed rows={data.schedules} rowKey={(s) => s.id} columns={columns}
               empty={<EmptyState size="sm" icon={Mail} title={t('analytics.schedules.none', 'No scheduled reports yet')}
                                  description={t('analytics.schedules.noneHint', 'Create one to email figures to your team every day, week or month.')} />} />
      </div>
      {editing && d && (
        <Modal
          open
          onClose={() => setEditing(null)}
          title={editing.id ? t('analytics.schedules.edit', 'Edit schedule') : t('analytics.schedules.new', 'New schedule')}
          icon={<CalendarClock size={16} />}
          width="wide"
          footer={
            <>
              <button type="button" className="btn" onClick={() => setEditing(null)}>{t('common.cancel', 'Cancel')}</button>
              <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={saving || !d.name.trim() || !d.reports.length || !d.recipients.trim()} aria-busy={saving}>
                {t('common.save', 'Save')}
              </button>
            </>
          }
        >
          <div className="u-col u-gap-3">
            {message?.tone === 'error' && <Alert>{message.text}</Alert>}
            <FormRow single>
              <FormField label={t('analytics.schedules.name', 'Name')} htmlFor="rs-name" required>
                <input id="rs-name" className="form-input" value={d.name} maxLength={100} autoFocus onChange={(e) => set({ name: e.target.value })}
                       placeholder={t('analytics.schedules.namePh', 'Weekly team summary')} />
              </FormField>
            </FormRow>
            <FormField label={t('analytics.schedules.reports', 'Reports')} required>
              <div className="an-schedule-reports">
                {data.reports.map((r) => (
                  <label key={r.key} className="u-row u-gap-2 u-pointer u-py-1">
                    <input type="checkbox" checked={d.reports.includes(r.key)}
                           onChange={() => set({ reports: d.reports.includes(r.key) ? d.reports.filter((k) => k !== r.key) : [...d.reports, r.key] })} />
                    <span className="u-text-sm">{reportTitle(r.key)}</span>
                  </label>
                ))}
              </div>
            </FormField>
            <FormRow>
              <FormField label={t('analytics.schedules.periodLabel', 'Period')} htmlFor="rs-period">
                <select id="rs-period" className="form-input" value={d.period} onChange={(e) => set({ period: e.target.value })}>
                  {data.periods.map((p) => <option key={p} value={p}>{periodLabel(p)}</option>)}
                </select>
              </FormField>
              <FormField label={t('analytics.schedules.frequency', 'Send')} htmlFor="rs-freq">
                <select id="rs-freq" className="form-input" value={d.frequency} onChange={(e) => set({ frequency: e.target.value as Draft['frequency'] })}>
                  <option value="daily">{t('analytics.schedules.freq.daily', 'Every day')}</option>
                  <option value="weekly">{t('analytics.schedules.freq.weekly', 'Every week')}</option>
                  <option value="monthly">{t('analytics.schedules.freq.monthly', 'Every month')}</option>
                </select>
              </FormField>
            </FormRow>
            <FormRow>
              {d.frequency === 'weekly' && (
                <FormField label={t('analytics.schedules.day', 'Day')} htmlFor="rs-wd">
                  <select id="rs-wd" className="form-input" value={d.weekday} onChange={(e) => set({ weekday: Number(e.target.value) })}>
                    {days.map((name, i) => <option key={i} value={i}>{name}</option>)}
                  </select>
                </FormField>
              )}
              {d.frequency === 'monthly' && (
                <FormField label={t('analytics.schedules.dayOfMonth', 'Day of the month')} htmlFor="rs-md" hint={t('analytics.schedules.dayHint', 'A day past the month’s end sends on its last day.')}>
                  <input id="rs-md" className="form-input" type="number" min={1} max={31} value={d.monthday} onChange={(e) => set({ monthday: Number(e.target.value) })} />
                </FormField>
              )}
              <FormField label={t('analytics.schedules.time', 'Time')} htmlFor="rs-time">
                <input id="rs-time" className="form-input" type="time" value={d.run_time} onChange={(e) => set({ run_time: e.target.value })} />
              </FormField>
            </FormRow>
            <FormRow single>
              <FormField label={t('analytics.schedules.recipients', 'Recipients')} htmlFor="rs-to" required hint={t('analytics.schedules.recipientsHint', 'Email addresses, separated by commas (up to 20).')}>
                <textarea id="rs-to" className="form-input" rows={2} value={d.recipients} onChange={(e) => set({ recipients: e.target.value })} placeholder="team@example.com, manager@example.com" />
              </FormField>
            </FormRow>
            <Toggle checked={d.enabled} onChange={(v) => set({ enabled: v })} label={t('analytics.schedules.enabledLabel', 'Send on schedule')} />
          </div>
        </Modal>
      )}
      {confirmDialog}
    </Card>
  );
}
