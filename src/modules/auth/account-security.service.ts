import {
  BadRequestException,
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { DatabaseService } from '../../database/database.service.js';
import { AuthService } from './auth.service.js';
import {
  matchTotp,
  newTotpSecret,
  openTotpSecret,
  otpauthUrl,
  sealTotpSecret,
} from './totp.js';

const PASSWORD_SALT_ROUNDS = 10;

/** What a signed-in staff member may change about their own sign-in. */
@Injectable()
export class AccountSecurityService {
  constructor(
    private readonly db: DatabaseService,
    private readonly auth: AuthService,
  ) {}

  /** Ends every session, including the one making the call. */
  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
  ): Promise<void> {
    const user = await this.load(userId);
    await this.assertPassword(user, currentPassword);
    if (currentPassword === newPassword) {
      throw new BadRequestException('Choose a different password');
    }
    await this.db.staffUser.update({
      where: { id: user.id },
      data: {
        passwordHash: await bcrypt.hash(newPassword, PASSWORD_SALT_ROUNDS),
      },
    });
    await this.auth.endSessions(userId);
  }

  async mfaStatus(userId: string): Promise<{ enabled: boolean }> {
    const user = await this.load(userId);
    return { enabled: user.mfaEnabled };
  }

  /** A new secret; MFA stays off until a code from it is confirmed. */
  async setupMfa(
    userId: string,
    password: string,
  ): Promise<{ secret: string; otpauth_url: string }> {
    const user = await this.load(userId);
    // A stolen access token alone must not be able to enrol its own phone.
    await this.assertPassword(user, password);
    if (user.mfaEnabled) {
      throw new ConflictException('Two-step verification is already on');
    }
    const secret = newTotpSecret();
    await this.db.staffUser.update({
      where: { id: user.id },
      data: { mfaSecret: sealTotpSecret(secret), mfaLastStep: null },
    });
    return { secret, otpauth_url: otpauthUrl(secret, user.email ?? '') };
  }

  async confirmMfa(userId: string, code: string): Promise<void> {
    const user = await this.load(userId);
    if (user.mfaEnabled) {
      throw new ConflictException('Two-step verification is already on');
    }
    const step = user.mfaSecret
      ? matchTotp(openTotpSecret(user.mfaSecret), code)
      : null;
    if (step === null) {
      throw new BadRequestException('That code is not correct');
    }
    await this.db.staffUser.update({
      where: { id: user.id },
      data: { mfaEnabled: true, mfaLastStep: BigInt(step) },
    });
  }

  async disableMfa(
    userId: string,
    password: string,
    code: string,
  ): Promise<void> {
    const user = await this.load(userId);
    await this.assertPassword(user, password);
    if (!user.mfaEnabled || !user.mfaSecret) {
      throw new ConflictException('Two-step verification is not on');
    }
    if (matchTotp(openTotpSecret(user.mfaSecret), code) === null) {
      throw new BadRequestException('That code is not correct');
    }
    await this.db.staffUser.update({
      where: { id: user.id },
      data: { mfaEnabled: false, mfaSecret: null, mfaLastStep: null },
    });
  }

  private async load(userId: string) {
    const user = await this.db.staffUser.findUnique({
      where: { id: BigInt(userId) },
      select: {
        id: true,
        email: true,
        passwordHash: true,
        mfaEnabled: true,
        mfaSecret: true,
      },
    });
    if (!user) {
      throw new UnauthorizedException('Authentication required');
    }
    return user;
  }

  /** 400, not 401: the session is fine, only the typed password is wrong. */
  private async assertPassword(
    user: { passwordHash: string | null },
    password: string,
  ): Promise<void> {
    if (
      !user.passwordHash ||
      !(await bcrypt.compare(password, user.passwordHash))
    ) {
      throw new BadRequestException('Your password is not correct');
    }
  }
}
