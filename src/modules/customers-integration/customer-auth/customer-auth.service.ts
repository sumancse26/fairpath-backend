import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomInt } from 'node:crypto';
import { DatabaseService } from '../../../database/database.service.js';
import type { SendOtpDto, VerifyOtpDto } from '../dto/otp.dto.js';
import { OtpStore } from '../otp/otp.store.js';
import { OtpSender } from '../otp/otp.sender.js';
import { CustomerTokenService } from './customer-token.service.js';
import type { CustomerPrincipal } from './customer-auth.constants.js';
import {
  TenantResolver,
  type ResolvedTenant,
  type TenantHints,
} from './tenant-resolver.service.js';

/** SRS FR-B1: a code is valid for 5 minutes, 3 sends per email per 5 minutes, 3 guesses per code. */
const DEFAULT_OTP_TTL_SECONDS = 300;
const OTP_MAX_SENDS = 3;
const OTP_SEND_WINDOW_MS = 5 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 3;
const MIN_OTP_TTL_SECONDS = 60;
const MAX_OTP_TTL_SECONDS = 3600;

/**
 * OTP_TTL_SECONDS, kept within 1 minute to 1 hour. A typo, zero or a negative
 * value would otherwise produce codes that are dead on arrival or never die.
 */
export function readOtpTtlSeconds(raw: unknown): number {
  const text = typeof raw === 'string' ? raw.trim() : raw;
  // An empty or blank value means "not set"; Number('  ') would be 0.
  if (text === undefined || text === null || text === '') {
    return DEFAULT_OTP_TTL_SECONDS;
  }
  const value = Number(text);
  if (!Number.isInteger(value)) {
    throw new Error(
      `OTP_TTL_SECONDS must be a whole number, got ${JSON.stringify(raw)}`,
    );
  }
  return Math.min(MAX_OTP_TTL_SECONDS, Math.max(MIN_OTP_TTL_SECONDS, value));
}

@Injectable()
export class CustomerAuthService {
  private readonly logger = new Logger(CustomerAuthService.name);
  private readonly ttlSeconds: number;

  constructor(
    private readonly otpStore: OtpStore,
    private readonly sender: OtpSender,
    private readonly config: ConfigService,
    private readonly db: DatabaseService,
    private readonly tokens: CustomerTokenService,
    private readonly tenants: TenantResolver,
  ) {
    this.ttlSeconds = readOtpTtlSeconds(config.get('OTP_TTL_SECONDS'));
  }

