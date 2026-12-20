# 12 — Allocation (Seat Pools & Quotas)

Source: `src/modules/operations-allocation/allocation`. Permission `allocation.manage`.

> **Purpose:** Lets an operator **reserve seat quotas for different sales channels** (counter, agents, website, marketplace, API) and move unsold seats between them, so each channel gets a fair share and unsold seats are not wasted.

Allocation decides **which sales channel may sell which seats**.

## Pools

> **Purpose:** Name the seat groups that channels sell from.

`SHARED` (anyone), and per-channel pools `MARKETPLACE`, `TENANT_WEB`, `COUNTER`, `AGENT`, `API`. Two system pools, **HOLD** and **CREW**, are only set by the system: staff cannot move seats into them by hand (`422 Seats cannot be moved into the X pool by hand`).

## Allocation rules (`/allocation/rules`)

> **Purpose:** Automatically give each pool its quota when a trip is created, and optionally return unsold seats to another pool at a set time.

A rule gives a pool a quota of seats when a trip is generated.
- Create, or replace by `id` (`404` if missing).
- A rule cannot allocate into HOLD or CREW.
- A **release-on-time** rule returns unsold seats to another pool at a set time: it needs both `release_at` and `release_to_pool_id`; those two fields are **not allowed** on other modes; the release target must differ from the pool and cannot be HOLD/CREW.
- Scope can be tenant-wide or narrowed to a branch or agent; the scope id must point at something the tenant owns; unsupported scope types are refused.
- Due releases are applied lazily when a trip is read or sold (no scheduler).

## Moving seats (`POST /allocation/move-units`)

> **Purpose:** Rebalance seats between channels by hand, with an approval step close to departure to prevent last-minute abuse.

Moves **AVAILABLE** seats between pools for one trip.
- Only before departure (`409`).
- **Near departure:** if the tenant's plan has `MAKER_CHECKER` and the trip departs within the cutoff — tenant setting `ALLOCATION_CUTOFF_MINUTES`, default **120** — the call does **not** move seats. It raises an `ALLOCATION_CHANGE_NEAR_DEPARTURE` approval request; the seats move when a checker approves (see 04).
- Otherwise seats move immediately, under the trip's inventory lock.

## Event log (`GET /allocation/events`)

> **Purpose:** Keep a trail of every seat movement for audit and reconciliation.

History of seat movements for audit and reconciliation.
