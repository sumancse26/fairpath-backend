# FairPath — Administrator's User Manual

For the people who run the platform and its operators. Screen names match the left-hand menu. For the exact rules behind each step, see [business-logic/](business-logic/00-overview.md).

> You only see menu items your **role** allows and your tenant's **plan** includes. If something is missing, ask a Tenant Admin to check your role, or check the plan (section 12).

---

## 1. Who does what

| Role | Typical person | Can do |
|------|----------------|--------|
| Platform Super Admin | FairPath owner | Everything, across all tenants: create tenants, plans, settlements |
| Tenant Admin | Operator's owner | Everything inside their tenant (staff, catalog, trips, money) |
| Operations Manager | Dispatcher | Catalog, layouts, trips, seat allocation, crew, boarding |
| Counter Staff | Ticket counter | Search, hold, book, take cash, issue tickets, cancel, request refunds |
| Finance Officer | Accountant | Payments, refunds, ledger, promos, settlements, approvals |
| Boarding Supervisor | Gate staff | Scan tickets, mark no-shows, view crew |

---

## 2. Signing in

1. Open the staff site and enter email and password.
2. **5 wrong passwords lock the account for 15 minutes.** Wait, or ask an admin.
3. Your session lasts 15 minutes at a time and renews itself for up to 7 days of activity, with a hard stop at 30 days. After that, sign in again.
4. Always use **Logout** on shared computers.

---

## 3. First-time setup of a new operator (do in this order)

**A. Platform Super Admin**
1. **Tenants → New**: name, domain (optional), plan. The tenant starts as **APPLIED**; set status to **ACTIVE** when approved.
2. **Staff Users → New**: create the operator's first **Tenant Admin** (email, password, role *Tenant Admin*).

**B. Tenant Admin**
3. **Branches** (Growth+): add each counter/office with its city.
4. **Staff Users**: add staff and choose a role. Create **custom roles** under Roles if the standard six do not fit. You can only give permissions you hold yourself.
5. **Catalog → Offerings**: add classes of service (e.g. *AC Sleeper*).
6. **Catalog → Layout Templates**: draw the seat plan and save it as **DRAFT**, then **Publish** it (on plans with approvals, a second person must approve). If the request is rejected the layout shows **Rejected**; edit it or publish it again.
7. **Catalog → Resources**: register each vehicle (identifier, registration number, status **ACTIVE**).
8. **Catalog → Service Lines**: create the route with **at least two stops** in order.
9. **Catalog → Schedules**: set departure time, weekdays and validity dates, and assign a vehicle.
10. **Catalog → Fare Rules**: add an active **BASE** fare for the offering or service line. *Trips cannot be generated without it.*
11. **Operations → Trips → Generate** (section 5).

---

## 4. Catalog — tips and common refusals

| You see | Meaning / fix |
|---------|---------------|
| `Invalid layout: row X, column Y is already used` | Two cells in the same spot. Move one. |
| `Layout template is X; only a DRAFT or REJECTED one can be published` | It is already published or archived. Create a new draft. |
| `Resource already has schedule N at HH:MM…` | The same vehicle is scheduled twice at that time on overlapping dates. Change time, dates or vehicle. |
| `Service line needs at least two stops…` | Add stops to the route. |
| `Resource is X; only an ACTIVE resource can be scheduled` | Set the vehicle to ACTIVE. |
| `A new resource cannot be RETIRED` | Register as ACTIVE, retire later. |

**Changing a fare:** you never edit a fare. Saving the same offering/service line/component/priority creates a **new version**; old bookings keep the price they were sold at. Set a **start date in the future** to schedule a price change with no gap.

---

## 5. Running trips

**Generate trips** (Operations → Trips → Generate): pick a schedule and a date range (**max 31 days**). Dates already generated are skipped; past departures are skipped.

If it fails:
- *No active BASE fare rule…* → add a fare for that date.
- *Resource is already on trip…* → the vehicle is busy; use another or change the schedule.
- *…no PUBLISHED layout template* → publish the layout.

**Open a trip for sale:** Trip → status **OPEN**. Only OPEN trips can be sold.
Status flow: `SCHEDULED → OPEN ⇄ CLOSED → BOARDING → DEPARTED → COMPLETED`. You can **CANCEL** any trip that has not finished. Cancelling releases held seats and customers are refunded in full.

**Delay:** Trip → Delay → choose the stop and minutes. Later stops shift too.

