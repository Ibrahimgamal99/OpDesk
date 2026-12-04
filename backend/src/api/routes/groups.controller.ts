/**
 * Settings: groups (admin only). A group is a team: its agent extensions (one group per agent)
 * and the queues it serves. Supervisors are assigned to groups from the user form (grants).
 * Every change is dated (db/manager/scope-history.ts), so who could see a past call never
 * changes after the fact.
 */

import { Controller, Req } from '@nestjs/common';
import type { Request } from 'express';
import { setRedactedAuditDetail } from '../../core/audit';
import { getLogger } from '../../core/logger';
import { runtime } from '../../core/runtime';
import * as security from '../../core/security';
import { sqlTs } from '../../core/scope';
import { ConnectionScope, scopeFromPrincipal } from '../../core/ws-manager';
import * as dbm from '../../db/db-manager';
import { HttpError } from '../http-error';
import { Auth, Delete, Get, Post, Put, principal } from '../routing';
import { parseBody, pInt, v } from '../validation';

export const log = getLogger('api.routes.groups');

export const CreateGroupBody = v.model({
  name: v.str(),
  agent_extensions: v.list().nullish(),
  queue_extensions: v.list().nullish(),
});

export const UpdateGroupBody = v.model({
  name: v.str().nullish(),
  agent_extensions: v.list().nullish(),
  queue_extensions: v.list().nullish(),
});

export const MembershipBody = v.model({
  group_id: v.int().nullable(),
});

/**
 * Re-resolve the scope of every open WebSocket after a membership change (a group's agents,
 * queues or users, or a user's role, extension or groups). A socket resolves its scope once
 * at connect, so without this an agent added to a group would see their new peers only
 * after a reload. FastAPI had the same gap.
 *
 * Uses security.pushScopeRefresh when the security module offers one; otherwise refreshes
 * the connection scopes itself and, when any changed, asks the state bridge for an
 * immediate broadcast (which is filtered per connection). Best effort: a failure here never
 * fails the admin's save.
 */
export async function refreshLiveScopes(): Promise<void> {
  try {
    const push = (security as unknown as { pushScopeRefresh?: () => Promise<void> }).pushScopeRefresh;
    if (typeof push === 'function') {
      await push();
      return;
    }
    const changed = await runtime.manager.refreshScopes(async (userId: number): Promise<ConnectionScope | null> => {
      const p = await security.principalFromUserId(userId);
      return p ? scopeFromPrincipal(p) : null;
    });
    if (changed.length && runtime.bridge) await runtime.bridge.broadcastStateNow();
  } catch (e) {
    log.warning('Could not refresh live scopes: %s', e);
  }
}

/**
 * 409 group.record.conflict when another group already carries this name (the column is
 * UNIQUE, case-insensitive). The DB would refuse the rename anyway, but update_group's
 * false also means "nothing changed", so it can't tell the route why.
 */
async function assertNameFree(name: string, exceptId: number | null): Promise<void> {
  if (await dbm.groupNameExists(name, exceptId)) throw new HttpError(409, 'Group name may already exist');
}

/**
 * Who is an agent, and which queues a logged-in agent sits in, follow the group's agents and
 * queues: re-read both for everyone the change touched and push the new presence, so "Log in
 * to queues" appears (or goes) and a logged-in agent joins or leaves queues at once. Best
 * effort: a failure here never fails the admin's save.
 */
async function refreshAgentPresence(...groups: ({ agent_extensions?: unknown[] } | null | undefined)[]): Promise<void> {
  try {
    const exts = [...new Set(groups.flatMap((g) => (g?.agent_extensions ?? []).map((e) => String(e))))];
    if (!exts.length || !runtime.agentState) return;
    runtime.agentState.refreshAgents(exts);
    await runtime.agentState.syncAssignedQueues(exts);
    if (runtime.bridge) await runtime.bridge.broadcastStateNow();
  } catch (e) {
    log.warning('Could not apply the group change to agents: %s', e);
  }
}

/** Group ids the given extensions are in now (to refresh the groups they leave). */
async function groupsOf(exts: unknown[]): Promise<number[]> {
  const map = await dbm.currentAgentGroups();
  return [...new Set(exts.flatMap((e) => map.get(String(e).trim()) ?? []))];
}

@Controller()
export class GroupsController {
  /** List the groups (not archived) with their current agents, queues, supervisors and conflicts. */
  @Get('/api/settings/groups')
  @Auth('admin')
  async apiListGroups() {
    return { groups: await dbm.getGroupsList() };
  }

  /** Get one group. */
  @Get('/api/settings/groups/:group_id')
  @Auth('admin')
  async apiGetGroup(@Req() req: Request) {
    const groupId = pInt(req.params.group_id, 'group_id');
    const g = await dbm.getGroup(groupId);
    if (!g) throw new HttpError(404, 'Group not found');
    return g;
  }

