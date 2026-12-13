/**
 * Reload the PBX's extension list into the live monitor: the extensions tracked (presence,
 * cards), their names, and the agents table. Used by the full sync, and whenever an extension
 * may have appeared (a user created or linked to one, the user form listing free extensions),
 * so a new extension gets its card and presence without a restart or a manual Sync.
 */
import { getBridge } from '../core/event-bridge';
import { getLogger } from '../core/logger';
import { getTrunkNames, setTrunkNames } from '../core/pbx-trunks';
import { runtime } from '../core/runtime';
import * as dbm from '../db/db-manager';
import type { AMIExtensionsMonitor } from './ami';

const log = getLogger('services.extensions_sync');
let loggedTrunks = false;

function sameSet(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

/**
 * Re-read the extensions. Removed ones are pruned from the agents table only when the set
 * really changed; a failed PBX read changes nothing. True when the tracked set changed.
 */
export async function reloadExtensions(monitor: AMIExtensionsMonitor | null = runtime.monitor ?? null): Promise<boolean> {
  await reloadTrunks();
  if (!monitor) return false;
  const extensions = await dbm.getExtensionsFromDb();
  if (extensions === null || extensions === undefined) return false;
  const names = await dbm.getExtensionNamesFromDb();
  const fresh = new Set(extensions.map((e) => String(e)));
  const bridge = getBridge();
  if (bridge) {
    bridge.extensionNames = names;
    bridge.invalidateNames();
  }
  const changed = !sameSet(fresh, monitor.monitored);
  monitor.monitored = fresh;
  await dbm.syncAgentsFromExtensions([...fresh], names, changed);
  if (changed) {
    log.info('Extensions reloaded: %d tracked', fresh.size);
    await monitor.loadDeviceTechs();
    await monitor.syncExtensionStatuses();
    // Presence for the new ones: the reachability sweep would get there within 30 s.
    if (runtime.registration) {
      for (const ext of fresh) await runtime.registration.reevaluate(ext, 'system');
    }
  }
  return changed;
}

/**
 * Re-read the PBX's trunk channel names (plus OPDESK_TRUNK_CHANNELS, a comma list for PBXs
 * whose trunk table cannot be read). A failed read keeps the list already known.
 */
export async function reloadTrunks(): Promise<void> {
  try {
    const before = [...getTrunkNames()].sort().join(', ');
    const trunks = await dbm.getTrunkNamesFromDb();
    const extra = String(process.env.OPDESK_TRUNK_CHANNELS ?? '').split(',');
    if (trunks !== null && trunks !== undefined) setTrunkNames([...trunks, ...extra]);
    else if (!getTrunkNames().size) setTrunkNames(extra);
    const after = [...getTrunkNames()].sort().join(', ');
    if (!loggedTrunks || after !== before) log.info('Trunks: %d (%s)', getTrunkNames().size, after);
    loggedTrunks = true;
  } catch (e) {
    log.warning('Trunk list not loaded: %s', e);
  }
}

/** reloadExtensions, best effort: logged, never thrown into the caller's request. */
export async function reloadExtensionsQuietly(): Promise<void> {
  try {
    await reloadExtensions();
  } catch (e) {
    log.warning('Extension reload failed: %s', e);
  }
}
