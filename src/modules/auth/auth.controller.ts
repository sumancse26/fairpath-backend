import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Ip,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import { AuthService } from './auth.service.js';
import { loginSchema, type LoginDto } from './dto/login.dto.js';
import {
  refreshTokenSchema,
  type RefreshTokenDto,
} from './dto/refresh-token.dto.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { Public } from '../../common/decorators/public.decorator.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { ResponseMessage } from '../../common/decorators/response-message.decorator.js';
import type { AuthUser } from './types/auth.types.js';

const ACCESS_TOKEN_COOKIE = 'access_token';
const REFRESH_TOKEN_COOKIE = 'refresh_token';
const USER_ID_COOKIE = 'user_id';
const ROLE_COOKIE = 'role';
const ROLE_ID_COOKIE = 'role_id';
const TENANT_ID_COOKIE = 'tenant_id';

const ACCESS_TOKEN_TTL_MS = 15 * 60 * 1000;
const REFRESH_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Scoped to the API prefix so it is sent on every API version. */
const REFRESH_COOKIE_PATH = '/api';

@Controller('auth')
export class AuthController {
  private readonly cookieDomain: string;
  private readonly cookieSecure: boolean;

  constructor(
    private readonly authService: AuthService,
    private readonly config: ConfigService,
  ) {
    this.cookieDomain = this.config.get<string>('COOKIE_DOMAIN') || 'localhost';
    // Secure by default in production; opt out explicitly with COOKIE_SECURE=false.
    const secureSetting = this.config.get<string>('COOKIE_SECURE');
    this.cookieSecure =
      secureSetting !== undefined && secureSetting !== ''
        ? secureSetting === 'true'
        : this.config.get<string>('NODE_ENV') === 'production';
  }

  @Public()
  // Brute-force guard on top of the per-account lockout.
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Login successful')
  async login(
    @Body({ schema: loginSchema }) dto: LoginDto,
    @Ip() ip: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.authService.login(dto, ip);

    this.setTokenCookies(
      res,
      result.accessToken,
      result.refreshToken,
      result.user,
    );

    return {
      user: result.user,
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
      expiresIn: result.expiresIn,
    };
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Token refreshed successfully')
  async refresh(
    @Body({ schema: refreshTokenSchema }) dto: RefreshTokenDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const token =
      dto.refreshToken || this.extractCookie(req, REFRESH_TOKEN_COOKIE);

    if (!token) {
      throw new UnauthorizedException('Refresh token is required');
    }

    const result = await this.authService.refresh(token);

    this.setTokenCookies(res, result.accessToken, result.refreshToken);

    return {
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
      expiresIn: result.expiresIn,
    };
  }

  @Public()
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Logged out successfully')
  async logout(
    @Body({ schema: refreshTokenSchema }) dto: RefreshTokenDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const token =
      dto.refreshToken || this.extractCookie(req, REFRESH_TOKEN_COOKIE);

    if (token) {
      await this.authService.logout(token);
    }
    this.clearTokenCookies(res);
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  @ResponseMessage('User profile retrieved')
  getMe(@CurrentUser() user: AuthUser) {
    return { user };
  }

  private extractCookie(req: Request, name: string): string | undefined {
    const cookieHeader = req?.headers?.cookie;
    if (!cookieHeader) return undefined;
    const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
    if (!match?.[1]) return undefined;
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return undefined;
    }
  }

  private cookieOptions(overrides: { httpOnly: boolean; path?: string }) {
    return {
      secure: this.cookieSecure,
      domain: this.cookieDomain,
      sameSite: 'lax' as const,
      path: '/',
      ...overrides,
    };
  }

  private setTokenCookies(
    res: Response,
    accessToken: string,
    refreshToken: string,
    user?: AuthUser,
  ): void {
    res.cookie(ACCESS_TOKEN_COOKIE, accessToken, {
      ...this.cookieOptions({ httpOnly: true }),
      maxAge: ACCESS_TOKEN_TTL_MS,
    });
    res.cookie(REFRESH_TOKEN_COOKIE, refreshToken, {
      ...this.cookieOptions({ httpOnly: true, path: REFRESH_COOKIE_PATH }),
      maxAge: REFRESH_TOKEN_TTL_MS,
    });

    if (!user) return;

    const userCookie = {
      ...this.cookieOptions({ httpOnly: false }),
      maxAge: REFRESH_TOKEN_TTL_MS,
    };
    res.cookie(USER_ID_COOKIE, user.id, userCookie);

    const role = user.roleName || user.roleId;
    if (role) {
      res.cookie(ROLE_COOKIE, role, userCookie);
    }
    if (user.roleId) {
      res.cookie(ROLE_ID_COOKIE, user.roleId, userCookie);
    }
    if (user.tenantId) {
      res.cookie(TENANT_ID_COOKIE, user.tenantId, userCookie);
    } else {
      res.clearCookie(
        TENANT_ID_COOKIE,
        this.cookieOptions({ httpOnly: false }),
      );
    }
  }

  private clearTokenCookies(res: Response): void {
    res.clearCookie(
      ACCESS_TOKEN_COOKIE,
      this.cookieOptions({ httpOnly: true }),
    );
    res.clearCookie(
      REFRESH_TOKEN_COOKIE,
      this.cookieOptions({ httpOnly: true, path: REFRESH_COOKIE_PATH }),
    );
    for (const name of [
      USER_ID_COOKIE,
      ROLE_COOKIE,
      ROLE_ID_COOKIE,
      TENANT_ID_COOKIE,
    ]) {
      res.clearCookie(name, this.cookieOptions({ httpOnly: false }));
    }
  }
}
