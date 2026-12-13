/**
 * The PBX's trunk channel names (the part between "TECH/" and "-<uniqueid>"), so a trunk
 * named with digits only (SIP/4321-...) is never read as extension 4321. Filled from the
 * PBX at startup and on Sync; empty means "unknown": every caller then behaves as before.
 */
let trunkNames: ReadonlySet<string> = new Set();

export function setTrunkNames(names: Iterable<string>): void {
  trunkNames = new Set([...names].map((n) => String(n ?? '').trim().toLowerCase()).filter(Boolean));
}

export function getTrunkNames(): ReadonlySet<string> {
  return trunkNames;
}

/** The peer in a device channel: "SIP/4321-0000001c" -> "4321"; null for Local and others. */
export function channelPeer(ch: unknown): string | null {
  const m = /^(?:PJSIP|SIP|IAX2|DAHDI)\/(.+)-[0-9a-f]+(?:;\d+)?$/i.exec(String(ch ?? ''));
  return m ? m[1] : null;
}

/** A leg on one of the PBX's trunks, whatever its name looks like. */
export function isTrunkChannel(ch: unknown): boolean {
  if (!trunkNames.size) return false;
  const peer = channelPeer(ch);
  return !!peer && trunkNames.has(peer.toLowerCase());
}

/** A bare trunk name (a tracker key such as "4321"). */
export function isTrunkName(name: unknown): boolean {
  return trunkNames.size > 0 && trunkNames.has(String(name ?? '').trim().toLowerCase());
}
