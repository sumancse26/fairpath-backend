import { isIP } from 'node:net';

/**
 * `https://Example.COM:443/` -> `https://example.com`. `null` for anything
 * that is not a bare http(s) origin (path, query, fragment or credentials).
 */
export function normalizeOrigin(value: string): string | null {
  try {
    const url = new URL(value.trim());
    if (
      (url.protocol !== 'https:' && url.protocol !== 'http:') ||
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      url.search ||
      url.hash
    ) {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

function isInternalIPv4(host: string): boolean {
  const [a, b] = host.split('.').map(Number) as [number, number];
  return (
    a === 0 || // "this" network
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    (a === 169 && b === 254) || // link-local, cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0) || // IETF protocol assignments
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    a >= 224 // multicast, reserved, broadcast
  );
}

function isInternalIPv6(host: string): boolean {
  if (host.startsWith('::ffff:')) {
    // IPv4-mapped: WHATWG URL rewrites it to hex, e.g. ::ffff:7f00:1.
    return true;
  }
  return (
    host === '::' ||
    host === '::1' ||
    /^f[cd]/.test(host) || // unique local
    /^fe[89ab]/.test(host) || // link-local
    /^fe[c-f]/.test(host) || // site-local (deprecated)
    host.startsWith('ff') // multicast
  );
}

/**
 * True for hosts a webhook must never call: they would let a tenant probe
 * the platform's own network. `hostname` is a WHATWG-parsed URL hostname,
 * so numeric forms such as `2130706433` already read `127.0.0.1`.
 *
 * Registration-time only: DNS can later point a public name at a private
 * address, so the delivery worker must check the resolved IP again.
 */
export function isInternalHost(hostname: string): boolean {
  // `localhost.` (trailing dot) is the same host as `localhost`.
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (
    host === '' ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    // Single-label names ("intranet") resolve on the local network.
    (!host.includes('.') && isIP(host) === 0)
  ) {
    return true;
  }
  const kind = isIP(host);
  if (kind === 4) {
    return isInternalIPv4(host);
  }
  if (kind === 6) {
    return isInternalIPv6(host);
  }
  return false;
}
