# 13 — Bookings, Promos, Cancellation & Refunds

Source: `src/modules/booking-money/bookings`. Permissions: `booking.read`, `booking.create`, `booking.cancel`.

> **Purpose:** Turns held seats into a **confirmed purchase** with named passengers, applies discounts, and handles cancellation and refunds fairly and consistently. It is where a customer's intent becomes a contract.

## Create a booking (`POST /bookings`)

> **Purpose:** Convert a seat hold into a booking for named travelers at the price locked at hold time, with a payment deadline.

Turns an **ACTIVE hold** into a booking.
- Needs `Idempotency-Key`; replays are safe.
- Hold must still be ACTIVE and unexpired (`409 Hold is no longer active (expired, released or already booked)` / `Hold has expired`).
- Trip must still be on sale: not closed, boarding, departed or cancelled (`409`).
- **Travelers must match the held seats exactly: one traveler per seat**, none missing, none duplicated; seat labels are compared trimmed and case-insensitive (`a1` = `A1`) → `422`.
- Held seats must all be priced in **one currency**.
- Creates one **SEAT** item and **BASE** price line per seat at its locked price, plus an optional promo-discount line, and moves the hold's time spans onto the items.
- The hold becomes **CONVERTED**. Seats stay **held** until payment.
- Reference looks like `BK-202611-XY98A` (letters/digits without 0/O/1/I, so it can be read over the phone).
- **Unpaid bookings expire:** after `BOOKING_PAYMENT_TTL_MINUTES` (tenant setting, default **15**) a HELD booking expires and frees its seats. Expiry runs lazily; a promo used on an expired booking becomes usable again.

## Promo codes

> **Purpose:** Attract customers with discounts while protecting the operator through minimums, caps and one-use limits.

- Needs a booking for a customer profile (`422`).
- Must be valid, meet the **minimum cart amount**, be usable at booking time, and not already used by this customer (`422`).
- PERCENT: value is a percentage (10 = 10%), **rounded down**. FLAT: a fixed amount. A **cap** limits the discount; cap 0 = no cap. The discount never exceeds the cart.
- Plan feature `PROMOS` limits active promos (Starter 3, Growth 25, Enterprise unlimited).

## Read

> **Purpose:** Let customers see their bookings and staff support them.

`GET /bookings` — a customer sees only their own; staff see their tenant's. Each listed booking carries `ticket_nos`, empty until payment issues the tickets. `GET /bookings/:id` includes travelers, items, tickets and payments.

## Cancel (`POST /bookings/:id/cancel`)

> **Purpose:** Let customers or staff cancel whole bookings or single seats, free the seats for resale and refund according to policy.

Whole booking, or some items. Needs `Idempotency-Key`.

| Situation | Result |
|-----------|--------|
| **Unpaid (HELD)** booking | Frees seats; must be cancelled **as a whole** (its price, payment amount and promo were fixed for every seat). Promo returns to the customer; any open checkout can no longer charge for it. |
| **Paid** booking | Refunded using the matching **REFUND rule** for the time left before departure. |
| Operator **cancelled the trip** | Can always be cancelled, **refunded in full**. |
| Trip departed / otherwise closed | `409 Trip is X; the booking can no longer be cancelled`. |

- Boarded items cannot be cancelled (`422`). Items that are unknown or already cancelled → `422`; nothing left to cancel → `409`.
- A booking in a status that cannot be cancelled → `409 A X booking cannot be cancelled`.
- **Boarded passengers keep the booking alive:** it is cancelled or refunded only once nobody is left on it, and becomes BOARDED when everyone remaining has boarded.

### Refund calculation

> **Purpose:** Work out the correct refund from the operator's refund policy and time left before departure, in a way that is repeatable and auditable.

1. Take the **REFUND rules** and evaluate each rule's `condition` (comparisons `gt, gte, lt, lte, eq` against values such as hours before departure). Unknown keys never match.
2. The winning rule: **tenant beats platform**, **product-type beats generic**, then **lowest priority number**.
3. The rule's action gives a **deduction percentage**. No matching rule = **full refund**.
4. Each item's paid amount = its total less its share of the discount. Refund = paid amount after deduction, **rounded down**.
5. The refund is sent to the **original method**: an in-app wallet is credited back; a gateway is asked to refund.
6. A gateway refund is saved as **REQUESTED** and sent only after the cancellation is committed. It becomes **PROCESSED** when the provider confirms, **FAILED** if the provider refuses, and stays REQUESTED if the answer is unclear. It is sent once; after that the provider is only asked about it, and staff handle the rest (see 14).

Cancelling and boarding take the same lock, so a passenger is never boarded and refunded at once.
