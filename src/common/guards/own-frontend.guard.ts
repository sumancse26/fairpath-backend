import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { sameSecret } from '../utils/client-ip.js';

/**
 * Lets through only our own marketplace server (`X-Proxy-Secret`). Used where
 * a customer of one operator reaches others: an operator's white-label site
 * holds its customers' tokens and must not be able to do that with them.
 */
@Injectable()
export class OwnFrontendGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const secret = this.config.get<string>('BACKEND_PROXY_SECRET');
    const request = context.switchToHttp().getRequest<Request>();
    if (!secret || !sameSecret(secret, request.get('x-proxy-secret'))) {
      throw new ForbiddenException(
        'Only available on the FairPath marketplace',
      );
    }
    return true;
  }
}
