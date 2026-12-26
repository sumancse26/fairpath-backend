import { Injectable } from '@nestjs/common';
import {
  AuthenticationRegistry,
  JwtBearerProvider,
  type JwtClaims,
} from '@nestjs/authentication';
import { AuthService } from './auth.service.js';
import type { AuthUser } from './types/auth.types.js';

@Injectable()
export class JwtAuthProvider extends JwtBearerProvider<AuthUser> {
  constructor(
    private readonly authService: AuthService,
    registry: AuthenticationRegistry,
  ) {
    super();
    registry.registerProvider(this);
  }

  protected async validate(claims: JwtClaims): Promise<AuthUser | null> {
    // Customer tokens never authenticate staff, even if keys were misconfigured.
    if (!claims.sub || claims.typ === 'customer') {
      return null;
    }
    return this.authService.validateUserById(claims.sub, claims.iat);
  }
}
