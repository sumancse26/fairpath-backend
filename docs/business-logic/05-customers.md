# 05 — Customers: OTP Login, Profiles, Saved Travelers

Source: `src/modules/customers-integration/{customer-auth,otp,customers}`

> **Purpose:** Lets **passengers sign in without passwords**, keeps one profile per operator, and stores their frequent travelers so rebooking is quick. It protects accounts through short-lived emailed codes and keeps each operator's customers separate.

Customers are a separate login domain from staff: own JWT secret (`CUSTOMER_JWT_SECRET`), no passwords, email OTP only. OTP emails go out through `@nestjs/mail` (`SMTP_URL`, `MAIL_FROM`).

## Which tenant is this request for?

> **Purpose:** Make sure every customer request is tied to the right operator's website or app, and cannot be redirected to another.

Never taken from the request body. In order:
1. `X-API-Key` — the tenant's **publishable** key embedded in its site/app. The key's allowed origins are enforced (`403 Origin is not allowed for this API key`).
2. The verified **sales domain** the request comes from (`Origin`, else `Host`).
3. `X-Tenant-ID` — for clients with neither (mobile app, Postman).

A key or domain is authoritative: an `X-Tenant-ID` naming another tenant is refused (`400`). If nothing resolves → `400 Tenant could not be resolved`. Unknown tenant id → `404`. Tenant status other than active/suspended → `403 Tenant is not active`.

## OTP login

> **Purpose:** Sign customers in with a code sent to their email: no password to forget or leak, and limits that block abuse.

**Send (`POST /customer/otp/send`)**
- A code is valid **5 minutes** (`OTP_TTL_SECONDS`, allowed 60–3600; bad value stops startup).
- Max **3 sends per email per 5 minutes** → `429 Too many OTP requests. Try again in N seconds`.
- A **suspended** tenant accepts no new customers: if the email is not already a customer there → `403 This operator is not accepting new customers at the moment`. Checked *before* sending, so no email goes out.
- The code is stored as a keyed hash bound to **email + tenant**: a leaked store reveals no codes and a code requested on tenant A does not work on tenant B.
- If the email cannot be sent, the code is discarded and the client gets `503` (retryable).

**Verify (`POST /customer/otp/verify`)**
- The tenant is resolved first so a bad request does not burn a guess.
- Max **3 wrong guesses** per code → `429 Too many incorrect attempts. Request a new OTP`.
- Wrong or expired code → `400 Invalid or expired OTP`.
- On success: find or create the global customer **identity** (email matched case-insensitively; concurrent creates resolve through the unique index), find or create the **tenant profile**, and open a session bound to that tenant.

One person = one global identity, with a separate profile per tenant.

## Profiles (`/customers`)

> **Purpose:** Hold each customer's contact details per operator; staff can look them up to help with bookings.

- Customer: `GET/PUT /customers/me` — only their own profile, in the token's tenant.
- Staff (`customer.read`): `GET /customers` and `GET /customers/:profileId` within their tenant scope (Super Admin: any tenant, or one via header). Staff acting on a profile act as the customer principal would.
- Unknown profile → `404 Customer profile not found`.

## Saved travelers

> **Purpose:** Save family and colleagues' details so repeat bookings need no re-typing; capped to prevent storage abuse.

Reusable passenger details. Limit **50 per profile** → `422 You can save at most 50 travelers`. Travelers may hold identity documents (document numbers are protected).