**Vehicle breakdown:** Operations → Resource Swap. Pick the replacement vehicle. Held and sold seats are re-mapped onto its layout. If a sold seat has nowhere to go the swap is refused and nothing changes — choose a vehicle with enough matching seats.

**History:** Trip → Changes shows every status change, delay and swap.

---

## 6. Selling at the counter

1. **Trip Search**: origin, destination, date. Seats shown are those *your channel* may sell.
2. Open the **Seat Map**, pick seats (default max **4 per booking**) → **Hold**. Seats are held for **10 minutes**.
3. Enter **one traveler per seat** and, if given, a promo code → **Create booking**.
4. **Payments**: choose **Counter cash** (staff only), wallet, or an online method. Cash confirms instantly; online methods return a link for the customer.
5. A confirmed booking issues **tickets**. Unpaid bookings **expire after 15 minutes** and the seats return to sale.

If *Seats not available* appears, someone else got them first — choose others.

**Cancelling:** Booking Cancellation → select booking, whole or some seats. Unpaid bookings must be cancelled whole. Paid bookings are refunded according to the refund rules (more notice usually means less deduction). Trip cancelled by the operator = full refund. Boarded passengers cannot be cancelled.

---

## 7. Seat allocation

Allocation → **Rules**: reserve a quota of seats for a channel (Marketplace, Tenant web, Counter, Agent, API). A rule can *release* unsold seats to another pool at a set time.

Allocation → **Move seats**: shift **available** seats between pools for a trip. Close to departure (default **within 120 minutes**) on plans with approvals, this creates an **approval request** instead of moving seats immediately.

---

## 8. Boarding

Ticket Verify & Board: scan or type the ticket number. **Verify** shows trip and seat only. **Board** marks the passenger used.
Boarding works while the trip is OPEN, CLOSED or BOARDING. *Ticket is USED* = already boarded.

---

## 9. Approvals (Growth and Enterprise plans)

- **Raise** a request under Approval Requests (e.g. publish a layout).
- **Review:** anyone with the *approval.review* permission (typically Finance Officer or Tenant Admin) sees **Approve / Reject** on pending requests.
- You **cannot approve your own request** (admins excepted).
- Publishing a layout or moving seats near departure happens automatically on approval.

---

## 10. Money — finance staff

- **Payments / ledger:** every payment, promo and refund is recorded in balanced ledger entries.
- **Late or unusable payments:** if a payment arrives after the booking expired, the trip was cancelled, or the amount changed, the money is kept and a **full refund** is queued.
- **Settlements** (Platform finance only):
  1. Settlements → **Generate**: choose the tenant and cycle dates. The **last day must be over**. Cycles cannot overlap and need exactly one currency.
  2. Review the draft: revenue, promos, refunds, **commission (default 5%)** and payout.
  3. **Approve.** If the ledger changed since drafting, you must draft again.
  Tenants can only view their statements.

---

## 11. Crew management (Growth+)

1. **Crew Members → New**: name, phone (unique), employment type, roles they can fill (e.g. Driver).
2. **Crew Documents → Add**: **choose the exact document type.** A driving licence must be type **Driving license**, not *National ID*. Enter the expiry date.
3. **Crew Leaves**: record leave (max 366 days, no overlaps).
4. **Trip Crew Roster → Assign**: choose trip, person, role. Assignment is refused unless the person is active, has that role, has no leave or overlapping trip, has at least **8 hours rest** between jobs, and — for drivers — a **driving licence valid until the trip ends**.
5. **Replace** a sick or absent person; the substitute passes the same checks and the old assignment is kept as *REPLACED*.

**"Crew member N has no driving licence on file"** — the person has no document of type *Driving license*. Open their documents: if the licence was saved as another type (such as NID), add it again with the correct type. **"…expires on DATE, before the trip ends"** — upload a renewed licence.

---

## 12. Plans and what they include

| Feature | Starter | Growth | Enterprise |
|---------|:------:|:------:|:----------:|
| Branches | 1 | 10 | Unlimited |
| Agent network | – | 100 | Unlimited |
| API keys | – | ✓ (300/min) | ✓ (3000/min) |
| Webhooks | – | 5 | 50 |
| Crew management | – | ✓ | ✓ |
| Approvals (maker-checker) | – | ✓ | ✓ |
| Custom domain | – | ✓ | ✓ |
| Promos (active) | 3 | 25 | Unlimited |
| Supplier integration | – | – | ✓ (20) |
| Dynamic pricing, loyalty | – | – | ✓ |

