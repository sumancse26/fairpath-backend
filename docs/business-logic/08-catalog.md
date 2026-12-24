# 08 — Catalog

Source: `src/modules/catalog`. Read = `catalog.read`; write = `catalog.manage` (fares: `fare.manage`; publish layout: `layout.publish`).

> **Purpose:** Defines **what an operator sells**: places, classes of service, vehicles and seat plans, routes, timetables and add-ons. Everything a trip is built from is created here first.

**Common checks.** A product type must exist, be active and be enabled for the tenant. An offering must be usable by the tenant (its own or a platform preset), active, and of the right product type. A super admin with no tenant sees all data.

## Locations (`GET /locations`)

> **Purpose:** A shared list of cities and terminals, so routes, branches and searches use the same places.

Platform-wide reference data (cities, terminals…), not tenant-scoped. Any logged-in user may read. Filter by type id or code. Unknown sort fields sort by name.

## Offerings (`/offerings`)

> **Purpose:** Name the classes of service customers choose between (for example AC Sleeper) and group fares and layouts under them.

A class of service, e.g. "AC Sleeper".
- Tenant staff create tenant offerings. A Super Admin creates a **platform preset** (tenant empty) unless `tenant_id` selects a tenant.
- A readable **slug** is derived from the name ("AC Sleeper" → `AC-SLEEPER`), suffixed `-2`, `-3` … on clash.
- Lists show the tenant's offerings plus platform presets.

## Layout templates (`/layout-templates`)

> **Purpose:** Describe the seat plan of a vehicle type, so the system knows exactly which seats exist, which can be sold, and the capacity. Publishing locks a plan for use.

The seat plan of a vehicle: a flat grid of cells.
- Created as **DRAFT** together with all cells, atomically. Posting with an id replaces the name and whole grid of that **DRAFT** or **REJECTED** template, which becomes DRAFT (`409` for any other status).
- **Grid rules:** two cells cannot share a row+column; sellable cells need a capacity and a label; **labels are unique**; total capacity = sum of sellable cells. Max **500 cells**. Aisles, doors etc. are structure, not sellable.
- Every cell/unit/position type must be an active value of the right group and global or of this product type.
- **Publish (`POST /layout-templates/:id/publish`)** — only a DRAFT or REJECTED template; must have sellable cells (`409`). With `MAKER_CHECKER` on the plan it raises a `LAYOUT_PUBLISH` approval instead and the template turns PUBLISHED on approval or REJECTED on rejection (see 04). A REJECTED template can be edited (it becomes DRAFT again) or published again. Otherwise it publishes at once.
- Only **PUBLISHED** layouts can run trips.

## Resources (`/resources`)

> **Purpose:** Register each real vehicle (or asset) so trips, availability and conflicts can be tracked per vehicle.

A vehicle (or other sellable asset).
- Register, or replace by `id` (each change bumps its **version**).
- A **new** resource cannot be `RETIRED`.
- Identifier and registration number must be unique → `409`.
- Only an **ACTIVE** resource can be scheduled or run a trip.
- A resource with no layout parts uses the newest PUBLISHED layout template of its own offering.

## Service lines (`/service-lines`)

> **Purpose:** Define the routes and their ordered stops, which drive trip stops, times and pricing.

A route: ordered stops between locations.
- Created together with its ordered stops. Posting with an id replaces the line's fields **and its whole stop list**.
- Every stop location must exist (`400 Invalid location_id`).
- A line needs **at least two stops** before trips can be generated and must be **active**.

## Schedules (`/schedules`)

> **Purpose:** Say when each route runs (time, weekdays, dates) with which vehicle, and prevent double-booking a vehicle.

When a service line runs: time of day, days of week, valid-from/valid-to window.
- `valid_to` cannot be before `valid_from`.
- The service line must be active; the resource must be ACTIVE and of the **same product type** as the line.
- **A vehicle cannot depart twice at the same time on overlapping days and dates** → `409 Resource already has schedule N at HH:MM …`.

## Ancillaries (`GET /ancillaries`)

> **Purpose:** List add-on products (extra baggage, meals) that can be sold with a seat.

Add-on products (e.g. extra baggage, meals). Read-only list filtered by product type, category, active flag, text search.

Fare pricing: see [09-fare-rules.md](09-fare-rules.md).
