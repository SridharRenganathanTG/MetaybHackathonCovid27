import { BlockList, isIP } from "node:net";

/**
 * IP address classification for SSRF protection.
 *
 * Two tiers:
 *  - ALWAYS_BLOCKED: never reachable, not even through configured exceptions
 *    (cloud metadata, link-local, "this network", multicast, broadcast).
 *  - PRIVATE_OR_RESERVED: blocked unless an operator explicitly configured a
 *    private-network exception (development only; refused in production).
 *
 * IPv6 forms that embed an IPv4 address (IPv4-mapped, NAT64, 6to4) are
 * unwrapped and the embedded address is classified as well.
 */

type Cidr = readonly [address: string, prefix: number];

const ALWAYS_BLOCKED_V4: readonly Cidr[] = [
  ["0.0.0.0", 8], // "this network"
  ["169.254.0.0", 16], // link-local, includes 169.254.169.254 cloud metadata
  ["100.100.100.200", 32], // Alibaba Cloud metadata
  ["224.0.0.0", 4], // multicast
  ["255.255.255.255", 32] // broadcast
];

const ALWAYS_BLOCKED_V6: readonly Cidr[] = [
  ["::", 128], // unspecified
  ["fe80::", 10], // link-local
  ["fd00:ec2::254", 128], // AWS IMDS over IPv6
  ["ff00::", 8] // multicast
];

const PRIVATE_OR_RESERVED_V4: readonly Cidr[] = [
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8], // loopback
  ["172.16.0.0", 12],
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // TEST-NET-1
  ["192.88.99.0", 24], // 6to4 relay anycast
  ["192.168.0.0", 16],
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // TEST-NET-2
  ["203.0.113.0", 24], // TEST-NET-3
  ["240.0.0.0", 4] // reserved
];

const PRIVATE_OR_RESERVED_V6: readonly Cidr[] = [
  ["::1", 128], // loopback
  ["::", 96], // IPv4-compatible (deprecated)
  ["64:ff9b:1::", 48], // local-use NAT64
  ["100::", 64], // discard-only
  ["2001::", 32], // Teredo
  ["2001:db8::", 32], // documentation
  ["fc00::", 7], // unique local
  ["fec0::", 10] // site-local (deprecated)
];

function buildBlockList(v4: readonly Cidr[], v6: readonly Cidr[]): BlockList {
  const list = new BlockList();
  for (const [address, prefix] of v4) list.addSubnet(address, prefix, "ipv4");
  for (const [address, prefix] of v6) list.addSubnet(address, prefix, "ipv6");
  return list;
}

const alwaysBlocked = buildBlockList(ALWAYS_BLOCKED_V4, ALWAYS_BLOCKED_V6);
const privateOrReserved = buildBlockList(PRIVATE_OR_RESERVED_V4, PRIVATE_OR_RESERVED_V6);

export type IpBlockReason = "invalid_ip" | "always_blocked" | "private_or_reserved";

export interface IpClassification {
  allowed: boolean;
  reason?: IpBlockReason;
}

/** Strip IPv6 brackets and zone identifiers ("[fe80::1%eth0]" -> "fe80::1"). */
export function stripIpDecorations(address: string): string {
  let value = address.trim();
  if (value.startsWith("[") && value.endsWith("]")) value = value.slice(1, -1);
  const zoneIndex = value.indexOf("%");
  if (zoneIndex !== -1) value = value.slice(0, zoneIndex);
  return value;
}

