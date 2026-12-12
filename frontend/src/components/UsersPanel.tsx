import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Save, Users, UserPlus, Pencil, Trash2, Shield, Plus, Phone, Eye, EyeOff, Radio, QrCode, Smartphone, Wand2, KeyRound, List,
} from 'lucide-react';
import { MobileSetupQR } from './MobileSetupQR';
import { generateSipPassword } from './ChangePasswordModal';
import { useTranslation } from 'react-i18next';
import { fetchWithAuth, getUser } from '../auth';
import type { PendingUserFormSnapshot } from '../App';
import { ApiError, raiseFor } from '../lib/api';
import {
  Dropdown, SearchInput, matches, prepareQuery, Alert, Page, Toolbar, EmptyState, Badge, Table, Modal, Loading,
  FormSection, FormRow, FormField, Toggle, Checkbox, useConfirm,
} from './ui';
import type { BadgeTone } from './ui';

export interface OpDeskUser {
  id: number;
  username: string;
  extension?: string | null;
  name?: string | null;
  role: string;
  is_active: number | boolean;
  /** Monitor modes (listen, whisper, barge). The API sends only this list; there is no
   *  single `monitor_mode` field. Agents carry an empty list. */
  monitor_modes?: string[];
  /** An agent's group (their extension's; more than one = carried over, to settle on the Groups tab). */
  group_ids?: number[];
  /** A supervisor's assignments. */
  grants?: Grant[];
}

/** One supervisor assignment: a group, a queue or a single extension; view only without can_control. */
export interface Grant {
  type: 'group' | 'queue' | 'extension';
  key: string;
  can_control: boolean;
}

interface QueueOption {
  extension: string;
  queue_name: string;
}

interface GroupOption {
  id: number;
  name: string;
}

interface AgentOption {
  extension: string;
  name: string;
}

type Role = 'admin' | 'supervisor' | 'agent';

export interface UsersPanelProps {
  /** Restored form when returning from Groups tab (create new group flow). */
  pendingUserForm?: PendingUserFormSnapshot | null;
  onClearPendingUserForm?: () => void;
  /** Open Groups tab with create form; pass current form snapshot and optional group name to pre-fill. */
  onOpenCreateGroup?: (formSnapshot: PendingUserFormSnapshot, prefillGroupName?: string) => void;
  /** The Teams page's Users/Groups tab bar, from App. */
  tabs?: React.ReactNode;
}

const ROLE_TONE: Record<string, BadgeTone> = {
  admin: 'purple',
  supervisor: 'primary',
  agent: 'success',
};

