import { beforeEach, describe, expect, it, vi } from 'vitest';
import bcrypt from 'bcryptjs';
import { AuthService } from './auth.service.js';
import { base32Decode, sealTotpSecret, totpCode } from './totp.js';

describe('AuthService', () => {
  let authService: AuthService;
  let mockDb: any;
  let mockTokenService: any;

  const mockActiveStaffDtl = { id: 15n };
  const mockActiveMembershipDtl = { id: 20n };

  beforeEach(() => {
    mockDb = {
      lookupDtl: {
        findUnique: vi.fn((args) => {
          if (args.where.id === 15n) return Promise.resolve(mockActiveStaffDtl);
          if (args.where.id === 20n)
            return Promise.resolve(mockActiveMembershipDtl);
          return Promise.resolve(null);
        }),
      },
      staffUser: {
        findUnique: vi.fn(),
        update: vi.fn(),
      },
    };

    mockTokenService = {
      issue: vi.fn(),
      refresh: vi.fn(),
      revoke: vi.fn(),
      revokeAll: vi.fn(),
    };

    authService = new AuthService(mockDb as any, mockTokenService as any);
  });

  describe('login', () => {
    it('throws if user not found', async () => {
      mockDb.staffUser.findUnique.mockResolvedValue(null);

      await expect(
        authService.login({ email: 'unknown@test.com', password: 'pass' }),
      ).rejects.toThrow('Invalid email or password');
    });

    it('throws if account statusId does not match active status id', async () => {
      mockDb.staffUser.findUnique.mockResolvedValue({
        id: 1n,
        email: 'user@test.com',
        passwordHash: await bcrypt.hash('pass', 4),
        statusId: 99n, // inactive (not 15n)
        memberships: [],
      });

      await expect(
        authService.login({ email: 'user@test.com', password: 'pass' }),
      ).rejects.toThrow('Account is inactive or suspended');
    });

    it('does not reveal account status to a wrong password', async () => {
      mockDb.staffUser.findUnique.mockResolvedValue({
        id: 1n,
        email: 'user@test.com',
        passwordHash: await bcrypt.hash('pass', 4),
        statusId: 99n,
        memberships: [],
      });
      mockDb.staffUser.update.mockResolvedValue({ failedLoginAttempts: 1 });

      await expect(
        authService.login({ email: 'user@test.com', password: 'wrong' }),
      ).rejects.toThrow('Invalid email or password');
    });

    const account = async (extra: object = {}) => ({
      id: 1n,
      email: 'user@test.com',
      passwordHash: await bcrypt.hash('pass', 4),
      statusId: 15n,
      memberships: [],
      ...extra,
    });
    const attempt = (password: string, ip = '10.0.0.1', code?: string) =>
      authService.login({ email: 'user@test.com', password, code }, ip);

    it('answers a locked account like a wrong password', async () => {
      mockDb.staffUser.findUnique.mockResolvedValue(
        await account({ lockedUntil: new Date(Date.now() + 60_000) }),
      );

      await expect(attempt('pass')).rejects.toThrow(
        'Invalid email or password',
      );
      expect(mockDb.staffUser.update).not.toHaveBeenCalled();
    });

    it('locks an address after five failures, not the owner elsewhere', async () => {
      mockDb.staffUser.findUnique.mockResolvedValue(await account());
      mockDb.staffUser.update.mockResolvedValue({ failedLoginAttempts: 1 });
      for (let i = 0; i < 5; i++) {
        await expect(attempt('wrong')).rejects.toThrow('Invalid email');
      }

      await expect(attempt('pass')).rejects.toThrow('Too many failed attempts');
      mockTokenService.issue.mockResolvedValue({ accessToken: 'a' });
      await expect(attempt('pass', '10.0.0.2')).resolves.toBeDefined();
    });

    it('locks unknown emails the same way', async () => {
      mockDb.staffUser.findUnique.mockResolvedValue(null);
      for (let i = 0; i < 5; i++) {
        await expect(attempt('wrong')).rejects.toThrow('Invalid email');
      }

      await expect(attempt('wrong')).rejects.toThrow(
        'Too many failed attempts',
      );
    });

    it('locks the account at the account-wide ceiling', async () => {
      mockDb.staffUser.findUnique.mockResolvedValue(await account());
      mockDb.staffUser.update.mockResolvedValue({ failedLoginAttempts: 50 });

      await expect(attempt('wrong')).rejects.toThrow('Invalid email');
      expect(mockDb.staffUser.update).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: { failedLoginAttempts: 0, lockedUntil: expect.any(Date) },
        }),
      );
    });

    describe('with two-step verification', () => {
      const secret = 'JBSWY3DPEHPK3PXP';
      const withMfa = async () => {
        process.env.JWT_SECRET ||= 'x'.repeat(32);
        mockDb.staffUser.findUnique.mockResolvedValue(
          await account({
            mfaEnabled: true,
            mfaSecret: sealTotpSecret(secret),
          }),
        );
        mockDb.staffUser.update.mockResolvedValue({ failedLoginAttempts: 1 });
        mockTokenService.issue.mockResolvedValue({ accessToken: 'a' });
      };
      const current = () =>
        totpCode(base32Decode(secret), Math.floor(Date.now() / 30_000));

      it('issues nothing on the password alone', async () => {
        await withMfa();
        await expect(attempt('pass')).rejects.toMatchObject({ status: 428 });
        expect(mockTokenService.issue).not.toHaveBeenCalled();
      });

      it('accepts a fresh code', async () => {
        await withMfa();
        mockDb.staffUser.updateMany = vi.fn().mockResolvedValue({ count: 1 });
        await expect(
          attempt('pass', '10.0.0.1', current()),
        ).resolves.toBeDefined();
      });

      it('refuses a code used before', async () => {
        await withMfa();
        mockDb.staffUser.updateMany = vi.fn().mockResolvedValue({ count: 0 });
        await expect(attempt('pass', '10.0.0.1', current())).rejects.toThrow(
          'That code is not correct',
        );
        expect(mockTokenService.issue).not.toHaveBeenCalled();
      });
    });

    it('throws on wrong password', async () => {
      const hash = await bcrypt.hash('correct', 10);
      mockDb.staffUser.findUnique.mockResolvedValue({
        id: 1n,
        email: 'user@test.com',
        passwordHash: hash,
        statusId: 15n,
        memberships: [],
      });
      mockDb.staffUser.update.mockResolvedValue({ failedLoginAttempts: 1 });

      await expect(
        authService.login({ email: 'user@test.com', password: 'wrong' }),
      ).rejects.toThrow('Invalid email or password');
    });

    it('returns tokens and user on success with active statusId', async () => {
      const hash = await bcrypt.hash('Secret@123', 10);
      mockDb.staffUser.findUnique.mockResolvedValue({
        id: 1n,
        email: 'admin@fairpath.com',
        passwordHash: hash,
        fullName: 'Admin User',
        phone: null,
        statusId: 15n,
        memberships: [
          {
            id: 10n,
            tenantId: 2n,
            branchId: 3n,
            roleId: 5n,
            statusId: 20n,
            role: { id: 5n, name: 'Admin' },
            tenant: { id: 2n, name: 'Acme Corp' },
          },
        ],
      });
      mockDb.staffUser.update.mockResolvedValue({});
      mockTokenService.issue.mockResolvedValue({
        accessToken: 'access-123',
        refreshToken: 'refresh-456',
        expiresIn: 900,
      });

      const result = await authService.login(
        { email: 'admin@fairpath.com', password: 'Secret@123' },
        '127.0.0.1',
      );

      expect(result.accessToken).toBe('access-123');
      expect(result.refreshToken).toBe('refresh-456');
      expect(result.user.email).toBe('admin@fairpath.com');
      expect(result.user.status).toBe('15');
      expect(result.user.roleId).toBe('5');
      expect(result.user.tenantId).toBe('2');
      expect(result.user.branchId).toBe('3');
      expect(result.user.isSuperAdmin).toBe(false);

      expect(mockDb.staffUser.update).toHaveBeenCalledWith({
        where: { id: 1n },
        data: {
          lastLoginAt: expect.any(Date),
          lastLoginIp: '127.0.0.1',
          failedLoginAttempts: 0,
          lockedUntil: null,
        },
      });

      expect(mockTokenService.issue).toHaveBeenCalledWith('1', {
        claims: {
          email: 'admin@fairpath.com',
          roleId: '5',
          tenantId: '2',
          branchId: '3',
          isSuperAdmin: false,
        },
        method: 'password',
      });
    });
  });

  describe('refresh', () => {
    const jwtFor = (sub: string) =>
      `h.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.s`;
    const rotated = (sub = '1') => ({
      accessToken: jwtFor(sub),
      refreshToken: 'new-refresh',
      expiresIn: 900,
    });
    const activeUser = {
      id: 1n,
      email: 'user@test.com',
      statusId: 15n,
      memberships: [],
    };

    it('returns new tokens for an active user', async () => {
      mockTokenService.refresh.mockResolvedValue(rotated());
      mockDb.staffUser.findUnique.mockResolvedValue(activeUser);

      const result = await authService.refresh('old-token');
      expect(result.accessToken).toBe(rotated().accessToken);
      expect(result.refreshToken).toBe('new-refresh');
      expect(mockTokenService.revokeAll).not.toHaveBeenCalled();
    });

    it('throws on invalid token', async () => {
      mockTokenService.refresh.mockRejectedValue(new Error('bad'));

      await expect(authService.refresh('invalid')).rejects.toThrow(
        'Invalid or expired refresh token',
      );
    });

    it('revokes every session of a suspended user', async () => {
      mockTokenService.refresh.mockResolvedValue(rotated());
      mockDb.staffUser.findUnique.mockResolvedValue({
        ...activeUser,
        statusId: 99n,
      });

      await expect(authService.refresh('old-token')).rejects.toThrow(
        'Invalid or expired refresh token',
      );
      expect(mockTokenService.revokeAll).toHaveBeenCalledWith('1');
    });

    it('revokes sessions of a deleted user', async () => {
      mockTokenService.refresh.mockResolvedValue(rotated());
      mockDb.staffUser.findUnique.mockResolvedValue(null);

      await expect(authService.refresh('old-token')).rejects.toThrow(
        'Invalid or expired refresh token',
      );
      expect(mockTokenService.revokeAll).toHaveBeenCalledWith('1');
    });

    it('does not sign anyone out when the database fails', async () => {
      mockTokenService.refresh.mockResolvedValue(rotated());
      mockDb.staffUser.findUnique.mockRejectedValue(new Error('db down'));

      await expect(authService.refresh('old-token')).rejects.toThrow('db down');
      expect(mockTokenService.revokeAll).not.toHaveBeenCalled();
    });
  });

  describe('logout', () => {
    it('revokes refresh token', async () => {
      mockTokenService.revoke.mockResolvedValue(true);

      await authService.logout('token');
      expect(mockTokenService.revoke).toHaveBeenCalledWith('token');
    });
  });

  describe('validateUserById', () => {
    it('returns user when found and active', async () => {
      mockDb.staffUser.findUnique.mockResolvedValue({
        id: 1n,
        email: 'staff@test.com',
        fullName: 'Staff',
        phone: null,
        statusId: 15n,
        memberships: [
          {
            id: 20n,
            tenantId: 5n,
            branchId: null,
            roleId: 3n,
            statusId: 20n,
            role: { id: 3n, name: 'Agent' },
            tenant: { id: 5n, name: 'Tenant A' },
          },
        ],
      });

      const user = await authService.validateUserById('1');
      expect(user).toEqual({
        id: '1',
        email: 'staff@test.com',
        fullName: 'Staff',
        phone: null,
        status: '15',
        isSuperAdmin: false,
        roleId: '3',
        roleName: 'Agent',
        tenantId: '5',
        tenantName: 'Tenant A',
        branchId: null,
      });
    });

    it('returns null when user not found', async () => {
      mockDb.staffUser.findUnique.mockResolvedValue(null);
      expect(await authService.validateUserById('999')).toBeNull();
    });

    it('returns null when user statusId is not active', async () => {
      mockDb.staffUser.findUnique.mockResolvedValue({
        id: 1n,
        email: 'inactive@test.com',
        statusId: 99n,
        memberships: [],
      });
      expect(await authService.validateUserById('1')).toBeNull();
    });
  });
});
