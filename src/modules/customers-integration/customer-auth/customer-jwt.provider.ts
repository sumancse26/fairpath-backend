import { ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import {
  AuthenticationRegistry,
  JwtBearerProvider,
  type JwtClaims,
} from '@nestjs/authentication';
import { DatabaseService } from '../../../database/database.service.js';
import {
  CUSTOMER_ROUTE_KEY,
  CUSTOMER_TOKEN_TYPE,
  type CustomerPrincipal,
} from './customer-auth.constants.js';
import {
  CustomerTokenService,
  customerSigningKey,
} from './customer-token.service.js';

const ID = /^[1-9]\d*$/;

/**
 * Verifies customer tokens, which are signed with their own key (see
 * `CustomerTokenService`). It only runs on routes marked `@CustomerAuth()`,
 * so a customer token can never open a staff route.
 */
@Injectable()
export class CustomerJwtProvider extends JwtBearerProvider<CustomerPrincipal> {
  constructor(
    config: ConfigService,
    private readonly db: DatabaseService,
    private readonly reflector: Reflector,
    registry: AuthenticationRegistry,
  ) {
    const issuer = config.get<string>('JWT_ISSUER');
    super({
      key: customerSigningKey(config),
      ...(issuer ? { issuer } : {}),
      audience: CUSTOMER_TOKEN_TYPE,
      realm: 'customer',
    });
    // The staff provider already holds order 0.
    registry.registerProvider(this, { order: 1 });
  }

  override async authenticate(context: ExecutionContext) {
    const customerRoute = this.reflector.getAllAndOverride<boolean>(
      CUSTOMER_ROUTE_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!customerRoute) {
      return null;
    }
    const principal = await super.authenticate(context);
    if (!principal) {
      return principal;
    }
    // A signature alone outlives sign-out: the session must still exist.
    const token = /^Bearer\s+(\S+)$/i.exec(
      this.header(context, 'authorization') ?? '',
    )?.[1];
    const session = token
      ? await this.db.customerSession.findFirst({
          where: {
            tokenHash: CustomerTokenService.hash(token),
            expiresAt: { gt: new Date() },
          },
          select: { id: true },
        })
      : null;
    return session ? principal : null;
  }

  /** The token must still point at an existing profile of the tenant it was issued for. */
  protected async validate(
    claims: JwtClaims,
  ): Promise<CustomerPrincipal | null> {
    const { sub, typ, tenantId, profileId } = claims;
    if (
      typ !== CUSTOMER_TOKEN_TYPE ||
      typeof sub !== 'string' ||
      typeof tenantId !== 'string' ||
      typeof profileId !== 'string' ||
      ![sub, tenantId, profileId].every((v) => ID.test(v))
    ) {
      return null;
    }

    const profile = await this.db.customerProfile.findFirst({
      where: {
        id: BigInt(profileId),
        identityId: BigInt(sub),
        tenantId: BigInt(tenantId),
      },
      select: {
        id: true,
        identityId: true,
        tenantId: true,
        tenant: { select: { status: { select: { code: true } } } },
      },
    });
    // A suspended tenant stays readable (SRS FR-A1); a terminated one is closed.
    return profile && profile.tenant.status.code !== 'TERMINATED'
      ? {
          identityId: profile.identityId,
          profileId: profile.id,
          tenantId: profile.tenantId,
        }
      : null;
  }
}
