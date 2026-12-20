# 07 — Registries & Rules

Source: `src/modules/registries-rules`, `src/modules/lookups`

> **Purpose:** Holds the **shared reference data and configurable business rules** every other feature relies on: what can be sold, in which currency, with which custom fields, and under which pricing/refund/eligibility/quota rules. It lets the business change policy without changing code.

## Lookups (`GET /lookups`)

> **Purpose:** Provide every dropdown and coded value (statuses, methods, types) from one managed list so screens and data stay consistent.

Returns the **active** values of each requested lookup group (by group id). Every requested id is present in the result; an unknown or empty group maps to an empty list. Used to fill dropdowns. Every coded value in the system (statuses, methods, channels, crew roles, document types …) lives here.

## Product types (`GET /product-types`)

> **Purpose:** Define the kinds of product the platform sells and control which operators may sell each.

The kind of thing a tenant sells (e.g. bus). Platform-wide. A product type must be **active** and **enabled for the tenant** before a tenant can build offerings, fares or rules on it.

## Currencies & exchange rates (read-only)

> **Purpose:** Provide supported currencies and the conversion rates between them, for pricing and reporting in more than one currency.

- `GET /currencies` — the supported currencies.
- `GET /exchange-rates` — filter by `from_code` / `to_code`. With `current_only`, returns only the newest rate **already in effect** per currency pair (a rate with no effective date counts as oldest; ties go to the higher id). Default sort: newest effective date first.

## Attribute definitions (`/attribute-definitions`)

> **Purpose:** Let the platform add extra fields to products or records (with privacy flags) without a database change.

Custom fields a product type or entity can carry (platform-wide registry).
- Only holders of `platform.config.manage` may add them.
- A `key` is unique per (product type, entity type) → `409 Attribute "x" already exists for this entity type`. Product-type-less definitions are checked by hand because the database treats NULLs as distinct; creation is serialised to prevent races.
- An **encrypted** attribute cannot be **searchable** and cannot have **PUBLIC** visibility (`422`).
- Product type, when given, must exist and be active.
- Numeric attribute types (NUMBER, INTEGER, PERCENT) are validated against their limits.

## Business rules (`/rules`)

> **Purpose:** Store policies such as refund deductions, price adjustments, eligibility and quotas as data, versioned so past bookings keep the rule they were sold under.

Permission `rule.manage`. Rule types include **PRICE, REFUND, ELIGIBILITY, QUOTA**. A rule is a JSON *condition* and *action*.

**Visibility:** a tenant sees its own rules plus platform defaults. A Super Admin without `X-Tenant-ID` sees all.

**Ownership:** Tenant admins always write tenant rules. A Super Admin writes a platform default unless `X-Tenant-ID` selects a tenant.

**Scope** (what the rule applies to): `PLATFORM`, `PRODUCT_TYPE`, plus tenant-level scopes (tenant, offering, service line, …).
- A platform rule may only use `PLATFORM` or `PRODUCT_TYPE` scope.
- Tenants cannot create `PLATFORM`-scoped rules.
- `PLATFORM` scope requires `scope_id = 0`; `PRODUCT_TYPE` scope requires `scope_id = product_type_id`.
- Other scopes need a `scope_id` that points to a real record the tenant owns (offerings may be platform-owned and shared).
- Product type must be active and enabled for the tenant.

**Versioning:** identity = (tenant, product type, rule type, scope, priority). Posting the same identity again **supersedes** the active row: it is deactivated and the new row gets `version + 1`. Bookings that stored the old rule id keep pointing at the exact version they were priced with. Writers of one identity are serialised so only one row per identity is ever active.
- `valid_to` must be after `valid_from`.
- An *active* rule cannot already be expired.
- **Scheduled change:** if the new version starts in the future, the old version keeps applying until then (no gap).

**How rules are chosen** (refund rules, see 13): a tenant rule beats a platform rule, a product-type rule beats a generic one, then the lowest priority number wins.
