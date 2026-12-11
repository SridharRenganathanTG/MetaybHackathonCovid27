import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { classifyIpAddress, type PrivateNetworkExceptions } from "./ip-policy.js";
import { normaliseHostname } from "./network-policy.js";

/** Resolves a hostname to every address it maps to. Injectable for tests. */
export type HostResolver = (hostname: string) => Promise<string[]>;

export const systemResolver: HostResolver = async (hostname) => {
  const records = await lookup(hostname, { all: true, verbatim: true });
  return records.map((record) => record.address);
};

export type ResolutionFailure = "dns_failure" | "dns_timeout" | "no_addresses" | "blocked_ip";

export class ResolutionError extends Error {
  constructor(public readonly reason: ResolutionFailure) {
    super(`Host resolution failed: ${reason}`);
    this.name = "ResolutionError";
  }
}

/**
 * Resolve a host and return its addresses only if every one of them is
 * permitted. Any blocked address rejects the whole answer so that mixed
 * public/private DNS responses cannot be used to reach internal services.
 */
export async function resolveAllowedAddresses(
  hostname: string,
  exceptions: PrivateNetworkExceptions,
  resolver: HostResolver,
  timeoutMs = 5000
): Promise<string[]> {
  const host = normaliseHostname(hostname);
  if (isIP(host) !== 0) {
    if (!classifyIpAddress(host, exceptions).allowed) throw new ResolutionError("blocked_ip");
    return [host];
  }

  let timer: NodeJS.Timeout | undefined;
  let addresses: string[];
  try {
    addresses = await Promise.race([
      resolver(host),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ResolutionError("dns_timeout")), timeoutMs);
      })
    ]);
  } catch (error) {
    if (error instanceof ResolutionError) throw error;
    throw new ResolutionError("dns_failure");
  } finally {
    if (timer) clearTimeout(timer);
  }

  if (addresses.length === 0) throw new ResolutionError("no_addresses");
  for (const address of addresses) {
    if (!classifyIpAddress(address, exceptions).allowed) throw new ResolutionError("blocked_ip");
  }
  return addresses;
}
