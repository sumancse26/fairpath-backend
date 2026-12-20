# 09 — Fare Rules

Source: `src/modules/catalog/fare-rules`. Permission `fare.manage`.

> **Purpose:** Sets **what a seat costs**, and keeps a full history of price changes. Versioning means a price change never alters a booking that was already sold, and future prices can be scheduled with no gap.

A fare is built from **price components** (`PRICE_COMPONENT_TYPE`), one of which is **BASE**. Each fare rule has either an `amount` or a `percent`.

## Identity and versioning
A fare rule is identified by **(tenant, offering, service line, component type, priority)**.
- Posting the same identity again **supersedes** the active row: the old row is deactivated and the new one carries `version + 1`. Bookings keep the id of the exact version they were priced with.
- Posting with an `id` updates that rule the same way. The id must be the **current** version of a rule of this tenant; the identity fields cannot change (`422 … create a new fare rule instead`). If the id was already superseded → `409 Fare rule N has been superseded by version M; update fare rule M`.
- **Scheduled change:** if the new version starts in the future, the old version keeps applying until it starts, so pricing has no gap.

## Validation
- Either `amount` or `percent` must be above 0.
- A **BASE** fare needs an `amount` above 0 (percent alone is not enough).
- `valid_to` must be after `valid_from`; an **active** rule cannot already be expired.
- Service line and offering must be of the same product type.
- Currency must be valid.

## Which BASE fare applies at trip generation
Among active rules valid at the departure time:
1. A rule for the **service line** beats an offering-wide rule.
2. Then the **highest priority** wins.
3. Then the **newest version**.
Rules with no amount are ignored. If none applies, trips cannot be generated: `No active BASE fare rule applies on YYYY-MM-DD; add one before generating trips`.

The chosen fare is **frozen** into the trip (snapshot). Later fare edits do not change trips already generated.
