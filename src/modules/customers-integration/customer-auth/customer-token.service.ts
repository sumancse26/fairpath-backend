import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtSigner, type Duration } from '@nestjs/authentication';
import { createHash, createHmac } from 'node:crypto';
import { parseDurationMs } from '../../../common/utils/duration.js';
import { CUSTOMER_TOKEN_TYPE } from './customer-auth.constants.js';

const DEFAULT_CUSTOMER_TOKEN_TTL = '1h';

/**
 * Signing key for customer tokens: CUSTOMER_JWT_SECRET, else derived from
 * JWT_SECRET. It must differ from the staff key: the staff verifier checks no
 * audience, so with one shared key a customer token for identity 5 would be
 * accepted as staff user 5. The app refuses to start in that case.
 */
export function customerSigningKey(config: ConfigService): string {
  const staffKey = config.getOrThrow<string>('JWT_SECRET');
  const explicit = config.get<string>('CUSTOMER_JWT_SECRET')?.trim();
  if (explicit && explicit === staffKey.trim()) {
    throw new Error('CUSTOMER_JWT_SECRET must differ from JWT_SECRET');
  }
  return (
    explicit ||
    createHmac('sha256', staffKey)
      .update('fairpath:customer-token')
      .digest('hex')
  );
}

/**
 * Signs customer access tokens.
 *
 * Customers use a different signing key than staff (derived from JWT_SECRET,
 * or CUSTOMER_JWT_SECRET when set). A customer token therefore fails
 * signature checks in the staff guard, and customer id 5 can never be
 * mistaken for staff user 5.
 */
@Injectable()
export class CustomerTokenService {
  readonly ttlMs: number;
  private readonly signer: JwtSigner;

  constructor(config: ConfigService) {
    const ttl =
      config.get<string>('CUSTOMER_JWT_EXPIRES_IN') ||
      DEFAULT_CUSTOMER_TOKEN_TTL;
    this.ttlMs = parseDurationMs(ttl);

    const key = customerSigningKey(config);
    const issuer = config.get<string>('JWT_ISSUER');

    this.signer = new JwtSigner({
      key,
      ...(issuer ? { issuer } : {}),
      audience: CUSTOMER_TOKEN_TYPE,
      ttl: ttl as Duration,
    });
  }

  /** A token for one identity, bound to one tenant. */
  issue(identityId: bigint, tenantId: bigint, profileId: bigint): string {
    return this.signer.sign({
      sub: identityId.toString(),
      typ: CUSTOMER_TOKEN_TYPE,
      tenantId: tenantId.toString(),
      profileId: profileId.toString(),
    });
  }

  /** What `customer_session.token_hash` stores. */
  static hash(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }
}
