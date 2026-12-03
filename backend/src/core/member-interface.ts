/** Queue member interfaces: shared by the AMI monitor and the live scope rules. */

/**
 * Bare extension behind a queue member interface or device, for every form OpDesk may see:
 *     'PJSIP/1001' / 'SIP/1001' / 'IAX2/1001'   -> '1001'
 *     'Local/1001@from-queue/n'                 -> '1001'
 *     'Local/1001@from-internal'                -> '1001'
 *     'PJSIP/1001-0000001a' (a channel)          -> '1001'
 *     '1001'                                    -> '1001'
 */
export function extFromInterface(iface: string | null | undefined): string {
  if (!iface) return '';
  const slash = iface.indexOf('/');
  let tail = slash !== -1 ? iface.slice(slash + 1) : iface;
  const at = tail.indexOf('@');
  if (at !== -1) tail = tail.slice(0, at);
  const s2 = tail.indexOf('/');
  if (s2 !== -1) tail = tail.slice(0, s2);
  // A channel name (PJSIP/1001-0000001a) carries a unique suffix after the last dash.
  const m = /^(\d+)-[0-9a-f]+$/i.exec(tail.trim());
  return (m ? m[1] : tail).trim();
}
