import { ExecutionContext, Injectable } from '@nestjs/common';
import {
  AuthenticationProvider,
  AuthenticationRegistry,
} from '@nestjs/authentication';
import { JwtAuthProvider } from '../../auth/jwt.provider.js';
import { CUSTOMER_TOKEN_TYPE } from './customer-auth.constants.js';
import { CustomerJwtProvider } from './customer-jwt.provider.js';

/**
 * For the few routes both audiences may call (`@StaffOrCustomerAuth()`).
 *
 * It only reads the token's `typ` claim to choose who verifies it, never to
 * trust it: the staff or customer provider still checks the signature,
 * audience and subject, so a forged `typ` just gets refused by the other one.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- delegates return staff or customer principals
@Injectable()
export class StaffOrCustomerProvider extends AuthenticationProvider<any, any> {
  constructor(private readonly registry: AuthenticationRegistry) {
    super();
    // Last, and inert unless a route names it (see `StaffOrCustomerAuth`).
    registry.registerProvider(this, { order: 2 });
  }

  async authenticate(context: ExecutionContext) {
    const token = /^Bearer\s+(\S+)$/i.exec(
      this.header(context, 'authorization') ?? '',
    )?.[1];
    if (!token) {
      return null;
    }
    const delegate = this.registry.providers.find((p) =>
      this.typOf(token) === CUSTOMER_TOKEN_TYPE
        ? p instanceof CustomerJwtProvider
        : p instanceof JwtAuthProvider,
    );
    return delegate ? delegate.authenticate(context) : null;
  }

  challenge() {
    return 'Bearer realm="staff-or-customer"';
  }

  private typOf(token: string): unknown {
    try {
      const payload = token.split('.')[1] ?? '';
      return (
        JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
          typ?: unknown;
        }
      ).typ;
    } catch {
      return undefined;
    }
  }
}
