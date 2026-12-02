/** Marks routes that accept customer tokens (and only those). */
export const CUSTOMER_ROUTE_KEY = 'fairpath:customer-route';

export const CUSTOMER_TOKEN_TYPE = 'customer';

/** What `@CurrentUser()` yields on a customer route. Always scoped to one tenant. */
export interface CustomerPrincipal {
  identityId: bigint;
  profileId: bigint;
  tenantId: bigint;
}
