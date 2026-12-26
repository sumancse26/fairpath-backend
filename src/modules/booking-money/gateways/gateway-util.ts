import {
  BadGatewayException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

/** Default wait for a provider. */
const TIMEOUT_MS = 20_000;

/** Reads a required setting; a provider that is half configured cannot be used. */
export function requireSetting(config: ConfigService, name: string): string {
  const value = config.get<string>(name)?.trim();
  if (!value) {
    throw new ServiceUnavailableException(
      `Payment gateway is not configured (${name})`,
    );
  }
  return value;
}

/** The public URL of one of our routes, for a provider to call back. */
export function callbackUrl(config: ConfigService, path: string): string {
  const base = requireSetting(config, 'PUBLIC_API_URL').replace(/\/+$/, '');
  const version = config.get<string>('API_VERSION') || '1';
  return `${base}/api/v${version}/${path}`;
}

/**
 * Calls a provider and parses its JSON. Errors never carry the URL or body,
 * which may hold credentials.
 */
export async function requestJson(
  provider: string,
  url: string,
  init: RequestInit = {},
  timeoutMs = TIMEOUT_MS,
): Promise<Record<string, unknown>> {
  try {
    const response = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body: unknown = await response.json();
    if (body && typeof body === 'object') {
      return body as Record<string, unknown>;
    }
  } catch {
    // Reported below.
  }
  throw new BadGatewayException(`${provider} did not give a usable response`);
}

export function text(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number'
    ? String(value)
    : '';
}

/** Both providers take and return taka with two decimals; we store poisha. */
export function toTaka(minor: number): string {
  const poisha = String(minor % 100).padStart(2, '0');
  return `${Math.floor(minor / 100)}.${poisha}`;
}

/** Null when the text is not an exact amount in poisha. */
export function toMinor(value: unknown): bigint | null {
  const match = /^(\d+)(?:\.(\d{1,2})0*)?$/.exec(text(value).trim());
  if (!match) {
    return null;
  }
  return BigInt(match[1]!) * 100n + BigInt((match[2] ?? '').padEnd(2, '0'));
}

export function assertTaka(currency: string): void {
  if (currency !== 'BDT') {
    throw new UnprocessableEntityException(
      'This payment method only takes BDT',
    );
  }
}
