import {
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { TokenService } from '@nestjs/authentication';
import { DatabaseService } from '../../database/database.service.js';
import { TtlCache } from '../../common/utils/ttl-cache.js';
import type { LoginDto } from './dto/login.dto.js';
import type {
  AuthTokensResponse,
  AuthUser,
  JwtPayload,
  RefreshTokenResponse,
  StaffUserRecord,
} from './types/auth.types.js';

const ACTIVE_STAFF_STATUS_ID = 15n;
const ACTIVE_MEMBERSHIP_STATUS_ID = 20n;
/** The seeded system role `platform super admin`. */
const PLATFORM_SUPER_ADMIN_ROLE_ID = 1n;

/**
 * How long a request may reuse the user loaded by an earlier request. Every
 * authenticated call needs the user; reloading it each time is the main cost
 * of the guard. Suspensions reach the guard within this window, and refresh
 * always checks the database directly. Set AUTH_USER_CACHE_TTL_MS=0 to disable.
 */
const DEFAULT_USER_CACHE_TTL_MS = 5_000;

const MAX_FAILED_LOGIN_ATTEMPTS = 5;
const LOCKOUT_DURATION_MS = 15 * 60 * 1000;

/**
 * Valid bcrypt hash of a random string. Compared against when the account does
 * not exist so response time does not reveal which emails are registered.
 */
const TIMING_DUMMY_HASH =
  '$2b$10$6Calpetz2uKUFbcjiRjUluVoW8wzEfZWd1OR483i9p7PC.jVQfqem';

@Injectable()
export class AuthService {
  private readonly userCache = new TtlCache<string, AuthUser | null>(
    Number(process.env.AUTH_USER_CACHE_TTL_MS ?? DEFAULT_USER_CACHE_TTL_MS),
  );

  constructor(
    private readonly db: DatabaseService,
    private readonly tokenService: TokenService,
  ) {}

  async login(dto: LoginDto, ip?: string): Promise<AuthTokensResponse> {
    const user = await this.authenticate(dto);

    await this.db.staffUser.update({
      where: { id: user.id },
      data: {
        lastLoginAt: new Date(),
        lastLoginIp: ip ?? null,
        failedLoginAttempts: 0,
        lockedUntil: null,
      },
    });

    const authUser = this.toAuthUser(user);
    this.userCache.delete(authUser.id);
    const tokens = await this.tokenService.issue(authUser.id, {
      claims: this.buildClaims(authUser),
      method: 'password',
    });

    return {
      user: authUser,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken ?? '',
      expiresIn: tokens.expiresIn,
    };
  }

  /**
   * Rotates the refresh token, then confirms the account is still allowed to
   * sign in. A suspended or removed user loses every session on the spot.
   * Database errors propagate (500) so an outage never signs anyone out.
   */
  async refresh(refreshToken: string): Promise<RefreshTokenResponse> {
    let tokens;
    try {
      tokens = await this.tokenService.refresh(refreshToken);
    } catch {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    const userId = this.subjectOf(tokens.accessToken);
    const user = userId ? await this.loadActiveUser(BigInt(userId)) : null;
    if (!user) {
      if (userId) {
        this.userCache.delete(userId);
        await this.tokenService.revokeAll(userId);
      }
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    return {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresIn: tokens.expiresIn,
    };
  }

  async logout(refreshToken: string): Promise<void> {
    try {
      await this.tokenService.revoke(refreshToken);
    } catch {
      // Token already revoked or expired: logout is idempotent.
    }
  }

  /**
   * Resolves the user behind a verified token; `null` when no longer valid.
   * Runs on every authenticated request, so results are cached briefly.
   */
  async validateUserById(id: string): Promise<AuthUser | null> {
    try {
      return await this.userCache.getOrLoad(id, async () => {
        const user = await this.loadActiveUser(BigInt(id));
        return user ? this.toAuthUser(user) : null;
      });
    } catch {
      return null;
    }
  }

  /** The user if they exist, are active and can sign in; otherwise `null`. */
  private async loadActiveUser(id: bigint): Promise<StaffUserRecord | null> {
    const user = await this.findStaffUser({ id });
    return user?.email && this.isActive(user) ? user : null;
  }

  /** The `sub` of a token this service just signed (no verification needed). */
  private subjectOf(accessToken: string): string | null {
    try {
      const payload = accessToken.split('.')[1] ?? '';
      const { sub } = JSON.parse(
        Buffer.from(payload, 'base64url').toString('utf8'),
      ) as { sub?: unknown };
      return typeof sub === 'string' && /^\d+$/.test(sub) ? sub : null;
    } catch {
      return null;
    }
  }

  /**
   * Verifies the credentials and returns the staff user.
   *
   * Order matters: the password is checked before the account state is
   * revealed, and unknown emails cost the same as wrong passwords.
   */
  private async authenticate(dto: LoginDto): Promise<StaffUserRecord> {
    const email = dto.email.trim().toLowerCase();
    const user = await this.findStaffUser({ email });

    if (!user?.passwordHash) {
      await bcrypt.compare(dto.password, TIMING_DUMMY_HASH);
      throw new UnauthorizedException('Invalid email or password');
    }

    this.assertNotLocked(user);

    const passwordMatches = await bcrypt.compare(
      dto.password,
      user.passwordHash,
    );
    if (!passwordMatches) {
      await this.recordFailedLogin(user.id);
      throw new UnauthorizedException('Invalid email or password');
    }

    if (!this.isActive(user)) {
      throw new UnauthorizedException('Account is inactive or suspended');
    }
    return user;
  }

  private assertNotLocked(user: StaffUserRecord): void {
    if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
      throw new HttpException(
        'Too many failed attempts. Try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private isActive(user: StaffUserRecord): boolean {
    return BigInt(user.statusId) === ACTIVE_STAFF_STATUS_ID;
  }

  private async findStaffUser(
    where: { email: string } | { id: bigint },
  ): Promise<StaffUserRecord | null> {
    return (await this.db.staffUser.findUnique({
      where,
      include: {
        tenant: { select: { name: true } },
        memberships: {
          where: { statusId: ACTIVE_MEMBERSHIP_STATUS_ID },
          // Deterministic "primary" membership, shared by every service.
          orderBy: { id: 'asc' },
          include: {
            role: { select: { id: true, name: true } },
            tenant: { select: { id: true, name: true } },
          },
        },
      },
    })) as StaffUserRecord | null;
  }

  /** Counts a failed attempt and locks the account once the limit is hit. */
  private async recordFailedLogin(userId: bigint): Promise<void> {
    const { failedLoginAttempts } = await this.db.staffUser.update({
      where: { id: userId },
      data: { failedLoginAttempts: { increment: 1 } },
      select: { failedLoginAttempts: true },
    });

    if (failedLoginAttempts >= MAX_FAILED_LOGIN_ATTEMPTS) {
      await this.db.staffUser.update({
        where: { id: userId },
        data: {
          failedLoginAttempts: 0,
          lockedUntil: new Date(Date.now() + LOCKOUT_DURATION_MS),
        },
      });
    }
  }

  /** The first active membership is the user's primary scope. */
  private toAuthUser(user: StaffUserRecord): AuthUser {
    const primary = user.memberships[0] ?? null;

    return {
      id: user.id.toString(),
      email: user.email ?? '',
      fullName: user.fullName,
      phone: user.phone,
      status: user.statusId.toString(),
      // Platform-level means a tenant-less membership AND the platform super
      // admin role; a tenant-less membership alone grants nothing.
      isSuperAdmin: user.memberships.some(
        (m) => m.tenantId === null && m.roleId === PLATFORM_SUPER_ADMIN_ROLE_ID,
      ),
      roleId: primary?.roleId?.toString() ?? null,
      roleName: primary?.role?.name ?? null,
      tenantId:
        primary?.tenantId?.toString() ?? user.tenantId?.toString() ?? null,
      tenantName: primary?.tenant?.name ?? user.tenant?.name ?? null,
      branchId: primary?.branchId?.toString() ?? null,
    };
  }

  private buildClaims(user: AuthUser): Omit<JwtPayload, 'sub'> {
    return {
      email: user.email,
      roleId: user.roleId,
      tenantId: user.tenantId,
      branchId: user.branchId,
      isSuperAdmin: user.isSuperAdmin,
    };
  }
}
