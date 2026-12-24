# FairPath — Business Logic Overview

FairPath is a multi-tenant ticketing and operations platform (bus, and other "product types"). A **platform** owner runs it; **tenants** (transport operators) sell seats through their own staff, counters, agents, websites and API clients; **customers** book and pay.

This folder describes the business rules of each feature as the code enforces them. Each file names the source module so you can check a rule against the code.

| # | File | Feature | Purpose |
|---|------|---------|---------|
| 01 | [01-authentication.md](01-authentication.md) | Staff login, sessions, lockout, navigation menu | Keep only genuine staff in, and show each person only their menu |
| 02 | [02-tenants-branches-agents.md](02-tenants-branches-agents.md) | Tenants, plans, branches, agents | Onboard and control operators, their offices and agents |
| 03 | [03-staff-users-and-roles.md](03-staff-users-and-roles.md) | Staff accounts, roles, permissions | Decide who works in each operator and what they may do |
| 04 | [04-approval-requests.md](04-approval-requests.md) | Maker-checker approvals | Second-person approval for risky actions |
| 05 | [05-customers.md](05-customers.md) | Customer OTP login, profiles, saved travelers | Passwordless customer sign-in, profiles, saved travelers |
| 06 | [06-api-keys-and-webhooks.md](06-api-keys-and-webhooks.md) | API keys, webhook endpoints | Connect operators' own sites and systems to the platform |
| 07 | [07-registries-and-rules.md](07-registries-and-rules.md) | Product types, currencies, exchange rates, attributes, rules | Shared reference data and configurable policies |
| 08 | [08-catalog.md](08-catalog.md) | Locations, offerings, resources, service lines, schedules, layouts, ancillaries | Define what an operator sells: places, vehicles, seat plans, routes, timetables |
| 09 | [09-fare-rules.md](09-fare-rules.md) | Fare pricing and versioning | Set seat prices and keep price history |
| 10 | [10-trips.md](10-trips.md) | Trip generation, search, status, delays | Turn timetables into sellable departures and run them |
| 11 | [11-holds-seatmap-swap.md](11-holds-seatmap-swap.md) | Seat holds, seat map, vehicle swap | Never sell a seat twice; replace a broken vehicle |
| 12 | [12-allocation.md](12-allocation.md) | Seat pools, allocation rules, moving seats | Share seats between sales channels |
| 13 | [13-bookings-and-cancellation.md](13-bookings-and-cancellation.md) | Bookings, promos, cancellation, refunds | Turn held seats into purchases; cancel and refund fairly |
| 14 | [14-payments.md](14-payments.md) | Payments, gateway webhook, capture | Collect money and confirm bookings safely |
| 15 | [15-tickets-and-boarding.md](15-tickets-and-boarding.md) | Ticket verification and boarding | Prove payment and admit each passenger once |
| 16 | [16-settlements-and-ledger.md](16-settlements-and-ledger.md) | Ledger, settlements, commission | Record all money and pay operators correctly |
| 17 | [17-supplier-integration.md](17-supplier-integration.md) | Supplier connections and external mappings | Sell seats from outside suppliers |
| 18 | [18-crew-management.md](18-crew-management.md) | Crew, documents, leave, trip roster | Staff every trip with qualified, rested crew |
| 19 | [19-dashboard.md](19-dashboard.md) | Console home figures | Show each person the day’s numbers they may see |
| — | [../USER_MANUAL.md](../USER_MANUAL.md) | How to run the platform day to day |

## Cross-cutting rules (apply everywhere)

**Tenancy.** Almost all data belongs to one tenant. Tenant staff only ever see their own tenant. A *Platform Super Admin* may work across tenants and picks one with the `tenant_id` cookie or `X-Tenant-ID` header where a write needs a tenant.

**Authentication.** Every route requires a login unless marked public. Staff and customers are two separate login systems with different secrets (see 01 and 05). Public routes: login, refresh, logout, customer OTP, payment webhook, ticket verify.

**Permissions.** Staff actions need a permission code on their role (for example `catalog.manage`, `trip.manage`). Super Admins have all of them. A role can never hand out a permission the giver does not hold (no privilege escalation).

**Plans and features.** A tenant's plan switches capabilities on or off: `MULTI_BRANCH`, `AGENT_NETWORK`, `API_ACCESS`, `WEBHOOKS`, `SUPPLIER_INTEGRATION`, `CREW_MANAGEMENT`, `DYNAMIC_PRICING`, `PROMOS`, `LOYALTY`, `MAKER_CHECKER`, `CUSTOM_DOMAIN`, `MARKETPLACE_LISTING`. Menu items for a switched-off feature are hidden, and the API refuses them.

| Plan | Notable limits |
|------|----------------|
| STARTER | 1 branch, no agents/API/webhooks/crew/supplier/maker-checker; promos up to 3 active |
| GROWTH | 10 branches, 100 agents, API 300 req/min, 5 webhooks, crew, maker-checker, custom domain, 25 promos |
| ENTERPRISE | Unlimited branches/agents, API 3000 req/min, 50 webhooks, 20 supplier connections, dynamic pricing, loyalty, unlimited promos |

**Maker-checker (four-eyes).** On plans with `MAKER_CHECKER`, sensitive actions (publishing a layout, moving seats close to departure) do not happen immediately. They raise an approval request that a different person approves (see 04).

**Versioned rules.** Fare rules and business rules are never edited in place. A change creates a new version and deactivates the old one, so existing bookings keep pointing at the exact rule they were priced with.

**Idempotency.** Creating holds, bookings, payments and cancellations requires an `Idempotency-Key` header (8–50 characters). Repeating the same request with the same key returns the first response. Reusing a key for a different request is refused with 422. Keys are remembered for 24 hours.

**Inventory locking.** Seat changes happen inside a per-trip lock and read seats `FOR UPDATE`, so two buyers can never get the same seat.

**Lookups.** Coded values (statuses, types, methods, channels, roles) are rows in the lookup tables, not hard-coded enums. A coded id must belong to the right lookup group.

**Time.** Operating time zone is fixed at UTC+06:00 (Asia/Dhaka). There is no daylight saving. A calendar date such as a licence expiry is valid through the whole of that day.

**Money.** Amounts are stored in minor units. Discounts and refunds round down.

**Audit.** Important writes append to an audit trail inside the same transaction as the change.

**Response shape.** Every response is `{ success, statusCode, message, data, meta? }`. Lists return `meta` with `total`, `page`, `limit`, `pages`.

**Throttling.** A global rate limiter protects all routes (`THROTTLE_LIMIT`, `THROTTLE_TTL_MS`).

## Seat / trip lifecycle in one picture

```
Setup:   product type → offering → layout (DRAFT → PUBLISHED) → resource (vehicle)
         → service line (route + stops) → schedule → BASE fare rule
Operate: generate trips → open → customers hold seats → book → pay → ticket
         → board → depart → complete
Money:   payment → ledger → settlement (draft → approved) → tenant payout
```
