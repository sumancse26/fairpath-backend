import type { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { parseDurationMs } from '../../common/utils/duration.js';
import { readCookie } from '../../common/utils/read-cookie.js';
import { readTokenLifetimes } from './auth-settings.js';
import type { AuthUser } from './types/auth.types.js';

const ACCESS_TOKEN_COOKIE = 'access_token';
const REFRESH_TOKEN_COOKIE = 'refresh_token';
const USER_ID_COOKIE = 'user_id';
const ROLE_COOKIE = 'role';
const ROLE_ID_COOKIE = 'role_id';
const TENANT_ID_COOKIE = 'tenant_id';

/** Cookies the frontend may read; never used for authorization decisions. */
const PROFILE_COOKIES = [
  USER_ID_COOKIE,
  ROLE_COOKIE,
  ROLE_ID_COOKIE,
  TENANT_ID_COOKIE,
] as const;

/** Scoped to the API prefix so it is sent on every API version. */
const REFRESH_COOKIE_PATH = '/api';

export interface SessionTokens {
  accessToken: string;
  refreshToken: string;
}

/** Owns the cookie names, lifetimes and security flags of the auth session. */
export class AuthCookies {
  private readonly domain: string;
  private readonly secure: boolean;
  /** Cookies live exactly as long as the tokens they carry. */
  private readonly accessMaxAgeMs: number;
  private readonly refreshMaxAgeMs: number;

  constructor(config: ConfigService) {
    this.domain = config.get<string>('COOKIE_DOMAIN') || 'localhost';

    const { accessTtl, refreshTtl } = readTokenLifetimes(config);
    this.accessMaxAgeMs = parseDurationMs(accessTtl);
    this.refreshMaxAgeMs = parseDurationMs(refreshTtl);

    // Secure by default in production; opt out with COOKIE_SECURE=false.
    const secureSetting = config.get<string>('COOKIE_SECURE');
    this.secure = secureSetting
      ? secureSetting === 'true'
      : config.get<string>('NODE_ENV') === 'production';
  }

  readRefreshToken(req: Request): string | undefined {
    return readCookie(req?.headers?.cookie, REFRESH_TOKEN_COOKIE);
  }

  /** Sets the token cookies, plus the profile cookies when `user` is given. */
  setSession(res: Response, tokens: SessionTokens, user?: AuthUser): void {
    res.cookie(ACCESS_TOKEN_COOKIE, tokens.accessToken, {
      ...this.options({ httpOnly: true }),
      maxAge: this.accessMaxAgeMs,
    });
    res.cookie(REFRESH_TOKEN_COOKIE, tokens.refreshToken, {
      ...this.options({ httpOnly: true, path: REFRESH_COOKIE_PATH }),
      maxAge: this.refreshMaxAgeMs,
    });

    if (user) {
      this.setProfile(res, user);
    }
  }

  clearSession(res: Response): void {
    res.clearCookie(ACCESS_TOKEN_COOKIE, this.options({ httpOnly: true }));
    res.clearCookie(
      REFRESH_TOKEN_COOKIE,
      this.options({ httpOnly: true, path: REFRESH_COOKIE_PATH }),
    );
    for (const name of PROFILE_COOKIES) {
      res.clearCookie(name, this.options({ httpOnly: false }));
    }
  }

  private setProfile(res: Response, user: AuthUser): void {
    const profileOptions = {
      ...this.options({ httpOnly: false }),
      maxAge: this.refreshMaxAgeMs,
    };

    res.cookie(USER_ID_COOKIE, user.id, profileOptions);

    const role = user.roleName || user.roleId;
    if (role) {
      res.cookie(ROLE_COOKIE, role, profileOptions);
    }
    if (user.roleId) {
      res.cookie(ROLE_ID_COOKIE, user.roleId, profileOptions);
    }
    if (user.tenantId) {
      res.cookie(TENANT_ID_COOKIE, user.tenantId, profileOptions);
    } else {
      res.clearCookie(TENANT_ID_COOKIE, this.options({ httpOnly: false }));
    }
  }

  private options(overrides: { httpOnly: boolean; path?: string }) {
    return {
      secure: this.secure,
      domain: this.domain,
      sameSite: 'lax' as const,
      path: '/',
      ...overrides,
    };
  }
}
