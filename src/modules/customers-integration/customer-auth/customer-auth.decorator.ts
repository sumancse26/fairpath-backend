import { SetMetadata, applyDecorators } from '@nestjs/common';
import { Authenticate } from '@nestjs/authentication';
import { CUSTOMER_ROUTE_KEY } from './customer-auth.constants.js';
import { CustomerJwtProvider } from './customer-jwt.provider.js';

/**
 * Class or method decorator: the route takes customer tokens only. Staff
 * tokens are refused here, and customer tokens are refused everywhere else.
 */
export const CustomerAuth = () =>
  applyDecorators(
    SetMetadata(CUSTOMER_ROUTE_KEY, true),
    Authenticate({ providers: [CustomerJwtProvider] }),
  );
