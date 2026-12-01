/**
 * `checkEndpointAddress` (BR1.4, NFR5.4): one check for save, test and every call, so they never
 * disagree. On the hosted service an endpoint must be `https`, carry no user-info, and resolve
 * only to public addresses; a self-hosted install accepts any well-formed http(s) address.
 */
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

export type InstallMode = 'hosted' | 'self-hosted';
export type Resolver = (host: string) => Promise<string[]>;

export const systemResolver: Resolver = async (host) =>
  (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);

/** Security design, Outbound connections: every range refused on the hosted service. */
const BLOCKED_V4 = new BlockList();
const BLOCKED_V6 = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  BLOCKED_V4.addSubnet(net, prefix, 'ipv4');
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  // IPv4-compatible and IPv4-mapped forms, whatever address they carry.
  ['::', 96],
  ['::ffff:0:0', 96],
  ['64:ff9b::', 96],
  ['2001::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const)
  BLOCKED_V6.addSubnet(net, prefix, 'ipv6');

export function isBlockedAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 0) return true;
  // Separate lists: a BlockList matches IPv4 addresses against its IPv6 rules in mapped form.
  return family === 4 ? BLOCKED_V4.check(ip, 'ipv4') : BLOCKED_V6.check(ip, 'ipv6');
}

export type EndpointCheck =
  | { ok: true; url: URL; address: string }
  | { ok: false; code: 'invalid-endpoint' | 'address-not-allowed' | 'unreachable' };

/** A well-formed http or https address with a host, or nothing (BR1.3). */
export function parseEndpoint(endpoint: string): URL | undefined {
  try {
    const url = new URL(endpoint);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.hostname
      ? url
      : undefined;
  } catch {
    return undefined;
  }
}

export async function checkEndpointAddress(
  endpoint: string,
  o: { installMode: InstallMode; resolve?: Resolver },
): Promise<EndpointCheck> {
  const url = parseEndpoint(endpoint);
  if (!url) return { ok: false, code: 'invalid-endpoint' };
  const hosted = o.installMode === 'hosted';
  if (hosted && (url.protocol !== 'https:' || url.username || url.password))
    return { ok: false, code: 'address-not-allowed' };
  const host = url.hostname.replace(/^\[(.*)\]$/, '$1');
  let addresses: string[];
  try {
    addresses = isIP(host) ? [host] : await (o.resolve ?? systemResolver)(host);
  } catch {
    return { ok: false, code: 'unreachable' };
  }
  const address = addresses[0];
  if (!address) return { ok: false, code: 'unreachable' };
  if (hosted && addresses.some(isBlockedAddress)) return { ok: false, code: 'address-not-allowed' };
  return { ok: true, url, address };
}
