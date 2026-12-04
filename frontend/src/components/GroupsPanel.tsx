import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Save, Plus, Pencil, Archive, Shield, Phone, List, Group, ChevronDown, Users, History,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { fetchWithAuth, getUser } from '../auth';
import { raiseFor } from '../lib/api';
import {
  Dropdown, SearchInput, matches, prepareQuery, Alert, Page, Toolbar, EmptyState, Badge, Table, Modal, Loading,
  FormSection, FormRow, FormField, useConfirm,
} from './ui';

export interface OpDeskGroup {
  id: number;
  name: string;
  /** Current agent extensions (one group per agent). */
  agent_extensions: string[];
  queues: { extension: string; queue_name: string }[];
  /** Supervisors assigned to the group (set from the user form). */
  supervisors: { user_id: number; can_control: boolean }[];
  /** Agents still in another group too, carried over from before one group per agent. */
  conflicts: string[];
}

interface MembershipRow {
  group_id: number;
  group_name: string;
  from: string | null;
  to: string | null;
}

interface AgentOption {
  extension: string;
  name: string;
}

interface QueueOption {
  extension: string;
  queue_name: string;
}

interface UserOption {
  id: number;
  username: string;
  role: string;
}

export interface GroupsPanelProps {
  /** When set, open create form and pre-fill group name (e.g. from Users "Create new group" flow). */
  initialGroupName?: string;
  /** Called after applying initialGroupName so parent can clear the intent. */
  onConsumeIntent?: () => void;
  /** The Teams page's Users/Groups tab bar, from App. */
  tabs?: React.ReactNode;
}

const EMPTY_FORM = {
  name: '',
  agent_extensions: [] as string[],
  queue_extensions: [] as string[],
};

/** '1970-01-01 …' is "from the beginning" (carried over from before history was kept). */
function periodLabel(v: string | null, t: (k: string, d: string) => string): string {
  if (!v) return t('groups.history.now', 'now');
  if (v.startsWith('1970-01-01')) return t('groups.history.start', 'the start');
  return v.slice(0, 16);
}

