# 17 — Supplier Integration

Source: `src/modules/supplier-integration`. Permission `supplier.manage`; plan feature `SUPPLIER_INTEGRATION` (Enterprise only, up to `max_connections`, default plan value 20).

> **Purpose:** Lets an operator **sell seats from outside suppliers** (third-party reservation systems) alongside its own fleet, safely and within what its plan allows.

Lets a tenant sell seats from a **third-party GDS/CRS** (not its own fleet).

## Supplier connections (`/supplier-connections`)

> **Purpose:** Register and secure the link to an outside supplier, blocking unsafe addresses and hiding credentials.

- **Plan:** must include `SUPPLIER_INTEGRATION` (`403`) and have room under `max_connections` (`422 The plan allows N supplier connections; M already exist`). `null` = unlimited.
- Product type must be enabled for the tenant.
- A tenant cannot connect the **same supplier twice** for one product type (`409`).
- The supply mode must be a **supplier** mode (real-time or seat-block); the platform's own fleet is not a supplier (`422`).
- The **API endpoint** is validated: no credentials, query or fragment in the URL (put secrets in `config`). In production it must be **HTTPS** and must **not point to a private network** — this blocks SSRF.
- `config` is limited to **8 KB** and **5 levels deep**. Credential-looking values (keys named like secret/token/password) are **masked** when read and in the audit trail.
- Limit checks are serialised per tenant to stop races.

## External mappings (`GET /external-mappings`)

> **Purpose:** Show how the platform's places and products correspond to the supplier's codes, so inventory lines up.

Read-only pairing of platform ids with a supplier's codes (locations, etc.). A Super Admin sees all tenants, or one by header.
