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
import { AuthCookies } from './auth-cookies.js';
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

const LOGIN_RATE_LIMIT = { default: { limit: 10, ttl: 60_000 } };
const REFRESH_RATE_LIMIT = { default: { limit: 30, ttl: 60_000 } };

@Controller('auth')
export class AuthController {
  private readonly cookies: AuthCookies;

  constructor(
    private readonly authService: AuthService,
    config: ConfigService,
  ) {
    this.cookies = new AuthCookies(config);
  }

  @Public()
  @Throttle(LOGIN_RATE_LIMIT)
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Login successful')
  async login(
    @Body({ schema: loginSchema }) dto: LoginDto,
    @Ip() ip: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.authService.login(dto, ip);
    this.cookies.setSession(res, result, result.user);

    return {
      user: result.user,
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
      expiresIn: result.expiresIn,
    };
  }

  @Public()
  @Throttle(REFRESH_RATE_LIMIT)
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Token refreshed successfully')
  async refresh(
    @Body({ schema: refreshTokenSchema }) dto: RefreshTokenDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const token = this.resolveRefreshToken(dto, req);
    if (!token) {
      throw new UnauthorizedException('Refresh token is required');
    }

    const result = await this.authService.refresh(token);
    this.cookies.setSession(res, result);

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
    const token = this.resolveRefreshToken(dto, req);
    if (token) {
      await this.authService.logout(token);
    }
    this.cookies.clearSession(res);
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  @ResponseMessage('User profile retrieved')
  getMe(@CurrentUser() user: AuthUser) {
    return { user };
  }

  /** The body wins; the httpOnly cookie covers clients that send no body. */
  private resolveRefreshToken(
    dto: RefreshTokenDto,
    req: Request,
  ): string | undefined {
    return dto.refreshToken || this.cookies.readRefreshToken(req);
  }
}
