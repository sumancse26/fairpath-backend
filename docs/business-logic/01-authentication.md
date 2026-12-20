# 01 — Staff Authentication & Navigation Menu

Source: `src/modules/auth`

> **Purpose:** Lets only genuine staff into the back office, keeps their sessions safe, and shows each person only the menu they are allowed to use. It protects every other feature.

## Login (`POST /auth/login`, public)

> **Purpose:** Verify who the staff member is without revealing which emails exist, and stop password guessing.

1. Look up the staff user by email. An unknown email still costs the same time as a wrong password (a dummy bcrypt hash is compared), so response time never reveals which emails exist.
2. The password is checked **before** the account state is revealed.
3. Wrong email or password → `401 Invalid email or password`.
4. If the account is inactive or suspended → `401 Account is inactive or suspended`.
5. **Lockout:** 5 failed attempts lock the account for **15 minutes**. While locked → `429 Too many failed attempts. Try again later.` The counter resets when the lock starts.
6. On success the user gets an access token and a refresh token, set as cookies (`access_token`, `refresh_token`) plus profile cookies (`user_id`, `role`, `role_id`, `tenant_id`).

The user's **primary scope** is their first active membership: tenant, branch and role. A membership with no tenant is a platform-level membership (Super Admin).

## Token lifetimes (env, with defaults)
| Setting | Default | Meaning |
|---------|---------|---------|
| `JWT_EXPIRES_IN` | 15m | One access token |
| `JWT_REFRESH_EXPIRES_IN` | 7d | One refresh token |
| `JWT_REFRESH_ABSOLUTE_EXPIRES_IN` | 30d | Longest a login may live however often it refreshes |

The absolute lifetime may not be shorter than the refresh lifetime (the app refuses to start otherwise).

## Refresh (`POST /auth/refresh`)

> **Purpose:** Keep a person signed in without re-typing a password, while cutting off suspended users quickly.

- The refresh token is **rotated** on every use. A used or revoked token → `401 Invalid or expired refresh token`.
- After rotating, the account is re-checked. A suspended or removed user loses every session immediately.
- A database outage returns a 500, never a silent logout.

## Logout (`POST /auth/logout`)

> **Purpose:** End a session so a stolen or shared computer cannot reuse it.

Revokes the refresh token. Idempotent: logging out twice is fine.

## Current user (`GET /auth/me`)

> **Purpose:** Tell the website who is signed in and what role they hold.

Returns the profile. Because every request needs the user, the loaded user is cached for **5 seconds** (`AUTH_USER_CACHE_TTL_MS`, set to 0 to disable). A suspension therefore takes effect within about 5 seconds; refresh checks the database directly.

## Navigation menu (`GET /auth/nav-menus`)

> **Purpose:** Show each person only the screens their role and their operator's plan allow, so staff are not offered actions they cannot perform.

Builds the menu tree the user may see. A feature is shown when all hold:
- the feature is active;
- the tenant's **plan** does not explicitly switch it off (features the plan does not mention are not plan-gated);
- the user's **role** is granted it (`role_features`).

Parents of visible features are included so the tree can be drawn, but a parent that is inactive or plan-disabled hides its whole branch. Super Admins skip the role and plan checks. Depth is capped at 10 levels to stop cycles.

Menu sections: Dashboard, Tenancy & Access, Customers & Integration, Registries & Rules, Catalog, Operations & Allocation, Booking & Money, Supplier Integration, Crew Management.