// The server's SIP secret rule (api/shared.ts), checked before the user is saved so a bad
// SIP password never leaves a half-applied save behind.
const SIP_SECRET_RE = /^[A-Za-z0-9!#$%*+\-.=?@^_~]{8,64}$/;
const isValidSipSecret = (pw: string) => SIP_SECRET_RE.test(pw) && /[A-Za-z]/.test(pw) && /\d/.test(pw);

const EMPTY_FORM = {
  username: '',
  /** The OpDesk sign-in password. Never the SIP secret: that is `sipPassword`. */
  password: '',
  /** A new SIP secret for the linked extension; '' keeps the one it has. */
  sipPassword: '',
  /**
   * Off by default (the two passwords are separate). On: the sign-in password is set to the
   * extension's SIP password at save time -- the new one typed below, else its current one.
   */
  useSipPassword: false,
  name: '',
  extension: '',
  role: 'supervisor' as Role,
  monitor_modes: ['listen'] as string[],
  /** A supervisor's assignments: groups, queues, single extensions (ids / extensions). */
  group_ids: [] as string[],
  queue_keys: [] as string[],
  ext_keys: [] as string[],
  /** Assignments that are view only, as `type:key` (the rest may be controlled). */
  view_only: [] as string[],
  /** An agent's team: a group id, '' = no group. */
  group_id: '',
  /**
   * WebRTC on the extension. null until the extension's credentials say (or when they could
   * not be read): the toggle is hidden and nothing is saved, so saving before the answer
   * arrives can never switch a working softphone off.
   */
  webrtc: null as boolean | null,
  /**
   * PJSIP max_contacts > 1: the browser and the phone may hold a registration at the same
   * time. null until the extension's credentials say (or when the PBX could not be read):
   * the toggle is then hidden and nothing is saved, so an outage never writes a wrong value.
   */
  multiDevice: null as boolean | null,
  /** The PBX values the toggles were loaded with: a save writes only what changed. */
  loaded: { webrtc: null as boolean | null, multiDevice: null as boolean | null },
};

/** The form's multi-device state from a credentials answer's max_contacts. */
const multiDeviceOf = (maxContacts: unknown): boolean | null =>
  typeof maxContacts === 'number' ? maxContacts > 1 : null;

export function UsersPanel(props: UsersPanelProps = {}) {
  const { t } = useTranslation();
  const [confirm, confirmDialog] = useConfirm();
  const { pendingUserForm = null, onClearPendingUserForm, onOpenCreateGroup, tabs } = props;
  const currentUser = getUser();
  const isAdmin = currentUser?.role === 'admin';
  // A supervisor sees their team's agents, read-only: only an admin adds or changes users.
  const isSupervisor = currentUser?.role === 'supervisor';
  const [users, setUsers] = useState<OpDeskUser[]>([]);
  const [groups, setGroups] = useState<GroupOption[]>([]);
  const [agents, setAgents] = useState<AgentOption[]>([]);
  const [queues, setQueues] = useState<QueueOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [editingUser, setEditingUser] = useState<OpDeskUser | null>(null);
  /** The add/edit form is a Modal over the list, which is always the page. */
  const [formOpen, setFormOpen] = useState(false);
  const [qrUser, setQrUser] = useState<OpDeskUser | null>(null);
  const [expandedAccessUserId, setExpandedAccessUserId] = useState<number | null>(null);
  const [search, setSearch] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [newGroupNameForCreate, setNewGroupNameForCreate] = useState('');
  const [form, setForm] = useState(EMPTY_FORM);

  /**
   * Load the extension's PBX state into the form. An answer for an extension the form has
   * since moved off is dropped. `prefill` also fills username/name (a new user). The SIP
   * secret is never copied into the sign-in password: the two are separate.
   */
  const loadExtensionState = useCallback(async (ext: string, prefill: boolean) => {
    try {
      const res = await fetchWithAuth(`/api/settings/extensions/${ext}/credentials`);
      if (!res.ok) return;
      const data = await res.json();
      const webrtc = data.webrtc === 'yes';
      const multiDevice = multiDeviceOf(data.max_contacts);
      setForm(f => (f.extension !== ext ? f : {
        ...f,
        ...(prefill ? { username: data.username || ext, name: data.name || f.name } : {}),
        webrtc,
        multiDevice,
        loaded: { webrtc, multiDevice },
      }));
    } catch { /* ignore: the toggles stay hidden */ }
  }, []);

  const handleExtensionSelect = useCallback(async (ext: string) => {
    // A SIP password typed for the previous extension is not carried to another one.
    setForm(f => ({ ...f, extension: ext, sipPassword: '', webrtc: null, multiDevice: null, loaded: { webrtc: null, multiDevice: null } }));
    if (!ext) return;
    await loadExtensionState(ext, !editingUser);
  }, [editingUser, loadExtensionState]);

  // Restore user form when returning from Groups tab (create new group flow)
  useEffect(() => {
    if (!pendingUserForm || !onClearPendingUserForm) return;
    setForm({
      username: pendingUserForm.username,
      password: pendingUserForm.password,
      sipPassword: pendingUserForm.sipPassword ?? '',
      useSipPassword: false,
      name: pendingUserForm.name,
      extension: pendingUserForm.extension,
      role: pendingUserForm.role,
      monitor_modes: pendingUserForm.monitor_modes,
      group_ids: pendingUserForm.group_ids,
      queue_keys: pendingUserForm.queue_keys ?? [],
      ext_keys: pendingUserForm.ext_keys ?? [],
      view_only: pendingUserForm.view_only ?? [],
      group_id: pendingUserForm.group_id ?? '',
      webrtc: null,
      multiDevice: null,
      loaded: { webrtc: null, multiDevice: null },
    });
    if (pendingUserForm.extension) void loadExtensionState(pendingUserForm.extension, false);
    setFormOpen(true);
    onClearPendingUserForm();
  }, [pendingUserForm, onClearPendingUserForm, loadExtensionState]);

  // `keepMessage` for the refresh after a save/delete: clearing here wiped the
  // "User created/deleted" notice the instant it was set.
  const loadData = useCallback(async ({ keepMessage = false }: { keepMessage?: boolean } = {}) => {
    setLoading(true);
    if (!keepMessage) setMessage(null);
    try {
      const [usersRes, groupsRes, agentsRes, queuesRes] = await Promise.all([
        fetchWithAuth('/api/settings/users'),
        isSupervisor ? null : fetchWithAuth('/api/settings/groups'),
        isSupervisor ? null : fetchWithAuth('/api/settings/agents'),
        isSupervisor ? null : fetchWithAuth('/api/settings/queues'),
      ]);
      if (usersRes.ok) {
        const d = await usersRes.json();
        setUsers(d.users || []);
      }
      if (groupsRes?.ok) {
        const d = await groupsRes.json();
        setGroups((d.groups || []).map((g: { id: number; name: string }) => ({ id: g.id, name: g.name })));
      }
      if (agentsRes?.ok) {
        const d = await agentsRes.json();
        setAgents(d.agents || []);
      }
      if (queuesRes?.ok) {
        const d = await queuesRes.json();
        setQueues(d.queues || []);
      }
      if (!usersRes.ok && usersRes.status === 403) {
        setMessage({ type: 'error', text: t('users.adminRequired') });
      }
    } catch (e) {
      console.error(e);
      setMessage({ type: 'error', text: t('users.loadError') });
    } finally {
      setLoading(false);
    }
  }, [isSupervisor]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const resetForm = useCallback(() => {
    setEditingUser(null);
    setShowPassword(false);
    setForm(EMPTY_FORM);
    setFormOpen(false);
  }, []);

  const openCreate = () => {
    resetForm();
    setMessage(null);
    setFormOpen(true);
  };

  const startEdit = (u: OpDeskUser) => {
    setMessage(null);
    setEditingUser(u);
    setShowPassword(false);
    // An empty list (agents, or a supervisor saved before modes existed) opens on the
    // default the server applies: everything for an admin, Listen otherwise.
    let modes = (u.monitor_modes || []).filter(m => m === 'listen' || m === 'whisper' || m === 'barge');
    if (!modes.length) modes = u.role === 'admin' ? ['listen', 'whisper', 'barge'] : ['listen'];
    setForm({
      username: u.username,
      password: '',
      sipPassword: '',
      useSipPassword: false,
      name: u.name || '',
      extension: u.extension || '',
      role: (u.role as Role) || 'supervisor',
      monitor_modes: [...modes],
      group_ids: (u.grants || []).filter(g => g.type === 'group').map(g => g.key),
      queue_keys: (u.grants || []).filter(g => g.type === 'queue').map(g => g.key),
      ext_keys: (u.grants || []).filter(g => g.type === 'extension').map(g => g.key),
      view_only: (u.grants || []).filter(g => !g.can_control).map(g => `${g.type}:${g.key}`),
      group_id: u.role === 'agent' && u.group_ids?.length === 1 ? String(u.group_ids[0]) : '',
      webrtc: null,
      multiDevice: null,
      loaded: { webrtc: null, multiDevice: null },
    });
    setFormOpen(true);
    if (u.extension) void loadExtensionState(u.extension, false);
  };

  /** The form's assignments as the API takes them. */
  const formGrants = (): Grant[] => [
    ...form.group_ids.map(key => ({ type: 'group' as const, key })),
    ...form.queue_keys.map(key => ({ type: 'queue' as const, key })),
    ...form.ext_keys.map(key => ({ type: 'extension' as const, key })),
  ].map(g => ({ ...g, can_control: !form.view_only.includes(`${g.type}:${g.key}`) }));

  /**
   * A supervisor's assignments, or an agent's team. An agent's team is sent only when it
   * changed: a save never moves anyone by accident (a move is dated, now).
   */
  const scopeBody = (): Record<string, unknown> => {
    if (form.role === 'supervisor') return { grants: formGrants() };
    if (form.role !== 'agent' || !form.extension) return {};
    const before = editingUser?.role === 'agent' && editingUser.group_ids?.length === 1 ? String(editingUser.group_ids[0]) : '';
    const unchanged = editingUser && form.group_id === before && (editingUser.group_ids?.length ?? 0) <= 1
      && form.extension === (editingUser.extension || '');
    if (unchanged || (!editingUser && !form.group_id)) return {};
    return { group_id: form.group_id ? Number(form.group_id) : null };
  };

  const handleCreateOrUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    setMessage(null);
    if (!form.username.trim()) {
      setMessage({ type: 'error', text: t('users.usernameRequired') });
      return;
    }
    const useSip = form.useSipPassword && !!form.extension && isAdmin;
    if (!editingUser && !form.password && !useSip) {
      setMessage({ type: 'error', text: t('users.passwordRequired') });
      return;
    }
    if (form.extension && form.sipPassword && !isValidSipSecret(form.sipPassword)) {
      setMessage({ type: 'error', text: t('users.sipPasswordRule', 'The SIP password needs 8 to 64 characters, with letters and digits, and no spaces or quotes.') });
      return;
    }
    // The server answers user.pbx.apply_incomplete when the user WAS saved but the PBX did not
    // take all of it: carry on as saved (the steps below still apply) and show its message.
    let pbxWarning: string | null = null;
    const checkSave = async (res: Response) => {
      if (res.ok) return;
      try {
        await raiseFor(res);
      } catch (e) {
        if (e instanceof ApiError && e.code === 'user.pbx.apply_incomplete') pbxWarning = e.message;
        else throw e;
      }
    };
    // "Same as the SIP password": the new SIP password typed here, else the extension's current one.
    let loginPassword = form.password;
    if (useSip) {
      let sip = form.sipPassword;
      if (!sip) {
        try {
          const res = await fetchWithAuth(`/api/settings/extensions/${form.extension}/credentials`);
          if (res.ok) sip = String((await res.json()).password || '');
        } catch { /* reported below */ }
      }
      if (!sip) {
        setMessage({ type: 'error', text: t('users.sipPasswordUnreadable', "Could not read the extension's SIP password. Type a sign-in password, or set a new SIP password.") });
        return;
      }
      if (Array.from(sip).length < 8) {
        setMessage({ type: 'error', text: t('users.sipPasswordTooShort', 'The SIP password is shorter than 8 characters, too short to sign in with. Set a new SIP password, or type a sign-in password.') });
        return;
      }
      loginPassword = sip;
    }
    try {
      let saved: string;
      if (editingUser) {
        const res = await fetchWithAuth(`/api/settings/users/${editingUser.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            // Sent only when changed; the server refuses a name another user holds (409).
            username: form.username.trim() !== editingUser.username ? form.username.trim() : undefined,
            // '' clears the display name (null would mean "leave it").
            name: form.name.trim(),
            extension: form.extension,
            role: form.role,
            monitor_modes: form.role === 'agent' ? [] : form.role === 'admin' ? ['listen', 'whisper', 'barge'] : form.monitor_modes,
            password: loginPassword || undefined,
            ...scopeBody(),
          }),
        });
        await checkSave(res);
        saved = t('users.userUpdated');
      } else {
        const res = await fetchWithAuth('/api/settings/users', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username: form.username.trim(),
            password: loginPassword,
            name: form.name || null,
            extension: form.extension || null,
            role: form.role,
            monitor_modes: form.role === 'agent' ? [] : form.role === 'admin' ? ['listen', 'whisper', 'barge'] : (form.monitor_modes.length ? form.monitor_modes : ['listen']),
            ...scopeBody(),
          }),
        });
        await checkSave(res);
        saved = t('users.userCreated');
      }
      // A new SIP secret for the linked extension, on its own: the sign-in password above
      // never touches it. Every phone on the extension signs in again with the new one.
      let sipFailed = false;
      if (form.extension && form.sipPassword) {
        try {
          const sp = await fetchWithAuth(`/api/settings/extensions/${form.extension}/credentials`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ password: form.sipPassword }),
          });
          if (!sp.ok) sipFailed = true;
        } catch {
          sipFailed = true;
        }
      }
      // Persist the WebRTC toggle for the linked extension (best-effort; the user save already
      // succeeded), only when it is known and changed: each write reloads the PBX.
      let webrtcFailed = false;
      if (form.extension && form.webrtc !== null && form.webrtc !== form.loaded.webrtc) {
        try {
          const wr = await fetchWithAuth(`/api/settings/extensions/${form.extension}/webrtc`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enabled: form.webrtc }),
          });
          if (!wr.ok) webrtcFailed = true;
        } catch {
          webrtcFailed = true;
        }
      }
      // The device limit, sent after WebRTC rather than with it: both end in a PBX reload,
      // and only when the form knows the current value and it changed (see EMPTY_FORM).
      let multiDeviceFailed = false;
      if (form.extension && form.multiDevice !== null && form.multiDevice !== form.loaded.multiDevice) {
        try {
          const md = await fetchWithAuth(`/api/settings/extensions/${form.extension}/max-contacts`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enabled: form.multiDevice }),
          });
          if (!md.ok) multiDeviceFailed = true;
        } catch {
          multiDeviceFailed = true;
        }
      }
      resetForm();
      loadData({ keepMessage: true });
      setMessage(pbxWarning
        ? { type: 'error', text: pbxWarning }
        : sipFailed
        ? { type: 'error', text: t('users.sipSaveFailed', 'User saved, but changing the SIP password failed.') }
        : webrtcFailed
        ? { type: 'error', text: t('users.webrtcSaveFailed') }
        : multiDeviceFailed
          ? { type: 'error', text: t('users.multiDeviceSaveFailed', 'User saved, but updating the device limit failed.') }
          : { type: 'success', text: saved });
    } catch (err: unknown) {
      setMessage({ type: 'error', text: err instanceof Error ? err.message : t('common.requestFailed', 'Request failed') });
    }
  };

  const handleDelete = async (user: OpDeskUser) => {
    if (user.id === currentUser?.id) {
      setMessage({ type: 'error', text: t('users.cannotDeleteSelf') });
      return;
    }
    const ok = await confirm({
      title: t('users.deleteTitle', 'Delete user?'),
      message: t('users.deleteConfirm', { username: user.username }),
      confirmLabel: t('common.delete', 'Delete'),
      cancelLabel: t('common.cancel', 'Cancel'),
    });
    if (!ok) return;
    setMessage(null);
    try {
      const res = await fetchWithAuth(`/api/settings/users/${user.id}`, {
        method: 'DELETE',
      });
      if (!res.ok) await raiseFor(res);
      setMessage({ type: 'success', text: t('users.userDeleted') });
      resetForm();
      loadData({ keepMessage: true });
    } catch (err: unknown) {
      setMessage({ type: 'error', text: err instanceof Error ? err.message : t('common.deleteFailed', 'Delete failed') });
    }
  };

  // Above the early returns: hooks cannot live after one.
  //
  // Searches everything the row actually shows — username, name, extension,
  // role, and group names — because a field you can read but cannot search reads
  // as broken. Group names are the reason this is not a one-line filter: the row
  // shows "3 groups", so "who is in Sales" is the question people bring here.
  const filtered = useMemo(() => {
    const q = prepareQuery(search);
    if (!q) return users;
    const groupNameOf = (id: number) => groups.find(g => g.id === id)?.name ?? '';
    return users.filter(u => matches(q,
      u.username,
      u.name,
      u.extension,
      t(`users.roles.${u.role}`, { defaultValue: u.role }),
      ...(u.group_ids || []).map(groupNameOf),
      ...(u.grants || []).filter(g => g.type === 'group').map(g => groupNameOf(Number(g.key))),
    ));
  }, [users, groups, search, t]);

  if (!isAdmin && !isSupervisor) {
    return (
      <Page icon={Users} title={t('nav.teams', 'Teams')} tabs={tabs}>
        <EmptyState icon={Shield} title={t('users.adminOnly')} />
      </Page>
    );
  }

  if (loading) {
    return (
      <Page icon={Users} title={t('nav.teams', 'Teams')} tabs={tabs}>
        <Loading label={t('users.loading')} />
      </Page>
    );
  }

  const groupName = (id: number | string) => groups.find(g => String(g.id) === String(id))?.name ?? String(id);
  const queueName = (q: string) => queues.find(x => x.extension === q)?.queue_name || q;
  /** One line per assignment (supervisor) or the agent's group. */
  const accessLines = (u: OpDeskUser): string[] => {
    if (u.role === 'agent') return (u.group_ids || []).map(groupName);
    return (u.grants || []).map(g => {
      const what = g.type === 'group' ? groupName(g.key)
        : g.type === 'queue' ? `${t('users.grant.queue', 'Queue')} ${queueName(g.key)}`
        : `${t('users.grant.extension', 'Extension')} ${g.key}`;
      return g.can_control ? what : `${what} · ${t('groups.viewOnly', 'view only')}`;
    });
  };
  const accessSummary = (u: OpDeskUser) => {
    if (u.role === 'admin') return { short: t('users.accessAll', 'Everything'), title: t('users.accessAll', 'Everything'), full: [] as string[] };
    const full = accessLines(u);
    const n = full.length;
    if (n === 0) {
      const none = u.role === 'agent' ? t('groups.noGroup', 'No group') : t('users.noAccess', 'Nothing assigned');
      return { short: none, title: none, full };
    }
    const short = u.role === 'agent'
      ? full.join(', ')
      : n === 1 ? full[0] : t('users.manyAssignments', '{{count}} assignments', { count: n });
    return { short, title: full.join(', '), full };
  };

  return (
    <Page
      icon={Users}
      title={t('nav.teams', 'Teams')}
      tabs={tabs}
      count={users.length}
      actions={isAdmin ? (
        <button type="button" className="btn btn-primary" onClick={openCreate}>
          <Plus size={14} />
          {t('users.addUser')}
        </button>
      ) : undefined}
      toolbar={
        // Only when there is a list to narrow. A search box above an empty list
        // is a control that cannot do anything.
        users.length > 0 ? (
          <Toolbar
            search={
              <SearchInput
                value={search}
                onChange={setSearch}
                label={t('users.searchLabel', 'Search users')}
                placeholder={t('users.searchPlaceholder', 'Username, name, extension, group…')}
                // Filters a list already in memory: nothing to coalesce, and no
                // deep link worth writing to the address bar from an admin screen.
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

      <Table
        framed
        caption={t('users.title')}
        rows={filtered}
        rowKey={u => u.id}
        empty={users.length === 0
          ? <EmptyState icon={Users} title={t('users.noUsers')} />
          : <EmptyState icon={Users} title={t('users.noMatches', 'No users match "{{query}}"', { query: search })} />}
        columns={[
          {
            key: 'name', header: t('fields.username'), primary: true,
            cell: u => {
              const metaParts = [u.name, u.extension].filter(Boolean);
              return (
                <div className="u-min-w-0">
                  <div className="u-semibold u-truncate">{u.username}</div>
                  {metaParts.length > 0 && (
                    <div className="u-fg-muted u-text-sm u-truncate">{metaParts.join(' · ')}</div>
                  )}
                </div>
              );
            },
          },
          {
            key: 'role', header: t('fields.role'),
            cell: u => (
              <Badge tone={ROLE_TONE[u.role] ?? 'neutral'}>
                {t(`users.roles.${u.role}`, { defaultValue: u.role })}
              </Badge>
            ),
          },
          {
            key: 'access', header: t('users.access'),
            cell: u => {
              const access = accessSummary(u);
              const expanded = expandedAccessUserId === u.id && access.full.length > 0;
              return (
                <div>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    title={access.title}
                    aria-expanded={expanded}
                    onClick={() => setExpandedAccessUserId(prev => (prev === u.id ? null : u.id))}
                  >
                    {access.short}
                  </button>
                  {expanded && (
                    <div className="u-col u-gap-1 u-mt-1 u-text-sm u-fg-secondary">
                      {access.full.map((line, i) => <div key={i}>{line}</div>)}
                    </div>
                  )}
                </div>
              );
            },
          },
          // A supervisor adds agents; changing or removing them stays an admin's.
          ...(!isAdmin ? [] : [{
            key: 'actions', header: t('common.actions', 'Actions'), align: 'end' as const,
            cell: (u: OpDeskUser) => (
              <div className="u-row u-justify-end u-gap-1">
                {u.extension && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm btn-icon"
                    onClick={() => setQrUser(u)}
                    title={t('mobileSetup.button', 'Mobile app QR')}
                    aria-label={t('mobileSetup.button', 'Mobile app QR')}
                  >
                    <QrCode size={14} />
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-ghost btn-sm btn-icon"
                  onClick={() => startEdit(u)}
                  title={t('users.editUser')}
                  aria-label={t('users.editUser')}
                >
                  <Pencil size={14} />
                </button>
                {u.id !== currentUser?.id && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-danger btn-sm btn-icon"
                    onClick={() => handleDelete(u)}
                    title={t('users.deleteConfirm', { username: u.username })}
                    aria-label={t('common.delete', 'Delete')}
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
            ),
          }]),
        ]}
      />

      <Modal
        open={formOpen}
        onClose={resetForm}
        title={editingUser ? t('users.editUser') : t('users.addNewUser')}
        icon={editingUser ? <Pencil size={16} /> : <UserPlus size={16} />}
        width="xl"
        footer={
          <>
            <button type="button" className="btn" onClick={resetForm}>
              {t('common.cancel')}
            </button>
            <button type="submit" form="user-form" className="btn btn-primary">
              <Save size={14} />
              {editingUser ? t('users.updateUser') : t('users.addUser')}
            </button>
          </>
        }
      >
        <form id="user-form" onSubmit={handleCreateOrUpdate}>
          <Alert tone={message?.type === 'success' ? 'success' : 'error'} className="u-mb-4">{message?.text}</Alert>
          <FormSection title={t('common.account')} first>
            <FormRow>
              <FormField label={t('fields.username')} htmlFor="up-user-username" required>
                <input
                  id="up-user-username"
                  type="text"
                  autoComplete="off"
                  className="form-input"
                  value={form.username}
                  onChange={e => setForm(f => ({ ...f, username: e.target.value }))}
                  placeholder={t('fields.username')}
                />
              </FormField>
              <FormField
                label={editingUser ? t('users.newPassword') : t('fields.password')}
                htmlFor="up-user-password"
                hint={t('users.loginPasswordHint', 'For signing in to {{brand}} only. It does not change the SIP password.')}
                required={!editingUser}
              >
                <div className="u-row u-gap-2">
                  <input
                    id="up-user-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    className="form-input u-flex-1 u-min-w-0"
                    value={form.useSipPassword && form.extension && isAdmin ? '' : form.password}
                    disabled={!!(form.useSipPassword && form.extension && isAdmin)}
                    onChange={e => setForm(f => ({ ...f, password: e.target.value }))}
                    placeholder={form.useSipPassword && form.extension && isAdmin
                      ? t('users.usesSipPassword', 'Same as the SIP password')
                      : editingUser ? t('users.keepBlank') : t('fields.password')}
                  />
                  <button
                    type="button"
                    className="btn btn-icon"
                    onClick={() => setShowPassword(v => !v)}
                    title={showPassword ? t('account.hide', 'Hide') : t('account.show', 'Show')}
                    aria-label={showPassword ? t('account.hide', 'Hide') : t('account.show', 'Show')}
                    aria-pressed={showPassword}
                  >
                    {showPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                  </button>
                </div>
              </FormField>
            </FormRow>
          </FormSection>

          <FormSection title={t('users.profile')}>
            <FormRow>
              <FormField label={t('users.displayName')} htmlFor="up-user-name">
                <input
                  id="up-user-name"
                  type="text"
                  className="form-input"
                  value={form.name}
                  onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
                  placeholder={t('fields.fullName')}
                />
              </FormField>
              <FormField label={t('users.extension')}>
                <Dropdown
                  size="md"
                  value={form.extension ?? ''}
                  onChange={handleExtensionSelect}
                  icon={Phone}
                  ariaLabel={t('users.extension')}
                  searchPlaceholder={t('users.searchExtension', 'Search extension…')}
                  options={[
                    { value: '', label: t('common.none', 'None') },
                    ...agents.map(a => ({
                      value: a.extension,
                      label: `${a.extension}${a.name !== a.extension ? ' — ' + a.name : ''}`,
                    })),
                  ]}
                />
                {agents.length === 0 && (
                  <p className="u-fg-muted u-text-sm u-mt-1">{t('users.noExtensions')}</p>
                )}
              </FormField>
            </FormRow>
            {form.extension && isAdmin && (
              <FormRow single>
                <FormField
                  label={t('users.sipPassword', 'New SIP password')}
                  htmlFor="up-user-sip-password"
                  hint={t('users.sipPasswordHint', 'What phones and softphones register with. Leave blank to keep the current one. Changing it signs out every phone on the extension.')}
                >
                  <div className="u-row u-gap-2">
                    <input
                      id="up-user-sip-password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      className="form-input u-flex-1 u-min-w-0"
                      value={form.sipPassword}
                      onChange={e => setForm(f => ({ ...f, sipPassword: e.target.value }))}
                      placeholder={t('users.keepBlank')}
                    />
                    <button
                      type="button"
                      className="btn btn-icon"
                      onClick={() => { setForm(f => ({ ...f, sipPassword: generateSipPassword() })); setShowPassword(true); }}
                      title={t('account.generate', 'Generate')}
                      aria-label={t('account.generate', 'Generate')}
                    >
                      <Wand2 size={14} />
                    </button>
                  </div>
                </FormField>
              </FormRow>
            )}
            {form.extension && isAdmin && (
              <FormRow single>
                <Toggle
                  checked={form.useSipPassword}
                  onChange={useSipPassword => setForm(f => ({ ...f, useSipPassword }))}
                  label={t('users.useSipPasswordLabel', 'Sign in to {{brand}} with the SIP password')}
                  description={t('users.useSipPasswordHint', 'Off by default: the sign-in password and the SIP password are separate. On, the sign-in password is set to the SIP password when you save (the new one above, else the current one). Later SIP password changes do not change it again.')}
                  icon={<KeyRound size={14} />}
                />
              </FormRow>
            )}
            {form.extension && form.webrtc !== null && (
              <FormRow single>
                <Toggle
                  checked={form.webrtc}
                  onChange={webrtc => setForm(f => ({ ...f, webrtc }))}
                  label={t('users.webrtcLabel')}
                  description={t('users.webrtcHint')}
                  icon={<Radio size={14} />}
                />
              </FormRow>
            )}
            {form.extension && form.multiDevice !== null && (
              <FormRow single>
                <Toggle
                  checked={form.multiDevice}
                  onChange={multiDevice => setForm(f => ({ ...f, multiDevice }))}
                  label={t('users.multiDeviceLabel', 'Browser and phone at the same time')}
                  description={t('users.multiDeviceHint')}
                  icon={<Smartphone size={14} />}
                />
              </FormRow>
            )}
            <FormRow>
              <FormField
                label={t('fields.role')}
                hint={form.role === 'admin' ? t('users.adminMonitorDesc') : form.role === 'agent' ? t('users.agentDesc') : undefined}
              >
                <Dropdown
                  size="md"
                  value={form.role}
                  onChange={v => setForm(f => ({ ...f, role: v as Role }))}
                  icon={Shield}
                  ariaLabel={t('fields.role')}
                  options={[
                    { value: 'supervisor', label: t('users.roles.supervisor'), dot: 'blue'    },
                    { value: 'agent',      label: t('users.roles.agent'),      dot: 'green'   },
                    { value: 'admin',      label: t('users.roles.admin'),      dot: 'orange'  },
                  ]}
                />
              </FormField>
              {form.role === 'supervisor' && (
                <FormField label={t('users.monitorModes')}>
                  <Dropdown multiple size="md"
                    options={[
                      { value: 'listen', label: t('users.monitor.listen') },
                      { value: 'whisper', label: t('users.monitor.whisper') },
                      { value: 'barge', label: t('users.monitor.barge') },
                    ]}
                    value={form.monitor_modes}
                    onChange={monitor_modes => setForm(f => ({ ...f, monitor_modes: monitor_modes.length ? monitor_modes : ['listen'] }))}
                    placeholder={t('users.selectModes')}
                    emptyMessage={t('users.selectAtLeastOne')}
                    ariaLabel={t('users.monitorModes')}
                  />
                </FormField>
              )}
            </FormRow>
          </FormSection>

          {form.role === 'admin' && (
            <FormSection title={t('users.access')}>
              <p className="u-text-sm u-fg-muted">{t('users.groupsHintAdmin')}</p>
            </FormSection>
          )}

          {form.role === 'agent' && (
            <FormSection title={t('users.team', 'Team')}>
              <FormRow single>
                <FormField
                  label={t('users.teamLabel', 'Group')}
                  hint={form.extension
                    ? t('users.teamHint', 'One group per agent. A change applies from now on: calls before it stay with the old group.')
                    : t('users.teamNeedsExtension', 'Link an extension first: an agent belongs to a group through their extension.')}
                >
                  <Dropdown
                    size="md"
                    value={form.group_id}
                    onChange={group_id => setForm(f => ({ ...f, group_id }))}
                    icon={Users}
                    ariaLabel={t('users.teamLabel', 'Group')}
                    disabled={!form.extension}
                    options={[
                      { value: '', label: t('groups.noGroup', 'No group') },
                      ...groups.map(g => ({ value: String(g.id), label: g.name })),
                    ]}
                  />
                  {editingUser?.role === 'agent' && (editingUser.group_ids?.length ?? 0) > 1 && (
                    <p className="u-text-sm u-fg-muted u-mt-1">
                      {t('users.teamConflict', 'Still in {{list}}: pick one to settle it.', { list: (editingUser.group_ids || []).map(groupName).join(', ') })}
                    </p>
                  )}
                </FormField>
              </FormRow>
            </FormSection>
          )}

          {form.role === 'supervisor' && (
            <FormSection title={t('users.access')}>
              <p className="u-text-sm u-fg-muted u-mb-2">
                {t('users.grantsIntro', 'What this supervisor is responsible for. A group covers its agents and queues (and their calls while they were in it); a queue or an extension assigned here covers it from today.')}
              </p>
              <FormRow single>
                <FormField
                  label={t('users.groupsLabel')}
                  hint={t('users.groupsHint')}
                >
                  <Dropdown multiple size="md"
                    options={groups.map(g => ({ value: String(g.id), label: g.name }))}
                    value={form.group_ids}
                    onChange={group_ids => setForm(f => ({ ...f, group_ids }))}
                    placeholder={t('users.selectGroups')}
                    emptyMessage={t('users.noGroupsMessage')}
                    ariaLabel={t('users.groupsLabel')}
                  />
                  {onOpenCreateGroup && (
                    <div className="u-row u-gap-2 u-mt-2h u-wrap">
                      <input
                        type="text"
                        className="form-input u-flex-1 u-min-w-0"
                        value={newGroupNameForCreate}
                        onChange={e => setNewGroupNameForCreate(e.target.value)}
                        placeholder={t('users.newGroupNamePlaceholder')}
                        aria-label={t('users.newGroupNamePlaceholder')}
                      />
                      <button
                        type="button"
                        className="btn"
                        onClick={() => {
                          onOpenCreateGroup(
                            {
                              username: form.username,
                              password: form.password,
                              sipPassword: form.sipPassword,
                              name: form.name,
                              extension: form.extension,
                              role: form.role,
                              monitor_modes: form.role === 'admin' ? ['listen', 'whisper', 'barge'] : form.monitor_modes,
                              group_ids: form.group_ids,
                              queue_keys: form.queue_keys,
                              ext_keys: form.ext_keys,
                              view_only: form.view_only,
                              group_id: form.group_id,
                            },
                            newGroupNameForCreate.trim() || undefined
                          );
                        }}
                      >
                        <Plus size={14} />
                        {t('users.createNewGroup')}
                      </button>
                    </div>
                  )}
                </FormField>
              </FormRow>
              <FormRow>
                <FormField label={t('users.grant.queues', 'Queues')} hint={t('users.grant.queuesHint', 'The whole queue, whoever answers.')}>
                  <Dropdown multiple size="md"
                    icon={List}
                    options={queues.map(q => ({ value: q.extension, label: `${q.extension}${q.queue_name && q.queue_name !== q.extension ? ` ${q.queue_name}` : ''}` }))}
                    value={form.queue_keys}
                    onChange={queue_keys => setForm(f => ({ ...f, queue_keys }))}
                    placeholder={t('users.grant.selectQueues', 'Select queues')}
                    emptyMessage={t('groups.noQueues')}
                    ariaLabel={t('users.grant.queues', 'Queues')}
                  />
                </FormField>
                <FormField label={t('users.grant.extensions', 'Single extensions')} hint={t('users.grant.extensionsHint', 'One agent, without their whole group.')}>
                  <Dropdown multiple size="md"
                    icon={Phone}
                    options={agents.map(a => ({ value: a.extension, label: `${a.extension}${a.name !== a.extension ? ` ${a.name}` : ''}` }))}
                    value={form.ext_keys}
                    onChange={ext_keys => setForm(f => ({ ...f, ext_keys }))}
                    placeholder={t('users.grant.selectExtensions', 'Select extensions')}
                    emptyMessage={t('groups.noAgents')}
                    ariaLabel={t('users.grant.extensions', 'Single extensions')}
                  />
                </FormField>
              </FormRow>
              {formGrants().length > 0 && (
                <FormRow single>
                  <FormField
                    label={t('users.grant.control', 'May control')}
                    hint={t('users.grant.controlHint', 'Unticked = view only: they see it and may listen (per the modes above), but cannot pause, log out, hang up or transfer.')}
                  >
                    <div className="u-col u-gap-1">
                      {formGrants().map(g => {
                        const k = `${g.type}:${g.key}`;
                        const label = g.type === 'group' ? groupName(g.key)
                          : g.type === 'queue' ? `${t('users.grant.queue', 'Queue')} ${queueName(g.key)}`
                          : `${t('users.grant.extension', 'Extension')} ${g.key}`;
                        return (
                          <Checkbox
                            key={k}
                            checked={g.can_control}
                            onChange={on => setForm(f => ({ ...f, view_only: on ? f.view_only.filter(x => x !== k) : [...f.view_only, k] }))}
                            label={label}
                          />
                        );
                      })}
                    </div>
                  </FormField>
                </FormRow>
              )}
            </FormSection>
          )}
        </form>
      </Modal>
      {confirmDialog}
      <MobileSetupQR open={qrUser !== null} onClose={() => setQrUser(null)} userId={qrUser?.id} label={qrUser?.username} />
    </Page>
  );
}