  /**
   * Sends a code for signing in to the tenant the request is for. The code is
   * bound to that tenant: one requested on tenant A's site does not work on B.
   */
  async sendOtp(dto: SendOtpDto, hints: TenantHints) {
    const tenant = await this.tenants.resolve(hints);
    await this.assertCanSignIn(tenant, dto.email);

    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');

    const issued = this.otpStore.issue(dto.email, {
      codeHash: this.hashCode(dto.email, code, tenant.id),
      ttlMs: this.ttlSeconds * 1000,
      maxSends: OTP_MAX_SENDS,
      windowMs: OTP_SEND_WINDOW_MS,
    });
    if (!issued.ok) {
      const retryAfter = Math.ceil(issued.retryAfterMs / 1000);
      throw new HttpException(
        `Too many OTP requests. Try again in ${retryAfter} seconds`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    try {
      await this.sender.send(dto.email, code, this.ttlSeconds, tenant.name);
    } catch (error) {
      // An undelivered code must not stay usable, and the client gets a
      // retryable answer instead of a bare 500.
      this.otpStore.revoke(dto.email);
      this.logger.error(
        `OTP email could not be sent: ${error instanceof Error ? error.message : String(error)}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw new ServiceUnavailableException(
        'Could not send the verification email. Please try again later',
      );
    }

    return { message: 'OTP sent successfully', expires_in: this.ttlSeconds };
  }

  /**
   * Checks the code, then signs the customer in to the tenant the request is
   * for: finds or creates the global identity and the tenant profile, and
   * opens a session bound to that tenant.
   */
  async verifyOtp(dto: VerifyOtpDto, hints: TenantHints) {
    // Resolve the tenant first so a bad request does not burn a guess.
    const tenant = await this.tenants.resolve(hints);
    const tenantId = tenant.id;
    await this.assertCanSignIn(tenant, dto.email);

    const result = this.otpStore.verify(dto.email, {
      codeHash: this.hashCode(dto.email, dto.otp, tenantId),
      maxAttempts: OTP_MAX_ATTEMPTS,
    });
    if (result === 'exhausted') {
      throw new HttpException(
        'Too many incorrect attempts. Request a new OTP',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (result !== 'ok') {
      throw new BadRequestException('Invalid or expired OTP');
    }

    const identity = await this.findOrCreateIdentity(dto.email);
    const profile = await this.profileFor(tenantId, identity);
    const session = this.newSession(
      identity.id,
      tenantId,
      profile.id,
      new Date(Date.now() + this.tokens.ttlMs),
    );
    await this.db.customerSession.create({ data: session.data });
    const { token } = session;

    return {
      token,
      identity: {
        id: Number(identity.id),
        phone: identity.phone,
        email: identity.email,
        full_name: identity.fullName,
        created_at: identity.createdAt.toISOString(),
      },
      profile: {
        id: Number(profile.id),
        tenant_id: Number(profile.tenantId),
        identity_id: Number(profile.identityId),
        display_name: profile.displayName,
        consent_marketing: profile.consentMarketing,
        consent_data_share: profile.consentDataShare,
        created_at: profile.createdAt.toISOString(),
        updated_at: profile.updatedAt.toISOString(),
      },
    };
  }

  /**
   * Moves a signed-in customer to another operator: same person, that
   * operator's profile. The new session ends when the old one would have, so
   * switching never extends a login.
   */
  async switchTenant(
    customer: CustomerPrincipal,
    token: string,
    tenantId: number,
  ): Promise<{ token: string }> {
    const tenant = await this.tenants.resolve({ tenantId: String(tenantId) });
    const current = await this.db.customerSession.findFirst({
      where: {
        tokenHash: CustomerTokenService.hash(token),
        identityId: customer.identityId,
      },
      select: { id: true, expiresAt: true },
    });
    const identity = await this.db.customerIdentity.findUnique({
      where: { id: customer.identityId },
      select: { id: true, email: true, fullName: true },
    });
    if (!current || !identity?.email) {
      throw new UnauthorizedException('Please sign in again');
    }
    await this.assertCanSignIn(tenant, identity.email);

    const profile = await this.profileFor(tenant.id, identity);
    const session = this.newSession(
      identity.id,
      tenant.id,
      profile.id,
      current.expiresAt,
    );
    await this.db.$transaction([
      this.db.customerSession.create({ data: session.data }),
      this.db.customerSession.deleteMany({ where: { id: current.id } }),
    ]);
    return { token: session.token };
  }

  /** The person's profile with an operator, created with no consents on first use. */
  private profileFor(
    tenantId: bigint,
    identity: { id: bigint; fullName: string },
  ) {
    return this.db.customerProfile.upsert({
      where: { tenantId_identityId: { tenantId, identityId: identity.id } },
      update: {},
      create: {
        tenantId,
        identityId: identity.id,
        displayName: identity.fullName,
        consentMarketing: false,
        consentDataShare: false,
      },
    });
  }

  /** A token and the session row that makes it valid. */
  private newSession(
    identityId: bigint,
    tenantId: bigint,
    profileId: bigint,
    expiresAt: Date | null,
  ) {
    const token = this.tokens.issue(identityId, tenantId, profileId);
    const tokenHash = CustomerTokenService.hash(token);
    return { token, data: { identityId, tenantId, tokenHash, expiresAt } };
  }

  /** Ends one session; the token stops working at once. */
  async logout(token: string): Promise<void> {
    await this.db.customerSession.deleteMany({
      where: { tokenHash: CustomerTokenService.hash(token) },
    });
  }

  /**
   * The identity for this email, matched case-insensitively so rows written
   * with another casing (imports, older data) are reused, not duplicated.
   * A concurrent create of the same email loses on the unique index; the
   * winner's row is then read back.
   */
  private async findOrCreateIdentity(email: string) {
    const where = { email: { equals: email, mode: 'insensitive' as const } };
    const existing = await this.db.customerIdentity.findFirst({
      where,
      orderBy: { id: 'asc' },
    });
    if (existing) {
      return existing;
    }
    try {
      return await this.db.customerIdentity.create({
        data: { email, fullName: email.split('@')[0]!.slice(0, 100) },
      });
    } catch (error) {
      if ((error as { code?: string } | null)?.code === 'P2002') {
        const winner = await this.db.customerIdentity.findFirst({ where });
        if (winner) {
          return winner;
        }
      }
      throw error;
    }
  }

  /**
   * A suspended tenant is read-only (SRS FR-A1): its existing customers may
   * sign in to see their bookings, but nobody new can join. Checked before a
   * code is sent, so no email goes out for a sign-in that would be refused.
   */
  private async assertCanSignIn(
    tenant: ResolvedTenant,
    email: string,
  ): Promise<void> {
    if (tenant.status !== 'SUSPENDED') {
      return;
    }
    const existing = await this.db.customerProfile.findFirst({
      where: {
        tenantId: tenant.id,
        identity: { email: { equals: email, mode: 'insensitive' } },
      },
      select: { id: true },
    });
    if (!existing) {
      throw new ForbiddenException(
        'This operator is not accepting new customers at the moment',
      );
    }
  }

  /**
   * Keyed hash bound to the email and the tenant, so a leaked store reveals
   * no codes and a code works only on the tenant it was requested for.
   */
  hashCode(email: string, code: string, tenantId: bigint): string {
    return createHmac('sha256', this.config.getOrThrow<string>('JWT_SECRET'))
      .update(`${tenantId}:${email}:${code}`)
      .digest('hex');
  }
}