export function GroupsPanel(props: GroupsPanelProps) {
  const { t } = useTranslation();
  const [confirm, confirmDialog] = useConfirm();
  const { initialGroupName, onConsumeIntent, tabs } = props;
  const currentUser = getUser();
  const isAdmin = currentUser?.role === 'admin';
  const [groups, setGroups] = useState<OpDeskGroup[]>([]);
  const [agents, setAgents] = useState<AgentOption[]>([]);
  const [queues, setQueues] = useState<QueueOption[]>([]);
  const [users, setUsers] = useState<UserOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [editingGroup, setEditingGroup] = useState<OpDeskGroup | null>(null);
  const [expandedGroupId, setExpandedGroupId] = useState<number | null>(null);
  /** The add/edit form is a Modal over the list, which is always the page. */
  const [formOpen, setFormOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [form, setForm] = useState(EMPTY_FORM);
  const [historyFor, setHistoryFor] = useState<{ ext: string; rows: MembershipRow[] } | null>(null);

  // Open create form with name pre-filled when arriving from Users "Create new group"
  useEffect(() => {
    if (initialGroupName === undefined || !onConsumeIntent) return;
    setFormOpen(true);
    setEditingGroup(null);
    setForm(prev => ({ ...prev, name: initialGroupName }));
    onConsumeIntent();
  }, [initialGroupName, onConsumeIntent]);

  // `keepMessage` for the refresh after a save/delete: clearing here wiped the
  // "Group created/updated" notice the instant it was set.
  const loadData = useCallback(async ({ keepMessage = false }: { keepMessage?: boolean } = {}) => {
    setLoading(true);
    if (!keepMessage) setMessage(null);
    try {
      const [groupsRes, agentsRes, queuesRes, usersRes] = await Promise.all([
        fetchWithAuth('/api/settings/groups'),
        fetchWithAuth('/api/settings/agents'),
        fetchWithAuth('/api/settings/queues'),
        fetchWithAuth('/api/settings/users'),
      ]);
      if (groupsRes.ok) {
        const d = await groupsRes.json();
        setGroups(d.groups || []);
      }
      if (agentsRes.ok) {
        const d = await agentsRes.json();
        setAgents(d.agents || []);
      }
      if (queuesRes.ok) {
        const d = await queuesRes.json();
        setQueues(d.queues || []);
      }
      if (usersRes.ok) {
        const d = await usersRes.json();
        setUsers((d.users || []).map((u: UserOption) => ({ id: u.id, username: u.username, role: u.role })));
      }
      if (!groupsRes.ok && groupsRes.status === 403) {
        setMessage({ type: 'error', text: t('groups.adminRequired') });
      }
    } catch (e) {
      console.error(e);
      setMessage({ type: 'error', text: t('groups.loadError') });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const resetForm = useCallback(() => {
    setEditingGroup(null);
    setForm(EMPTY_FORM);
    setFormOpen(false);
  }, []);

  const openCreate = () => {
    resetForm();
    setMessage(null);
    setFormOpen(true);
  };

  const startEdit = (g: OpDeskGroup) => {
    setMessage(null);
    setExpandedGroupId(null);
    setEditingGroup(g);
    setForm({
      name: g.name,
      agent_extensions: g.agent_extensions || [],
      queue_extensions: (g.queues || []).map(q => q.extension),
    });
    setFormOpen(true);
  };

  const handleCreateOrUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    setMessage(null);
    if (!form.name.trim()) {
      setMessage({ type: 'error', text: t('groups.groupNameRequired') });
      return;
    }
    try {
      if (editingGroup) {
        const res = await fetchWithAuth(`/api/settings/groups/${editingGroup.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: form.name,
            agent_extensions: form.agent_extensions,
            queue_extensions: form.queue_extensions,
          }),
        });
        if (!res.ok) await raiseFor(res);
        setMessage({ type: 'success', text: t('groups.groupUpdated') });
      } else {
        const res = await fetchWithAuth('/api/settings/groups', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: form.name.trim(),
            agent_extensions: form.agent_extensions,
            queue_extensions: form.queue_extensions,
          }),
        });
        if (!res.ok) await raiseFor(res);
        setMessage({ type: 'success', text: t('groups.groupCreated') });
      }
      resetForm();
      loadData({ keepMessage: true });
    } catch (err: unknown) {
      setMessage({ type: 'error', text: err instanceof Error ? err.message : t('common.requestFailed', 'Request failed') });
    }
  };

  const handleDelete = async (g: OpDeskGroup) => {
    const ok = await confirm({
      title: t('groups.archiveTitle', 'Archive group?'),
      message: t('groups.archiveConfirm', '"{{name}}" disappears from the lists and its queues and supervisors are unlinked now. Its call history stays.', { name: g.name }),
      confirmLabel: t('groups.archive', 'Archive'),
      cancelLabel: t('common.cancel', 'Cancel'),
    });
    if (!ok) return;
    setMessage(null);
    try {
      const res = await fetchWithAuth(`/api/settings/groups/${g.id}`, {
        method: 'DELETE',
      });
      if (!res.ok) await raiseFor(res);
      setMessage({ type: 'success', text: t('groups.groupArchived', 'Group archived') });
      resetForm();
      loadData({ keepMessage: true });
    } catch (err: unknown) {
      setMessage({ type: 'error', text: err instanceof Error ? err.message : t('common.deleteFailed', 'Delete failed') });
    }
  };

  /** Settle an agent in one group (null = no group), effective now. */
  const moveAgent = async (ext: string, groupId: number | null) => {
    setMessage(null);
    try {
      const res = await fetchWithAuth(`/api/settings/agent-membership/${encodeURIComponent(ext)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ group_id: groupId }),
      });
      if (!res.ok) await raiseFor(res);
      setMessage({ type: 'success', text: t('groups.agentMoved', 'Extension {{ext}} updated', { ext }) });
      loadData({ keepMessage: true });
    } catch (err: unknown) {
      setMessage({ type: 'error', text: err instanceof Error ? err.message : t('common.requestFailed', 'Request failed') });
    }
  };

  const openHistory = async (ext: string) => {
    try {
      const res = await fetchWithAuth(`/api/settings/agent-membership/${encodeURIComponent(ext)}/history`);
      if (!res.ok) await raiseFor(res);
      const d = await res.json();
      setHistoryFor({ ext, rows: d.history || [] });
    } catch (err: unknown) {
      setMessage({ type: 'error', text: err instanceof Error ? err.message : t('common.requestFailed', 'Request failed') });
    }
  };

  /** Each agent extension's current group(s). */
  const groupsOfAgent = useMemo(() => {
    const m = new Map<string, OpDeskGroup[]>();
    for (const g of groups) for (const ext of g.agent_extensions || []) m.set(ext, [...(m.get(ext) ?? []), g]);
    return m;
  }, [groups]);

  // Member labels are built once here and used by BOTH the filter and the row,
  // so searching can never disagree with what the expanded row lists.
  const agentLabelsFor = useCallback((g: OpDeskGroup) => (g.agent_extensions || []).map(ext => {
    const a = agents.find(x => x.extension === ext);
    return a ? `${a.extension}${a.name && a.name !== a.extension ? ` (${a.name})` : ''}`.trim() || ext : ext;
  }), [agents]);
  const queueLabelsFor = useCallback((g: OpDeskGroup) =>
    (g.queues || []).map(q => q.queue_name || q.extension), []);
  const userLabelsFor = useCallback((g: OpDeskGroup) =>
    (g.supervisors || []).map(s => {
      const name = users.find(x => x.id === s.user_id)?.username ?? String(s.user_id);
      return s.can_control ? name : `${name} · ${t('groups.viewOnly', 'view only')}`;
    }), [users, t]);

  // Above the early returns: hooks cannot live after one. Members are searchable
  // as well as the name — "which group has extension 1005" is the question this
  // screen exists to answer, and a name-only match cannot answer it.
  const filtered = useMemo(() => {
    const q = prepareQuery(search);
    if (!q) return groups;
    return groups.filter(g => matches(q,
      g.name,
      ...agentLabelsFor(g),
      ...queueLabelsFor(g),
      ...userLabelsFor(g),
    ));
  }, [groups, search, agentLabelsFor, queueLabelsFor, userLabelsFor]);

  if (!isAdmin) {
    return (
      <Page icon={Users} title={t('nav.teams', 'Teams')} tabs={tabs}>
        <EmptyState icon={Shield} title={t('groups.adminOnly')} />
      </Page>
    );
  }

  if (loading) {
    return (
      <Page icon={Users} title={t('nav.teams', 'Teams')} tabs={tabs}>
        <Loading label={t('groups.loading')} />
      </Page>
    );
  }

  // An agent already in another group is tagged with it: adding them here moves them.
  const agentOptions = agents.map(a => {
    const base = `${a.extension} ${a.name !== a.extension ? a.name : ''}`.trim() || a.extension;
    const elsewhere = (groupsOfAgent.get(a.extension) ?? []).filter(g => g.id !== editingGroup?.id).map(g => g.name);
    return { value: a.extension, label: elsewhere.length ? `${base} · ${t('groups.inGroup', 'in {{name}}', { name: elsewhere.join(', ') })}` : base };
  });
  const noGroup = agents.filter(a => !groupsOfAgent.has(a.extension));
  const conflicts = [...new Set(groups.flatMap(g => g.conflicts || []))];
  const movingIn = form.agent_extensions.filter(ext =>
    (groupsOfAgent.get(ext) ?? []).some(g => g.id !== editingGroup?.id));
  const queueOptions = queues.map(q => ({
    value: q.extension,
    label: `${q.extension} ${q.queue_name !== q.extension ? q.queue_name : ''}`.trim() || q.extension,
  }));

  const toggleExpanded = (id: number) => setExpandedGroupId(prev => (prev === id ? null : id));

  // Collapsed rows show a count per column; an expanded row lists every member
  // as a chip in the same column, so the detail lines up under its header.
  const memberCell = (expanded: boolean, summary: string, chips: React.ReactNode[]) => {
    if (!expanded) return <span className="u-fg-secondary">{summary}</span>;
    if (chips.length === 0) return <span className="u-fg-muted">{t('common.none')}</span>;
    return <div className="u-row u-wrap u-gap-1">{chips}</div>;
  };

  return (
    <Page
      icon={Users}
      title={t('nav.teams', 'Teams')}
      tabs={tabs}
      count={groups.length}
      actions={
        <button type="button" className="btn btn-primary" onClick={openCreate}>
          <Plus size={14} />
          {t('groups.addGroup')}
        </button>
      }
      toolbar={
        // Only when there is a list to narrow. A search box above an empty list
        // is a control that cannot do anything.
        groups.length > 0 ? (
          <Toolbar
            search={
              <SearchInput
                value={search}
                onChange={setSearch}
                label={t('groups.searchLabel', 'Search groups')}
                placeholder={t('groups.searchPlaceholder', 'Group, agent, queue, user…')}
                // Filters a list already in memory: nothing to coalesce, and no
                // deep link worth writing from an admin screen.
                debounceMs={0}
                urlSync={false}
              />
            }
          />
        ) : undefined
      }
    >
      {/* Messages land on the list once the Modal is closed; while it is open
          they belong to the form and show at the top of its body. */}
      {!formOpen && <Alert tone={message?.type === 'success' ? 'success' : 'error'}>{message?.text}</Alert>}

      {conflicts.length > 0 && (
        <Alert tone="warning" className="u-mb-4">
          <p className="u-mb-2">{t('groups.conflictsIntro', 'These agents are still in more than one group (from before one group per agent). Pick the group each one belongs to:')}</p>
          {conflicts.map(ext => (
            <div key={ext} className="u-row u-wrap u-gap-1 u-mb-1">
              <b className="u-mono">{ext}</b>
              {(groupsOfAgent.get(ext) ?? []).map(g => (
                <button key={g.id} type="button" className="btn btn-sm" onClick={() => moveAgent(ext, g.id)}>
                  {t('groups.keepIn', 'Keep in {{name}}', { name: g.name })}
                </button>
              ))}
            </div>
          ))}
        </Alert>
      )}

      <Table
        framed
        caption={t('groups.title')}
        rows={filtered}
        rowKey={g => g.id}
        empty={groups.length === 0
          ? <EmptyState icon={Group} title={t('groups.noGroups')} />
          : <EmptyState icon={Group} title={t('groups.noMatches', 'No groups match "{{query}}"', { query: search })} />}
        onRowClick={g => toggleExpanded(g.id)}
        columns={[
          {
            key: 'name', header: t('groups.groupName'), primary: true,
            cell: g => {
              const isExpanded = expandedGroupId === g.id;
              return (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  aria-expanded={isExpanded}
                  onClick={e => { e.stopPropagation(); toggleExpanded(g.id); }}
                >
                  <ChevronDown size={14} className={`gp-chevron${isExpanded ? ' is-open' : ''}`} aria-hidden />
                  {g.name}
                </button>
              );
            },
          },
          {
            key: 'agents', header: t('groups.membersLabel'),
            cell: g => memberCell(
              expandedGroupId === g.id,
              t('groups.membersCount', { count: g.agent_extensions?.length ?? 0 }),
              agentLabelsFor(g).map((label, i) => (
                <button key={i} type="button" className="btn btn-ghost btn-sm" title={t('groups.history.open', 'Group history')}
                        onClick={e => { e.stopPropagation(); openHistory(g.agent_extensions[i]); }}>
                  <Badge tone="primary">{label}</Badge>
                </button>
              )),
            ),
          },
          {
            key: 'queues', header: t('nav.queues'),
            cell: g => memberCell(
              expandedGroupId === g.id,
              t('groups.queuesCount', { count: g.queues?.length ?? 0 }),
              queueLabelsFor(g).map((label, i) => <Badge key={i} tone="purple" title={label}>{label}</Badge>),
            ),
          },
          {
            key: 'users', header: t('groups.supervisors'),
            cell: g => memberCell(
              expandedGroupId === g.id,
              t('groups.supervisorsCount', { count: g.supervisors?.length ?? 0 }),
              userLabelsFor(g).map((label, i) => <Badge key={i} title={label}>{label}</Badge>),
            ),
          },
          {
            key: 'actions', header: t('common.actions', 'Actions'), align: 'end',
            cell: g => (
              <div className="u-row u-justify-end u-gap-1">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm btn-icon"
                  onClick={e => { e.stopPropagation(); startEdit(g); }}
                  title={t('groups.editGroup')}
                  aria-label={t('groups.editGroup')}
                >
                  <Pencil size={14} />
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-danger btn-sm btn-icon"
                  onClick={e => { e.stopPropagation(); handleDelete(g); }}
                  // A group with agents cannot be archived: move them first.
                  disabled={(g.agent_extensions?.length ?? 0) > 0}
                  title={(g.agent_extensions?.length ?? 0) > 0
                    ? t('groups.archiveHasAgents', 'Move its agents to another group first')
                    : t('groups.archive', 'Archive')}
                  aria-label={t('groups.archive', 'Archive')}
                >
                  <Archive size={14} />
                </button>
              </div>
            ),
          },
        ]}
      />

      {noGroup.length > 0 && (
        <section className="u-mt-4" aria-label={t('groups.noGroup', 'No group')}>
          <h3 className="u-text-sm u-fg-muted u-mb-2">{t('groups.noGroupCount', 'No group ({{count}})', { count: noGroup.length })}</h3>
          <div className="u-row u-wrap u-gap-1">
            {noGroup.map(a => (
              <Badge key={a.extension} title={a.name}>{a.extension}{a.name && a.name !== a.extension ? ` ${a.name}` : ''}</Badge>
            ))}
          </div>
        </section>
      )}

      <Modal
        open={historyFor !== null}
        onClose={() => setHistoryFor(null)}
        title={t('groups.history.title', 'Group history of {{ext}}', { ext: historyFor?.ext ?? '' })}
        icon={<History size={16} />}
      >
        {historyFor && (historyFor.rows.length === 0
          ? <EmptyState icon={History} title={t('groups.history.none', 'Never in a group')} />
          : (
            <Table
              caption={t('groups.history.title', 'Group history of {{ext}}', { ext: historyFor.ext })}
              rows={historyFor.rows}
              rowKey={(r: MembershipRow) => `${r.group_id}-${r.from}`}
              columns={[
                { key: 'group', header: t('groups.groupName'), primary: true, cell: (r: MembershipRow) => r.group_name },
                { key: 'from', header: t('groups.history.from', 'From'), cell: (r: MembershipRow) => <span className="u-mono">{periodLabel(r.from, t)}</span> },
                { key: 'to', header: t('groups.history.to', 'To'), cell: (r: MembershipRow) => <span className="u-mono">{periodLabel(r.to, t)}</span> },
              ]}
            />
          ))}
      </Modal>

      <Modal
        open={formOpen}
        onClose={resetForm}
        title={editingGroup ? t('groups.editGroup') : t('groups.addNewGroup')}
        icon={editingGroup ? <Pencil size={16} /> : <Group size={16} />}
        width="xl"
        footer={
          <>
            <button type="button" className="btn" onClick={resetForm}>
              {t('common.cancel')}
            </button>
            <button type="submit" form="group-form" className="btn btn-primary">
              <Save size={14} />
              {editingGroup ? t('groups.updateGroup') : t('groups.addGroup')}
            </button>
          </>
        }
      >
        <form id="group-form" onSubmit={handleCreateOrUpdate}>
          <Alert tone={message?.type === 'success' ? 'success' : 'error'} className="u-mb-4">{message?.text}</Alert>
          <p className="u-text-sm u-fg-muted u-mb-4">{t('groups.description')}</p>
          <FormSection title={t('groups.groupSection')} first>
            <FormRow>
              <FormField label={t('groups.groupName')} htmlFor="gp-group-name" required>
                <input
                  id="gp-group-name"
                  type="text"
                  className="form-input"
                  value={form.name}
                  onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
                  placeholder={t('groups.namePlaceholder')}
                />
              </FormField>
            </FormRow>
          </FormSection>

          <FormSection title={t('groups.membersLabel')}>
            <FormRow single>
              <FormField label={t('groups.members')} hint={t('groups.membersHint')}>
                <Dropdown multiple size="md"
                  icon={Phone}
                  options={agentOptions}
                  value={form.agent_extensions}
                  onChange={agent_extensions => setForm(f => ({ ...f, agent_extensions }))}
                  placeholder={t('groups.selectMembers')}
                  emptyMessage={t('groups.noAgents')}
                  ariaLabel={t('groups.members')}
                />
              </FormField>
            </FormRow>
            {movingIn.length > 0 && (
              <Alert tone="warning" className="u-mb-2">
                {t('groups.movingIn', 'Saving moves {{list}} out of their current group, from now on. Their past calls stay with that group.', { list: movingIn.join(', ') })}
              </Alert>
            )}
            <FormRow single>
              <FormField label={t('groups.queues')} hint={t('groups.queuesHint')}>
                <Dropdown multiple size="md"
                  icon={List}
                  options={queueOptions}
                  value={form.queue_extensions}
                  onChange={queue_extensions => setForm(f => ({ ...f, queue_extensions }))}
                  placeholder={t('groups.selectQueues')}
                  emptyMessage={t('groups.noQueues')}
                  ariaLabel={t('groups.queues')}
                />
              </FormField>
            </FormRow>
          </FormSection>

          {editingGroup && (
            <FormSection title={t('groups.supervisors')}>
              <p className="u-text-sm u-fg-muted">
                {userLabelsFor(editingGroup).join(', ') || t('common.none')}
                {' · '}
                {t('groups.supervisorsFromUsers', 'Supervisors are assigned from their user (Users → Edit).')}
              </p>
            </FormSection>
          )}
        </form>
      </Modal>
      {confirmDialog}
    </Page>
  );
}
