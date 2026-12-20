# 10 — Trips

Source: `src/modules/operations-allocation/trips`. Permissions: `trip.read`, `trip.manage`, `trip.change`.

> **Purpose:** Turns timetables into **real, sellable departures**, controls each departure through its life (open for sale, boarding, departed, completed or cancelled), and manages disruptions such as delays. It is the day-to-day heart of operations.

A **trip** is one departure of a schedule on a date.

## Generation (`POST /trips/generate`)

> **Purpose:** Create the actual dated trips and their seat inventory from a schedule, freezing the layout and fare at that moment so later edits cannot disturb sold trips.

Creates trips from a schedule for each matching date in a range (max **31 days** per call).
- A date matches when it is the right weekday and inside the schedule's valid-from/to window.
- Dates whose departure has **already passed** are skipped; if all have passed → `422 Every departure in that range has already passed`. If no date matches → `422 The schedule does not run on any date in that range`.
- A date that **already has its trip** is skipped (safe to re-run).
- Preconditions (all `422`): schedule has a resource; service line is active and has ≥ 2 stops; the resource is ACTIVE and of the product type; it has a layout (its own, or the newest PUBLISHED template of its offering) that is **PUBLISHED**; the layout has sellable cells with unique labels; an active BASE fare exists for each date.
- **Vehicle must be free** for every new trip before any is created (`409 Resource N is already on trip X at that time`; overnight trips can overlap the day before/after).
- Each trip **freezes** (snapshots) the layout and fares at that moment, copies the service line's stops with real arrival/departure times, and creates **one inventory unit per sellable seat**. With several layout parts, seat labels are prefixed by part number so labels stay unique.
- Generation takes a lock so concurrent runs cannot create duplicate trip codes (no unique index on trip code). It uses the same lock as a vehicle swap.
- Allocation rules that cover the trip give each pool its quota of seats immediately.
- Departure time = the date at the schedule's clock time in **UTC+06:00**.

## Search (`GET /trips/search`)

> **Purpose:** Let customers and staff find trips between two places on a date that still have seats they can buy.

Trips that serve **origin → destination** on a date with seats the caller's **channel** can sell.
- `origin_id` and `destination_id` must differ.
- Availability is counted **live** from the units.
- Trips that already left the origin are skipped.
- Customers see only their channel's pools; staff may filter by pool. Seats set aside for another branch are excluded.
- At most 500 candidates are examined.
- Expired holds and due quota releases are applied lazily before counting (there is no background scheduler).

## Detail & history

> **Purpose:** View a trip and its history for support and audit.

`GET /trips`, `GET /trips/:id` (trip with layout snapshot and stops), `GET /trips/:id/changes` (change log: status changes, delays, swaps, crew changes).

## Status flow (`POST /trips/:id/status`)

> **Purpose:** Control when a trip may be sold, boarded or closed and prevent impossible changes; cancelling protects customers by releasing seats and refunding.

```
SCHEDULED → OPEN ⇄ CLOSED → BOARDING → DEPARTED → COMPLETED
                 ↘  any live (non-terminal) status → CANCELLED
```
Allowed moves: SCHEDULED→OPEN; OPEN→CLOSED/BOARDING; CLOSED→OPEN/BOARDING; BOARDING→DEPARTED; DEPARTED→COMPLETED. **Any live trip can be cancelled**; COMPLETED and CANCELLED are final. Anything else → `409 A X trip cannot move to Y`.
- Only **OPEN** trips can have seats held or sold.
- Entering a status raises an event (outbox) for webhooks/notifications.
- **Cancelling** releases every ACTIVE hold of the trip. Customers on a cancelled trip are refunded in full (see 13).

## Delay (`POST /trips/:id/delay`)

> **Purpose:** Record a late departure and move the following stop times consistently so customers and crews see the right times.

Pushes stop times back (or forward) from a stop onward and records it.
- Trip must still be pre-departure (`409 Trip is X`).
- The shifted times must still run forward in order; otherwise `422 A delay of N minutes from stop S would put stop T before the stop ahead of it`.
- Hold and booking time spans copy the stop times and are kept in step.
