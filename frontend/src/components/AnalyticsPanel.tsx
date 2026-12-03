import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Activity, AudioLines, BarChart3, CalendarClock, Clock, LayoutDashboard, Users, ListFilter, Layers, PhoneIncoming, UserCheck } from 'lucide-react';
import { Page, Tabs } from './ui';
import '../styles/analytics.css';
import { AnalyticsOverview } from './AnalyticsOverview';
import { AnalyticsQueues } from './AnalyticsQueues';
import { AnalyticsPeople } from './AnalyticsPeople';
import { AnalyticsPerson } from './AnalyticsPerson';
import { AnalyticsTraffic } from './AnalyticsTraffic';
import { AnalyticsCallers } from './AnalyticsCallers';
import { AnalyticsQuality } from './AnalyticsQuality';
import { AnalyticsActivity } from './AnalyticsActivity';
import { AnalyticsSchedules } from './AnalyticsSchedules';
import { AdherenceTypeFilterDropdown, AnalyticsAdherence, type AdherenceTypeFilter } from './AnalyticsAdherence';
import { AnalyticsDrilldown, type ExploreFilter } from './AnalyticsDrilldown';
import { PageRange } from './PageRange';
import { AnalyticsMyPerformance } from './AnalyticsMyPerformance';
import { getUser } from '../auth';
import { type DateRange } from './analyticsUtils';

export type { DateRange };
export type AnalyticsTab =
  | 'overview' | 'traffic' | 'queues' | 'people' | 'activity' | 'adherence' | 'callers' | 'quality' | 'drilldown' | 'reports';
const TABS: readonly AnalyticsTab[] = ['overview', 'traffic', 'queues', 'people', 'activity', 'adherence', 'callers', 'quality', 'drilldown', 'reports'];

interface AnalyticsPanelProps {
  dateRange: DateRange;
  onDateRangeChange: (r: DateRange) => void;
}

export function AnalyticsPanel({ dateRange, onDateRangeChange }: AnalyticsPanelProps) {
  const { t } = useTranslation();
  // An agent has no team analytics: the page is their own figures.
  if (getUser()?.role === 'agent') {
    return (
      <Page
        icon={BarChart3}
        title={t('nav.myPerformance', 'My Performance')}
        className="an-panel"
        bodyClassName="an-tab-content"
        scope={<PageRange value={dateRange} onChange={onDateRangeChange} />}
      >
        <AnalyticsMyPerformance dateRange={dateRange} />
      </Page>
    );
  }
  return <TeamAnalytics dateRange={dateRange} onDateRangeChange={onDateRangeChange} />;
}