/** Expand an IPv6 address into eight 16-bit groups. Returns null if malformed. */
export function expandIpv6(address: string): number[] | null {
  let value = address.toLowerCase();
  const groups: number[] = [];

  // Trailing dotted IPv4 (e.g. ::ffff:127.0.0.1)
  const lastColon = value.lastIndexOf(":");
  const tail = value.slice(lastColon + 1);
  let embeddedV4: number[] | null = null;
  if (tail.includes(".")) {
    if (isIP(tail) !== 4) return null;
    const octets = tail.split(".").map(Number);
    embeddedV4 = [(octets[0]! << 8) | octets[1]!, (octets[2]! << 8) | octets[3]!];
    value = value.slice(0, lastColon + 1) + "0:0";
  }

  const doubleColon = value.split("::");
  if (doubleColon.length > 2) return null;
  const head = doubleColon[0] ? doubleColon[0].split(":") : [];
  const rest = doubleColon.length === 2 && doubleColon[1] ? doubleColon[1].split(":") : [];
  const missing = 8 - head.length - rest.length;
  if (doubleColon.length === 1 && missing !== 0) return null;
  if (missing < 0) return null;

  for (const part of [...head, ...Array<string>(missing).fill("0"), ...rest]) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
    groups.push(parseInt(part, 16));
  }
  if (groups.length !== 8) return null;
  if (embeddedV4) {
    groups[6] = embeddedV4[0]!;
    groups[7] = embeddedV4[1]!;
  }
  return groups;
}

function groupsToIpv4(high: number, low: number): string {
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
}

/** Return the IPv4 address embedded in an IPv6 address, for forms that route to it. */
export function embeddedIpv4(address: string): string | null {
  const groups = expandIpv6(address);
  if (!groups) return null;
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups as [
    number, number, number, number, number, number, number, number
  ];
  // IPv4-mapped ::ffff:a.b.c.d
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return groupsToIpv4(g6, g7);
  }
  // NAT64 well-known prefix 64:ff9b::/96
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return groupsToIpv4(g6, g7);
  }
  // 6to4 2002:AABB:CCDD::/48
  if (g0 === 0x2002) return groupsToIpv4(g1, g2);
  return null;
}

export interface PrivateNetworkExceptions {
  /** Returns true when the (non always-blocked) address was explicitly exempted. */
  has(address: string, family: "ipv4" | "ipv6"): boolean;
  readonly size: number;
}

export function parsePrivateNetworkExceptions(entries: readonly string[]): PrivateNetworkExceptions {
  const list = new BlockList();
  let size = 0;
  for (const raw of entries) {
    const entry = raw.trim();
    if (!entry) continue;
    const [address, prefixText] = entry.split("/");
    const ip = stripIpDecorations(address ?? "");
    const family = isIP(ip);
    if (family === 0) throw new Error(`Invalid private network exception "${entry}"`);
    const maxPrefix = family === 4 ? 32 : 128;
    const prefix = prefixText === undefined ? maxPrefix : Number(prefixText);
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > maxPrefix) {
      throw new Error(`Invalid prefix in private network exception "${entry}"`);
    }
    const type = family === 4 ? "ipv4" : "ipv6";
    if (alwaysBlocked.check(ip, type)) {
      throw new Error(`Private network exception "${entry}" targets an always-blocked range`);
    }
    list.addSubnet(ip, prefix, type);
    size += 1;
  }
  return {
    has: (address, family) => size > 0 && list.check(address, family),
    size
  };
}

export const NO_PRIVATE_NETWORK_EXCEPTIONS: PrivateNetworkExceptions = parsePrivateNetworkExceptions([]);

/**
 * Classify a literal IP address. Hostnames are not accepted: resolve first.
 */
export function classifyIpAddress(
  rawAddress: string,
  exceptions: PrivateNetworkExceptions = NO_PRIVATE_NETWORK_EXCEPTIONS
): IpClassification {
  const address = stripIpDecorations(rawAddress);
  const family = isIP(address);
  if (family === 0) return { allowed: false, reason: "invalid_ip" };
  const type = family === 4 ? "ipv4" : "ipv6";

  if (alwaysBlocked.check(address, type)) return { allowed: false, reason: "always_blocked" };

  if (type === "ipv6") {
    const embedded = embeddedIpv4(address);
    if (embedded) {
      const inner = classifyIpAddress(embedded, exceptions);
      if (!inner.allowed) return inner;
    }
  }

  if (privateOrReserved.check(address, type)) {
    return exceptions.has(address, type)
      ? { allowed: true }
      : { allowed: false, reason: "private_or_reserved" };
  }
  return { allowed: true };
}
