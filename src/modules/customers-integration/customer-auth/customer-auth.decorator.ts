import { SetMetadata, applyDecorators } from '@nestjs/common';
import { Authenticate } from '@nestjs/authentication';
import { CUSTOMER_ROUTE_KEY } from './customer-auth.constants.js';
import { JwtAuthProvider } from '../../auth/jwt.provider.js';
import { CustomerJwtProvider } from './customer-jwt.provider.js';
import { StaffOrCustomerProvider } from './staff-or-customer.provider.js';

/**
 * Class or method decorator: the route takes customer tokens only. Staff
 * tokens are refused here, and customer tokens are refused everywhere else.
 */
export const CustomerAuth = () =>
  applyDecorators(
    SetMetadata(CUSTOMER_ROUTE_KEY, true),
    Authenticate({ providers: [CustomerJwtProvider] }),
  );

/**
 * Method decorator for a route on a `@CustomerAuth()` controller that staff may
 * call too. `@CurrentUser()` is then an `AuthUser` (staff) or a
 * `CustomerPrincipal`; use `isCustomerPrincipal` to tell them apart.
 */
export const StaffOrCustomerAuth = () =>
  Authenticate({ providers: [StaffOrCustomerProvider] });

/** Method decorator for a route on a `@CustomerAuth()` controller that is staff-only. */
export const StaffAuth = () => Authenticate({ providers: [JwtAuthProvider] });
