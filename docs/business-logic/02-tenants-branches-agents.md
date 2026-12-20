# 02 — Tenants, Plans, Branches & Agents

Source: `src/modules/tenancy-access/tenants`

> **Purpose:** Sets up and controls the **operators (tenants)** that use the platform, and the offices (branches) and external sellers (agents) under each operator. It is how the platform owner onboards, prices (plans) and suspends customers of the platform.

## Tenants

> **Purpose:** Onboard an operator, assign its subscription plan, and control whether it may trade.

A tenant is a transport operator using the platform.

**Create (`POST /tenants`)** — Platform Super Admin only.
- Needs an existing plan.
- Name and domain must be unique across tenants (case-insensitive) → `409 Tenant with this name/domain already exists`.
- A new tenant starts with status **APPLIED** and payment model **PLATFORM_COLLECT** (the platform collects customer payments and settles with the tenant later).

**List (`GET /tenants`)** and **Update (`PUT /tenants/:id`)** — Super Admin only.
- Update uses **optimistic concurrency**: the client sends the version it loaded. If someone else saved first → `409 This tenant was changed by someone else. Reload and try again.` The check and save are one atomic step.
- Status and payment model ids must belong to their lookup groups (`TENANT_STATUS`, `PAYMENT_MODEL`).

**Details (`GET /tenants/:id`)** — a tenant user may only read their own tenant (`403 User is not assigned to this tenant`).

**Status effects.** A **SUSPENDED** tenant is read-only: existing customers can still sign in to see bookings, but no new customers can join (see 05). Any other non-active status is refused for customer sign-in.

**Plans (`GET /tenants/plans`)** — Super Admin only; feeds the plan dropdown. Plans are described in the overview.

## Branches (`/tenants/branches`)

> **Purpose:** Model an operator's physical counters and offices, so sales, seat quotas and staff can be tied to a location.

A branch is a counter/office of a tenant. Requires the `MULTI_BRANCH` plan feature.
- Branch name is unique per tenant → `409 Branch with this name already exists for this tenant`.
- The city must be a location of type **CITY**.
- A branch **code** is generated from the name (slug up to 12 chars) and retried up to 5 times if it clashes.
- Listing sorts by city name, not city id.

## Agents (`/tenants/agents`)

> **Purpose:** Let an operator extend sales through outside agents with their own credit limit and commission, without giving them full staff access.

Agents are external sellers with credit limit and commission. Requires `AGENT_NETWORK`.
- Who may create: Platform Super Admin, Tenant Admin, Operations Manager.
- A branch-limited manager may only manage agents of **their own branch** (`403`).
- The branch must belong to the tenant.
- Agent must be unique within the tenant (by the identifying field, e.g. code/email) → `409`.
- New agents default to status **ACTIVE** unless another valid `AGENT_STATUS` is given.
- Posting with an existing agent id updates that agent; the agent must belong to the tenant.

## Tenant scope for the caller
Tenant Admins always use their own tenant. A Super Admin without a tenant membership must send the `tenant_id` cookie for tenant-level actions; without it they get `401 Tenant ID is required in cookie`. A non-numeric cookie → `Invalid tenant ID in cookie`.
