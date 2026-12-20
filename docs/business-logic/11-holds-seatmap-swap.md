# 11 — Seat Holds, Seat Map & Vehicle Swap

Source: `src/modules/operations-allocation/{holds,seatmap,swap,common}`

> **Purpose:** Makes sure **one seat is never sold twice** and gives buyers time to complete a purchase. It also lets operators replace a broken-down vehicle without losing sold seats.

## Seat inventory model

> **Purpose:** Explain how each seat's availability is tracked, so every other feature agrees on what is free.

Each sellable seat is a **unit** with `held_qty` and `sold_qty`. A unit's status is derived: **SOLD** when fully sold, **HELD** when nothing is free but some is held, **AVAILABLE** otherwise. **BLOCKED** and **CREW** are set by hand and never change automatically. Each unit also belongs to a **pool** (see 12).

## Seat map (`GET /trips/:id/seatmap`)

> **Purpose:** Show which seats are free, held or sold, restricted to what the viewer's sales channel may buy.

Shows units with status. A customer sees only seats their channel can buy; staff may filter by pool. Seats set aside for another branch are hidden from the caller. Expired holds are released before reading.

## Holds (`POST /holds`)

> **Purpose:** Reserve chosen seats for a few minutes while the customer enters details and pays, so another buyer cannot take them meanwhile.

A temporary reservation while the customer fills in details.
- Needs `Idempotency-Key` (8–50 chars); same key + same request replays the first response; same key + different request → `422`.
- Staff need `hold.create`. Customers hold for their own profile (`403 profile_id must be your own profile`).
- Max seats per hold: tenant setting `MAX_SEATS_PER_BOOKING` (default **4**; hard cap 20) → `422 At most N seats can be held at once`.
- Hold lifetime: tenant setting `HOLD_TTL_MINUTES` (default **10**).
- Trip must be **OPEN** and not departed (`409`).
- Seats are read `FOR UPDATE` under the trip's inventory lock: if any is taken, `409 Seats not available: …` and **nothing** is held (all-or-nothing). The second of two simultaneous buyers always loses.
- Seats must belong to the caller's channel pools (`SHARED` plus the channel's own).
- The price of each seat is **locked at hold time**.

**Release (`DELETE /holds/:id/release`)** — gives seats back. Customers can release only their own hold. Releasing an already RELEASED/EXPIRED hold is a no-op; a hold **converted to a booking** cannot be released (`409`).

**Expiry** — ACTIVE holds past their expiry are freed lazily inside the next request that touches the trip (no scheduler).

## Channels and pools

> **Purpose:** Show which sales channel may sell from which pool of seats.

| Channel | Pools it may sell from |
|---------|------------------------|
| MARKETPLACE | SHARED, MARKETPLACE |
| TENANT_WEB | SHARED, TENANT_WEB |
| COUNTER | SHARED, COUNTER |
| AGENT | SHARED, AGENT |
| API | SHARED, API |

Customers always use MARKETPLACE of their token's tenant.

## Emergency vehicle swap (`POST /trips/:id/swap-resource`)

> **Purpose:** Keep a trip running when a vehicle fails by moving it to another vehicle while preserving held and sold seats.

Permission `trip.change`.
- Only before departure (`409 Trip is X; the vehicle can only be swapped before departure`).
- The new resource must be different (`422`), ACTIVE, of the same product type, and **free** for the whole trip (same lock as trip generation, so two swaps cannot claim one vehicle; re-checked under the lock).
- Seats are re-mapped onto the new layout, **keeping what is held or sold wherever it fits**. If any held or sold seat has nowhere to go → `409` and **nothing changes**.
- Prices are copied from existing seats (`422 The trip has no seats to copy prices from` if none).
- The change is logged and an event is raised.
