import { isIP } from 'node:net';

/** Pure rules for Cluster G (supplier connections and mappings). */

const MAX_ENDPOINT_LENGTH = 2048;
export const MAX_CONFIG_BYTES = 8 * 1024;
const MAX_CONFIG_DEPTH = 5;

// ------------------------------------------------------------- endpoint

function privateV4(host: string): boolean {
  const [a = 0, b = 0] = host.split('.').map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    (a === 169 && b === 254) || // link-local, cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224 // multicast and reserved
  );
}

function privateV6(host: string): boolean {
  if (host === '::' || host === '::1') {
    return true;
  }
  const first = host.split(':')[0] ?? '';
  if (/^f[cd]/.test(first) || /^fe[89ab]/.test(first)) {
    return true; // unique-local fc00::/7, link-local fe80::/10
  }
  // IPv4-mapped (::ffff:a.b.c.d, which the URL parser rewrites to hex groups).
  const dotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(host);
  if (dotted) {
    return privateV4(dotted[1]!);
  }
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  if (hex) {
    const hi = parseInt(hex[1]!, 16);
    const lo = parseInt(hex[2]!, 16);
    return privateV4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  return false;
}

/** Whether a host name or IP literal points inside a private network. */
export function isPrivateHost(hostname: string): boolean {
  const host = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }
  const kind = isIP(host);
  if (kind === 4) {
    return privateV4(host);
  }
  return kind === 6 ? privateV6(host) : false;
}

/**
 * Checks a supplier base URL and returns it normalised, or the reason it is
 * refused. No credentials, query or fragment may be in it (put them in
 * `config`, where they are masked on read). In production it must be HTTPS and
 * must not point at a private network, so a connection cannot be used to reach
 * internal services (SSRF). Names are checked as written: a public name that
 * resolves to a private address must be blocked where requests are sent.
 */
export function checkEndpoint(
  raw: string,
  production: boolean,
): { url: string } | { problem: string } {
  if (raw.length > MAX_ENDPOINT_LENGTH) {
    return { problem: `must be at most ${MAX_ENDPOINT_LENGTH} characters` };
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { problem: 'must be an absolute URL such as https://host/v1' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { problem: 'must use http or https' };
  }
  if (production && parsed.protocol !== 'https:') {
    return { problem: 'must use https' };
  }
  if (parsed.username || parsed.password) {
    return { problem: 'must not contain credentials; put them in config' };
  }
  if (parsed.search || parsed.hash) {
    return { problem: 'must not contain a query string or fragment' };
  }
  if (production && isPrivateHost(parsed.hostname)) {
    return { problem: 'must not point at a private or local address' };
  }
  const path = parsed.pathname.replace(/\/+$/, '');
  return { url: `${parsed.origin}${path}` };
}

// ---------------------------------------------------------------- config

const SENSITIVE_KEY =
  /(secret|passw(or)?d|token|api[-_]?key|authorization|credential|private[-_]?key)/i;

/** Copy of `value` with the contents of credential-looking keys masked, at any depth. */
export function redactSecrets(value: unknown, depth = 0): unknown {
  if (depth > MAX_CONFIG_DEPTH + 1) {
    return null;
  }
  if (Array.isArray(value)) {
    return value.map((v) => redactSecrets(v, depth + 1));
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        SENSITIVE_KEY.test(k) && v !== null && v !== undefined
          ? '***'
          : redactSecrets(v, depth + 1),
      ]),
    );
  }
  return value;
}

function depthOf(value: unknown): number {
  if (value === null || typeof value !== 'object') {
    return 0;
  }
  const children = Array.isArray(value) ? value : Object.values(value);
  return 1 + Math.max(0, ...children.map(depthOf));
}

/** Why an adapter config cannot be stored, or null. */
export function configProblem(config: unknown): string | null {
  if (config === null || typeof config !== 'object' || Array.isArray(config)) {
    return 'must be an object';
  }
  if (Buffer.byteLength(JSON.stringify(config)) > MAX_CONFIG_BYTES) {
    return `must be at most ${MAX_CONFIG_BYTES} bytes`;
  }
  if (depthOf(config) > MAX_CONFIG_DEPTH) {
    return `must be nested at most ${MAX_CONFIG_DEPTH} levels`;
  }
  return null;
}

// ------------------------------------------------------------------ plan

/**
 * The `max_connections` limit in the plan feature's config. `null` means no
 * limit (an explicit null, or a plan that sets none).
 */
export function connectionLimit(config: unknown): number | null {
  const raw = (config as { max_connections?: unknown } | null)?.max_connections;
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 0
    ? raw
    : null;
}
