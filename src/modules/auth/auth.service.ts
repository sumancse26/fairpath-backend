import {
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { TokenService } from '@nestjs/authentication';
import { DatabaseService } from '../../database/database.service.js';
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
  constructor(
    private readonly db: DatabaseService,
    private readonly tokenService: TokenService,
  ) {}

  async login(dto: LoginDto, ip?: string): Promise<AuthTokensResponse> {
    const email = dto.email.trim().toLowerCase();
    const user = await this.findStaffUser(
      { email },
      ACTIVE_MEMBERSHIP_STATUS_ID,
    );

    if (!user || !user.passwordHash) {
      await bcrypt.compare(dto.password, TIMING_DUMMY_HASH);
      throw new UnauthorizedException('Invalid email or password');
    }

    if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
      throw new HttpException(
        'Too many failed attempts. Try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const valid = await bcrypt.compare(dto.password, user.passwordHash);
    if (!valid) {
      await this.recordFailedLogin(user.id);
      throw new UnauthorizedException('Invalid email or password');
    }

    // Checked after the password so account state is not revealed to guessers.
    if (BigInt(user.statusId) !== ACTIVE_STAFF_STATUS_ID) {
      throw new UnauthorizedException('Account is inactive or suspended');
    }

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

  async refresh(refreshToken: string): Promise<RefreshTokenResponse> {
    try {
      const tokens = await this.tokenService.refresh(refreshToken);
      return {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        expiresIn: tokens.expiresIn,
      };
    } catch {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }
  }

  async logout(refreshToken: string): Promise<void> {
    try {
      await this.tokenService.revoke(refreshToken);
    } catch {
      // Token already revoked or expired: logout is idempotent.
    }
  }

  async validateUserById(id: string): Promise<AuthUser | null> {
    try {
      const user = await this.findStaffUser(
        { id: BigInt(id) },
        ACTIVE_MEMBERSHIP_STATUS_ID,
      );

      if (!user || !user.email) {
        return null;
      }

      if (BigInt(user.statusId) !== ACTIVE_STAFF_STATUS_ID) {
        return null;
      }

      return this.toAuthUser(user);
    } catch {
      return null;
    }
  }

  private async findStaffUser(
    where: { email: string } | { id: bigint },
    activeMembershipId: bigint,
  ): Promise<StaffUserRecord | null> {
    return (await this.db.staffUser.findUnique({
      where,
      include: {
        tenant: { select: { name: true } },
        memberships: {
          where: { statusId: activeMembershipId },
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

  private toAuthUser(user: StaffUserRecord): AuthUser {
    const isSuperAdmin = user.memberships.some((m) => m.tenantId === null);
    const primary = user.memberships[0] ?? null;

    return {
      id: user.id.toString(),
      email: user.email ?? '',
      fullName: user.fullName,
      phone: user.phone,
      status: user.statusId.toString(),
      isSuperAdmin,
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
