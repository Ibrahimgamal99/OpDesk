import { useTranslation } from 'react-i18next';
import { BarChart, Bar, XAxis, YAxis, Tooltip as ChartTooltip, CartesianGrid, ResponsiveContainer } from 'recharts';
import { Clock, Headset, PhoneCall, PhoneIncoming, PhoneMissed, PhoneOutgoing, TrendingUp, UserCheck } from 'lucide-react';
import type { DateRange } from './analyticsUtils';
import {
  addDays, analyticsGet, buildDateParams, fmtPct, fmtSecs, perPersonRateVerdict, rangeLabel, useAnalyticsFetch,
} from './analyticsUtils';
import { StatCard, StatRow, VERDICT_TONE, type StatCardProps } from './FigureCards';
import { Alert, Card, Loading } from './ui';
import { ChartOrTable, seriesColumns } from './ChartOrTable';
import { AgentCallsView } from './AgentCallsModal';

interface MyRow {
  agent_extension: string;
  total_calls: number;
  answered_calls: number;
  inbound_calls: number;
  outbound_calls: number;
  aht_secs: number | null;
  talk_secs?: number | null;
  answer_rate?: number | null;
  sla_contribution_pct: number | null;
  missed_calls?: number;
  missed_while_busy?: number;
  missed_short?: number;
  daily_trend: number[];
}

/**
 * My Performance: an agent's own figures for the period (their Agent Performance row), the
 * last seven days, and their calls. Read from /api/analytics/my-performance and my-calls,
 * which only ever answer for the signed-in user's extension.
 */
export function AnalyticsMyPerformance({ dateRange }: { dateRange: DateRange }) {
  const { t } = useTranslation();
  const { data, loading, error } = useAnalyticsFetch(
    () => analyticsGet<{ extension: string; row: MyRow | null }>(
      `/api/analytics/my-performance?${buildDateParams(dateRange.from, dateRange.to)}`,
    ),
    [dateRange],
  );

  if (loading && !data) return <Loading size="sm" label={t('analytics.loading')} />;
  if (error || !data) return <Alert>{t('analytics.error')}</Alert>;

  const r = data.row;
  const period = rangeLabel(dateRange);
  const missed = r?.missed_calls ?? 0;
  const notRated = (r?.missed_while_busy ?? 0) + (r?.missed_short ?? 0);
  const cards: StatCardProps[] = [
    { icon: <PhoneCall size={16} />, label: t('metrics.totalCalls'), value: (r?.total_calls ?? 0).toLocaleString(),
      desc: t('analytics.my.split', { defaultValue: '{{in}} in · {{out}} out', in: r?.inbound_calls ?? 0, out: r?.outbound_calls ?? 0 }) },
    { icon: <Headset size={16} />, label: t('metrics.answered'), value: (r?.answered_calls ?? 0).toLocaleString() },
    { icon: <PhoneMissed size={16} />, label: t('analytics.agents.missed', 'Missed'), value: missed.toLocaleString(),
      desc: notRated
        ? t('analytics.my.notRated', { defaultValue: '{{n}} not counted in your answer rate (on another call or a short ring)', n: notRated })
        : undefined },
    { icon: <UserCheck size={16} />, label: t('metrics.answerRate'), value: fmtPct(r?.answer_rate ?? null),
      tone: VERDICT_TONE[perPersonRateVerdict(r?.answer_rate ?? null)] },
    { icon: <Clock size={16} />, label: t('metrics.aht'), value: fmtSecs(r?.aht_secs ?? null) },
    { icon: <PhoneIncoming size={16} />, label: t('metrics.talkTime'), value: fmtSecs(r?.talk_secs ?? null) },
    ...(r?.sla_contribution_pct !== null && r?.sla_contribution_pct !== undefined
      ? [{ icon: <PhoneOutgoing size={16} />, label: t('analytics.agents.slaContrib'), value: fmtPct(r.sla_contribution_pct) }]
      : []),
  ];
  // daily_trend is the seven days ending on the period's last day.
  const trend = (r?.daily_trend ?? []).map((n, i, all) => ({ date: addDays(dateRange.to, i - (all.length - 1)).slice(5), answered: n }));
  const axisTick = { fontSize: 11, fill: 'var(--text-muted)' };

  return (
    <div className="u-col u-gap-4">
      <StatRow>{cards.map((c) => <StatCard key={c.label} {...c} />)}</StatRow>
      {trend.length > 0 && (
        <Card icon={TrendingUp} title={t('analytics.my.trend', 'Answered calls, last 7 days')}>
          <ChartOrTable
            id="my.trend"
            label={t('analytics.my.trend', 'Answered calls, last 7 days')}
            chart={
              <div className="an-chart-wrap" dir="ltr">
                <ResponsiveContainer width="100%" height={180}>
                  <BarChart data={trend} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                    <CartesianGrid stroke="var(--border-subtle)" strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="date" tick={axisTick} axisLine={false} tickLine={false} />
                    <YAxis tick={axisTick} width={32} axisLine={false} tickLine={false} allowDecimals={false} />
                    <ChartTooltip cursor={{ fill: 'var(--bg-tertiary)' }} />
                    <Bar dataKey="answered" name={t('metrics.answered')} fill="var(--chart-inbound)" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            }
            rows={trend}
            rowKey={(x) => x.date}
            columns={seriesColumns<(typeof trend)[number]>({ key: 'date', header: t('fields.date', 'Date') },
              [{ key: 'answered', header: t('metrics.answered'), value: (x) => x.answered }])}
          />
        </Card>
      )}
      <Card icon={PhoneCall} title={t('analytics.my.calls', 'My calls')} description={period}>
        <AgentCallsView agent={data.extension} dateRange={dateRange} mine />
      </Card>
    </div>
  );
}