Changing a tenant's plan: Tenants → edit → plan (Super Admin). If you get *"changed by someone else"*, reload and try again.

---

## 13. Integrations

- **API Keys** (API_ACCESS): create a **publishable** key for the operator's own website (restrict allowed origins) or a **server** key. **The secret is shown only once. Copy it immediately**; lost secrets cannot be recovered, only replaced.
- **Webhooks**: add an HTTPS URL and tick the events you want. Copy the **signing secret** shown once; use it to verify deliveries. A URL can be registered once.
- **Supplier connections** (Enterprise): add supplier endpoint (HTTPS, no passwords in the URL; put credentials in config, they are masked afterwards).

---

## 14. Customers

Customers sign in with an **emailed 6-digit code** (no password): valid **5 minutes**, **3 sends per 5 minutes**, **3 wrong tries** per code. A customer on a **suspended** operator can still see bookings, but new customers cannot join. Staff can view profiles under Customer Profiles.

---

## 15. Server administration (technical owner)

**Required settings (`.env`, never commit it)**

| Setting | Notes |
|---------|-------|
| `DATABASE_URL` | Required in production |
| `JWT_SECRET` | At least 32 characters, no default |
| `CUSTOMER_JWT_SECRET` | Customer sessions |
| `FRONTEND_URL` | Required in production (allowed website origin) |
| `DATA_ENCRYPTION_KEY` | Encrypts crew document numbers — **back it up; losing it makes them unreadable** |
| `SMTP_URL`, `MAIL_FROM` | Sends login codes |
| `PAYMENT_WEBHOOK_SECRET` | Verifies payment callbacks; without it webhooks return 503 |
| `PAYMENT_CHECKOUT_BASE_URL` | Gateway checkout page (replace stub gateway for production) |
| `OTP_TTL_SECONDS` | Code validity (60–3600, default 300) |
| `JWT_EXPIRES_IN` / `JWT_REFRESH_EXPIRES_IN` / `JWT_REFRESH_ABSOLUTE_EXPIRES_IN` | 15m / 7d / 30d defaults |
| `TRUST_PROXY`, `COOKIE_DOMAIN`, `COOKIE_SECURE` | Behind a proxy / HTTPS cookies |
| `THROTTLE_LIMIT`, `THROTTLE_TTL_MS` | Rate limiting |

**Per-tenant tuning (settings table):** `HOLD_TTL_MINUTES` (10), `MAX_SEATS_PER_BOOKING` (4), `BOOKING_PAYMENT_TTL_MINUTES` (15), `ALLOCATION_CUTOFF_MINUTES` (120), `PLATFORM_COMMISSION_PERCENT` (5), `crew.min_rest_hours` (8).

**Commands**

```
npm run start:dev          # run with auto-reload
npm run build && npm run start:prod
npm test                   # unit tests
npx prisma migrate deploy --config prisma7.config.ts   # apply database migrations
npx prisma generate --config prisma7.config.ts          # regenerate the client
tsx prisma/seed.ts         # load roles, permissions, lookups, plans, menu
```

**Background work:** there is no scheduler. Expired holds, unpaid bookings and timed seat releases are cleaned up automatically the next time a request touches that trip. Seat counts are always correct when read.

**Backups:** back up the database and `DATA_ENCRYPTION_KEY` together.

---

## 16. Quick troubleshooting

| Problem | Likely cause and fix |
|---------|----------------------|
| Menu item missing | Role not granted, or plan does not include it |
| Cannot generate trips | Missing BASE fare, unpublished layout, inactive vehicle/line, or vehicle busy |
| Customer cannot get a code | Rate limit (wait), tenant suspended (new customers), or SMTP not set |
| Payment stuck on "pending" | Gateway callback not arriving; check `PAYMENT_WEBHOOK_SECRET` and `X-Signature` |
| Staff locked out | 15-minute lockout; wait |
| "Tenant ID is required in cookie" | Super Admin must choose a tenant first |
| "Tenant could not be resolved" | Customer app must send its publishable key, domain, or `X-Tenant-ID` |
| Crew assignment refused | Read the message: licence, leave, rest hours, overlap or role limit |
| 409 "changed by someone else" | Reload the record and re-apply your edit |
