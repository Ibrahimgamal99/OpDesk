import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { BarChart3, LayoutDashboard, Users, ListFilter, Layers, SlidersHorizontal, UserCheck } from 'lucide-react';
import { Page, Tabs } from './ui';
import '../styles/analytics.css';
import { AnalyticsOverview } from './AnalyticsOverview';
import { AnalyticsQueues } from './AnalyticsQueues';
import { AnalyticsAgents } from './AnalyticsAgents';
import { AdherenceTypeFilterDropdown, AnalyticsAdherence, type AdherenceTypeFilter } from './AnalyticsAdherence';
import { AnalyticsDrilldown, type ExploreFilter } from './AnalyticsDrilldown';
import { PageRange } from './PageRange';
import { LayoutCustomizer } from './LayoutCustomizer';
import type { LayoutPage } from '../lib/analyticsLayout';
import { AnalyticsMyPerformance } from './AnalyticsMyPerformance';
import { getUser } from '../auth';
import { type DateRange } from './analyticsUtils';

export type { DateRange };
export type AnalyticsTab = 'overview' | 'queues' | 'agents' | 'adherence' | 'drilldown';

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
  const [tab, setTab] = useState<AnalyticsTab>('overview');
  const [adherenceType, setAdherenceType] = useState<AdherenceTypeFilter>('all');
  // A clicked figure opens the drilldown on the calls behind it; the counter remounts the
  // drilldown so each click starts from that figure's filters.
  const [customizing, setCustomizing] = useState<LayoutPage | null>(null);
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
    };
    const from = q.get('date_from');
    const to = q.get('date_to');
    if (from && to && /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to)) onDateRangeChange({ from, to });
    setExplore((e) => ({ filter, n: e.n + 1 }));
    setTab('drilldown');
    navigate('/analytics', { replace: true });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.search]);

  const tabs = [
    { key: 'overview',  label: t('analytics.nav.overview'),  icon: <LayoutDashboard size={14} /> },
    { key: 'queues',    label: t('analytics.nav.queues'),    icon: <Layers size={14} /> },
    { key: 'agents',    label: t('analytics.nav.agents'),    icon: <Users size={14} /> },
    { key: 'adherence', label: t('analytics.nav.adherence'), icon: <UserCheck size={14} /> },
    { key: 'drilldown', label: t('analytics.nav.drilldown'), icon: <ListFilter size={14} /> },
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
          {(tab === 'overview' || tab === 'queues' || tab === 'agents') && (
            <button type="button" className="btn btn-sm" onClick={() => setCustomizing(tab)}
                    title={t('analytics.layout.title', 'Customize this page')}>
              <SlidersHorizontal size={14} />
              {t('analytics.layout.button', 'Customize')}
            </button>
          )}
          <PageRange value={dateRange} onChange={onDateRangeChange} />
        </>
      }
      tabs={<Tabs tabs={tabs} active={tab} onChange={(k) => setTab(k as AnalyticsTab)} ariaLabel={t('nav.analytics')} />}
    >
      {tab === 'overview'  && <AnalyticsOverview  dateRange={dateRange} />}
      {tab === 'queues'    && <AnalyticsQueues    dateRange={dateRange} />}
      {tab === 'agents'    && <AnalyticsAgents    dateRange={dateRange} />}
      {tab === 'adherence' && <AnalyticsAdherence dateRange={dateRange} typeFilter={adherenceType} />}
      {tab === 'drilldown' && <AnalyticsDrilldown key={explore.n} dateRange={dateRange} initial={explore.filter} />}
      {customizing && <LayoutCustomizer page={customizing} onClose={() => setCustomizing(null)} />}
    </Page>
  );
}