function TeamAnalytics({ dateRange, onDateRangeChange }: AnalyticsPanelProps) {
  const { t } = useTranslation();
  const [tab, setTabState] = useState<AnalyticsTab>(() => {
    const asked = new URLSearchParams(window.location.search).get('tab') as AnalyticsTab | null;
    return asked && TABS.includes(asked) ? asked : 'overview';
  });
  // One person's page, opened from People or Activity; any tab change closes it.
  const [person, setPerson] = useState<string | null>(null);
  const setTab = (k: AnalyticsTab) => { setPerson(null); setTabState(k); };
  const [adherenceType, setAdherenceType] = useState<AdherenceTypeFilter>('all');
  // A clicked figure opens the drilldown on the calls behind it; the counter remounts the
  // drilldown so each click starts from that figure's filters.
  const [explore, setExplore] = useState<{ filter: ExploreFilter; n: number }>({ filter: {}, n: 0 });
  // A figure anywhere in the app links here (lib/callExplore): /analytics?tab=drilldown&status=..
  // opens the drilldown on those calls, in the figure's own period when it names one. The
  // link is read once and cleared, so a reload or the back button does not reapply it.
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    if (q.get('tab') !== 'drilldown') return;
    const filter: ExploreFilter = {
      disposition: q.get('status') ?? undefined,
      direction: q.get('direction') ?? undefined,
      queue: q.get('queue') ?? undefined,
      agent: q.get('agent') ?? undefined,
      app: q.get('app') ?? undefined,
      number: q.get('number') ?? undefined,
      did: q.get('did') ?? undefined,
      hour: q.get('hour') ?? undefined,
      dow: q.get('dow') ?? undefined,
      tod_from: q.get('tod_from') ?? undefined,
      tod_to: q.get('tod_to') ?? undefined,
    };
    const from = q.get('date_from');
    const to = q.get('date_to');
    if (from && to && /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to)) onDateRangeChange({ from, to });
    setExplore((e) => ({ filter, n: e.n + 1 }));
    setTab('drilldown');
    navigate('/analytics', { replace: true });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.search]);

  // Calls first (what happened to them), then people, then the explorer and the schedules.
  const tabs = [
    { key: 'overview',  label: t('analytics.nav.overview'),  icon: <LayoutDashboard size={14} /> },
    { key: 'traffic',   label: t('analytics.nav.traffic', 'Traffic'), icon: <Clock size={14} /> },
    { key: 'queues',    label: t('analytics.nav.queues'),    icon: <Layers size={14} /> },
    { key: 'callers',   label: t('analytics.nav.callers', 'Callers & lines'), icon: <PhoneIncoming size={14} /> },
    { key: 'quality',   label: t('analytics.nav.quality', 'Call quality'), icon: <AudioLines size={14} /> },
    { key: 'people',    label: t('analytics.nav.people', 'People'), icon: <Users size={14} /> },
    { key: 'activity',  label: t('analytics.nav.activity', 'Activity'), icon: <Activity size={14} /> },
    { key: 'adherence', label: t('analytics.nav.adherence'), icon: <UserCheck size={14} /> },
    { key: 'drilldown', label: t('analytics.nav.drilldown'), icon: <ListFilter size={14} /> },
    { key: 'reports',   label: t('analytics.nav.reports', 'Reports'), icon: <CalendarClock size={14} /> },
  ];

  return (
    <Page
      icon={BarChart3}
      title={t('nav.analytics')}
      className="an-panel"
      bodyClassName="an-tab-content"
      // The range is scope, not a filter: it is the question this page answers,
      // so it sits with the page's identity in the header.
      scope={
        <>
          {tab === 'adherence' && <AdherenceTypeFilterDropdown value={adherenceType} onChange={setAdherenceType} />}
          <PageRange value={dateRange} onChange={onDateRangeChange} />
        </>
      }
      tabs={<Tabs tabs={tabs} active={tab} onChange={(k) => setTab(k as AnalyticsTab)} ariaLabel={t('nav.analytics')} />}
    >
      {person ? <AnalyticsPerson key={person} ext={person} dateRange={dateRange} onBack={() => setPerson(null)} /> : (
        <>
          {tab === 'overview'  && <AnalyticsOverview  dateRange={dateRange} />}
          {tab === 'traffic'   && <AnalyticsTraffic   dateRange={dateRange} />}
          {tab === 'queues'    && <AnalyticsQueues    dateRange={dateRange} />}
          {tab === 'callers'   && <AnalyticsCallers   dateRange={dateRange} />}
          {tab === 'quality'   && <AnalyticsQuality   dateRange={dateRange} />}
          {tab === 'people'    && <AnalyticsPeople    dateRange={dateRange} onOpenPerson={setPerson} />}
          {tab === 'activity'  && <AnalyticsActivity  dateRange={dateRange} onOpenPerson={setPerson} />}
          {tab === 'adherence' && <AnalyticsAdherence dateRange={dateRange} typeFilter={adherenceType} />}
          {tab === 'drilldown' && <AnalyticsDrilldown key={explore.n} dateRange={dateRange} initial={explore.filter} />}
          {tab === 'reports'   && <AnalyticsSchedules />}
        </>
      )}
    </Page>
  );
}