  /**
   * Create a group with name, agents and queues. An agent added here leaves their old group.
   * A duplicate name is a 409 group.record.conflict.
   */
  @Post('/api/settings/groups')
  @Auth('admin')
  async apiCreateGroup(@Req() req: Request) {
    const body = parseBody(CreateGroupBody, req.body);
    const name = (body.name || '').trim();
    if (!name) throw new HttpError(400, 'Group name required');
    await assertNameFree(name, null);
    const gid = await dbm.createGroup(name);
    if (!gid) throw new HttpError(409, 'Group name may already exist');
    const actor = principal(req).id;
    const left = await groupsOf(body.agent_extensions ?? []);
    if (body.agent_extensions && body.agent_extensions.length) await dbm.setGroupAgents(gid, body.agent_extensions, actor);
    if (body.queue_extensions && body.queue_extensions.length) await dbm.setGroupQueues(gid, body.queue_extensions, actor);
    await refreshLiveScopes();
    await refreshAgentPresence(await dbm.getGroup(gid));
    setRedactedAuditDetail(req, {
      id: gid,
      name,
      agent_extensions: body.agent_extensions ?? [],
      queue_extensions: body.queue_extensions ?? [],
      ...(left.length ? { moved_from_groups: left } : {}),
    });
    return dbm.getGroup(gid);
  }

  /**
   * Update group name, agents, queues. Each list sent replaces the current one, effective
   * now: an agent added leaves their old group, an agent taken out is left with no group.
   */
  @Put('/api/settings/groups/:group_id')
  @Auth('admin')
  async apiUpdateGroup(@Req() req: Request) {
    const groupId = pInt(req.params.group_id, 'group_id');
    const body = parseBody(UpdateGroupBody, req.body);
    const g = await dbm.getGroup(groupId);
    if (!g) throw new HttpError(404, 'Group not found');
    const actor = principal(req).id;
    if (body.name !== null && body.name !== undefined) {
      // A blank name is ignored, as before.
      const name = (body.name || '').trim();
      if (name && name !== g.name) {
        await assertNameFree(name, groupId);
        await dbm.updateGroup(groupId, name);
      }
    }
    const left = (await groupsOf(body.agent_extensions ?? [])).filter((id) => id !== groupId);
    if (body.agent_extensions !== null && body.agent_extensions !== undefined) {
      if (!(await dbm.setGroupAgents(groupId, body.agent_extensions, actor))) throw new HttpError(500, 'Could not save the agents');
    }
    if (body.queue_extensions !== null && body.queue_extensions !== undefined) {
      if (!(await dbm.setGroupQueues(groupId, body.queue_extensions, actor))) throw new HttpError(500, 'Could not save the queues');
    }
    await refreshLiveScopes();
    // Everyone before and after: an agent taken out of the group leaves its queues too.
    await refreshAgentPresence(g, await dbm.getGroup(groupId));
    setRedactedAuditDetail(req, {
      before: { name: g.name, agent_extensions: g.agent_extensions, queues: g.queues.map((q) => q.extension) },
      name: body.name ?? null,
      agent_extensions: body.agent_extensions ?? null,
      queue_extensions: body.queue_extensions ?? null,
      ...(left.length ? { moved_from_groups: left } : {}),
    });
    return dbm.getGroup(groupId);
  }

  /**
   * Delete = archive: the group disappears from the lists, its queue links and supervisor
   * assignments end now, its history stays. A group that still has agents is a 409.
   */
  @Delete('/api/settings/groups/:group_id')
  @Auth('admin')
  async apiDeleteGroup(@Req() req: Request) {
    const groupId = pInt(req.params.group_id, 'group_id');
    const before = await dbm.getGroup(groupId);
    const res = await dbm.archiveGroup(groupId);
    if (res === 'missing') throw new HttpError(404, 'Group not found');
    if (res === 'has_agents') throw new HttpError(409, 'Move the agents of this group to another group first');
    if (res === 'error') throw new HttpError(500, 'Could not archive the group');
    await refreshLiveScopes();
    await refreshAgentPresence(before);
    setRedactedAuditDetail(req, { archived: before ? { id: groupId, name: before.name } : { id: groupId } });
    return { ok: true };
  }

  /**
   * Move one agent extension to a group (group_id null = no group), effective now. Also how
   * the admin settles an agent carried over in several groups: every other membership ends.
   */
  @Put('/api/settings/agent-membership/:extension')
  @Auth('admin')
  async apiMoveAgent(@Req() req: Request) {
    const ext = String(req.params.extension ?? '').trim();
    if (!ext) throw new HttpError(400, 'Extension required');
    const body = parseBody(MembershipBody, req.body);
    if (body.group_id !== null && !(await dbm.getGroup(body.group_id))) throw new HttpError(404, 'Group not found');
    const before = await groupsOf([ext]);
    if (!(await dbm.moveAgent(ext, body.group_id, principal(req).id))) throw new HttpError(500, 'Could not change the group');
    await refreshLiveScopes();
    await refreshAgentPresence({ agent_extensions: [ext] });
    setRedactedAuditDetail(req, { extension: ext, from_groups: before, to_group: body.group_id });
    return { ok: true, extension: ext, group_id: body.group_id };
  }

  /** An agent extension's group history, newest first. */
  @Get('/api/settings/agent-membership/:extension/history')
  @Auth('admin')
  async apiAgentHistory(@Req() req: Request) {
    const ext = String(req.params.extension ?? '').trim();
    const rows = await dbm.agentGroupHistory(ext);
    return {
      extension: ext,
      history: rows.map((r) => ({
        group_id: Number(r.group_id),
        group_name: String(r.group_name),
        from: sqlTs(r.effective_from),
        to: sqlTs(r.effective_to),
      })),
    };
  }
}
