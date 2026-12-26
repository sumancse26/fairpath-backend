# 14 — Payments

Source: `src/modules/booking-money/payments`, `gateways/`, `common/payment-gateway.ts`. Permissions `payment.capture`, `payment.read`.

> **Purpose:** **Collects the money** for bookings through cash, wallet or online gateways, and safely confirms the booking and issues tickets only when payment is really received. It also protects customers when payment arrives too late.

## Methods

> **Purpose:** Offer customers and staff different ways to pay.

| Method | How it completes |
|--------|------------------|
| COUNTER_CASH | Immediately. **Staff only** (`403 Counter cash is taken by staff only`). |
| IN_APP_WALLET | Immediately, from the customer's wallet. |
| BKASH | bKash tokenized checkout: returns a **checkout URL**; completes on bKash's callback. |
| CARD types, NET_BANKING, ROCKET | SSLCommerz hosted checkout: returns a **checkout URL**; completes on IPN or success return. |
| NAGAD | No adapter yet: the stand-in outside production, `503` in production. |
| AGENT_CREDIT | Not supported yet (`422`). |

A provider without credentials uses a **stand-in** outside production (`PAYMENT_CHECKOUT_BASE_URL`) and answers `503` in production.

## Gateway settings

| Variable | Meaning |
|----------|---------|
| `PUBLIC_API_URL` | Public origin of this API; providers call back to it. |
| `BKASH_BASE_URL` | Tokenized checkout v2 base. Sandbox: `https://tokenized.sandbox.bka.sh/v2/tokenized-checkout`. Take the live one from bKash. |
| `BKASH_USERNAME`, `BKASH_PASSWORD`, `BKASH_APP_KEY`, `BKASH_APP_SECRET` | Merchant credentials. |
| `SSLCOMMERZ_STORE_ID`, `SSLCOMMERZ_STORE_PASSWORD` | Store credentials. |
| `SSLCOMMERZ_SANDBOX` | Sandbox unless set to `false`. |
| `DATA_ENCRYPTION_KEY` | Optional; encrypts the stored bKash token (else derived from `JWT_SECRET`). |

An accepted SSLCommerz refund stays `REQUESTED` until a status check reports `refunded` or staff mark it complete.

The credentials are the platform's; tenants are paid through settlements. Both gateways take **BDT only**; SSLCommerz takes 10 to 500,000 BDT.

## Provider callbacks (public)

`return_url` from initiate is stored; the browser is redirected there with `payment_status` (`success`, `failed`, `pending`, `refund_due`) and `booking_id`. Treat it as a hint and read the booking for the truth.

**bKash** (`GET /payments/bkash/callback`): the query string is not trusted. `execute` (which takes the money) runs only for an open payment on a booking that can still be paid; if it gives no clear answer, bKash is queried. Capture needs `Completed` with matching amount, currency and booking reference. Opening the callback URL again re-checks a pending payment. Before a new checkout is opened, a pending bKash payment is queried: paid is settled, `Initiated` is failed, anything else answers `409`.

**SSLCommerz** (`POST /payments/sslcommerz/ipn`, `success`, `fail`, `cancel`): the IPN must carry a valid `verify_sign`. Money is recorded only after the order validation API confirms the `val_id` with matching `tran_id`, amount and currency. `fail` and `cancel` only redirect. Register the IPN URL in the merchant panel too.

`GET /payments/methods` (customer or staff) lists the methods a customer can pick online.

## Start a payment (`POST /payments/initiate`)

> **Purpose:** Begin a payment for an unpaid booking within its payment window, without double charging.

- Needs `Idempotency-Key`. Replays first, even if the booking was meanwhile confirmed by that same payment.
- Only a **HELD** booking can be paid (`409 Booking is X; only a HELD booking can be paid`).
- Every trip on the booking must still be on sale (`409`).
- The payment window must not have passed (`409 The payment window for this booking has passed`).
- If a promo covered the whole amount, it settles on the spot with nothing to collect.
- **Wallet:** needs a booking for a customer profile; `422 Insufficient wallet balance` if short.

## Follow-up jobs

Every instance runs them; rows are claimed one at a time.

- **Payment recheck** (each minute, backing off for about a day): bKash payments where execute was tried, and SSLCommerz checkouts whose IPN never arrived. A cancelled payment that turns out paid is recorded and queued for refund. When it gives up, it logs the payment to confirm by hand.
- **Refund send** (each minute): refunds committed but never handed to the provider.
- **Refund check** (every 30 minutes): asks about sent refunds with no answer. It never resends.

## Refunds that need a person (`/refunds`, `refund.approve`)

| Route | Use |
|-------|-----|
| `GET /refunds?status_id=` | Find them. |
| `POST /refunds/:id/approve` | `PENDING_APPROVAL` (late or duplicate money): pays it back by the original method. Revenue and settlements are untouched. Cash is handed over in person. |
| `POST /refunds/:id/reject` | With `reason`; the money stays recorded as owed to the customer. |
| `POST /refunds/:id/retry` | `FAILED`, or `REQUESTED`, at least 11 minutes after sending. The provider is asked first; a refund it may have made is not resent (a refused SSLCommerz one cannot be checked and is resent). |
| `POST /refunds/:id/complete` | With `note`, after confirming in the merchant panel. |

## Generic webhook (`POST /payments/webhook`, public but signed)

It refuses (`403`) payments of a provider that has real credentials.

> **Purpose:** Receive the payment provider's result securely so online payments confirm bookings automatically.

- The **HMAC-SHA256 (hex) of the raw body**, keyed with `PAYMENT_WEBHOOK_SECRET`, must arrive in `X-Signature` (`403 Invalid signature`). If the secret is not configured → `503`.
- Body must be valid JSON; unknown gateway transaction → `404`; amount or currency mismatch → `400`.
- A repeat of an already processed callback is acknowledged and does nothing.
- A **SUCCESS** is captured even for a payment that was CANCELLED or FAILED (the customer finished an older checkout, or the gateway changed its mind): the money was taken, so it must be recorded. A FAILURE just records the failed attempt.

## Capture (what happens when money is confirmed)

> **Purpose:** Do everything that must happen together once money is confirmed: sell the seats, record the ledger, confirm the booking and issue tickets; and refund money that can no longer be used.

In one transaction: seats go **held → sold**; payment becomes **CAPTURED**; the **ledger** is posted; booking goes **PAID → CONFIRMED**; **tickets are issued** (unique ticket number, signed); events `PAYMENT_CAPTURED` and `BOOKING_CONFIRMED` are raised. Other open checkouts for the booking are cancelled so it cannot be charged twice.

**Money arriving when it cannot be used** — the payment is kept, booked in the ledger as a **prepayment**, and a **full refund** is queued when:
- the booking already expired;
- the trip was cancelled or has left;
- the booking amount changed after the payment started.
