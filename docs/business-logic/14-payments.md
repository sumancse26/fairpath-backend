# 14 — Payments

Source: `src/modules/booking-money/payments`, `common/payment-gateway.ts`. Permissions `payment.capture`, `payment.read`.

> **Purpose:** **Collects the money** for bookings through cash, wallet or online gateways, and safely confirms the booking and issues tickets only when payment is really received. It also protects customers when payment arrives too late.

## Methods

> **Purpose:** Offer customers and staff different ways to pay.

| Method | How it completes |
|--------|------------------|
| COUNTER_CASH | Immediately. **Staff only** (`403 Counter cash is taken by staff only`). |
| IN_APP_WALLET | Immediately, from the customer's wallet. |
| NAGAD, CARD types, NET_BANKING, ROCKET, etc. | Through a gateway: returns a **checkout URL**; completes later via the signed webhook. |
| AGENT_CREDIT | Not supported yet (`422`). |

The gateway today is a **stand-in** that hands out a session id and checkout URL (`PAYMENT_CHECKOUT_BASE_URL`); replace it with a real provider adapter before going live.

## Start a payment (`POST /payments/initiate`)

> **Purpose:** Begin a payment for an unpaid booking within its payment window, without double charging.

- Needs `Idempotency-Key`. Replays first, even if the booking was meanwhile confirmed by that same payment.
- Only a **HELD** booking can be paid (`409 Booking is X; only a HELD booking can be paid`).
- Every trip on the booking must still be on sale (`409`).
- The payment window must not have passed (`409 The payment window for this booking has passed`).
- If a promo covered the whole amount, it settles on the spot with nothing to collect.
- **Wallet:** needs a booking for a customer profile; `422 Insufficient wallet balance` if short.

## Gateway webhook (`POST /payments/webhook`, public but signed)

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
