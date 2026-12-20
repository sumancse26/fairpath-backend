# 03 — Staff Users & Roles

Source: `src/modules/tenancy-access/staff-users`

> **Purpose:** Controls **who works inside each operator and what they may do**. It gives every employee an account and a role, so duties are separated (counter, finance, operations, gate) and nobody can exceed their authority.

## Staff users

> **Purpose:** Create employee accounts and place them in a tenant, branch and role.

**Create (`POST /staff-users`)**
- Allowed for an active Platform Super Admin, or an active Tenant Admin of the target tenant.
- Email is globally unique → `409 Staff user with this email already exists`. Two simultaneous creates are decided by the database unique index.
- Password is hashed with bcrypt (10 rounds). It is never returned.
- The role must exist, belong to the tenant (or be a shared system role) and be assignable by the creator. Only a Super Admin can assign the **Platform Super Admin** role (`403`).
- The branch, when given, must belong to the tenant.
- The new user gets an active membership (tenant + branch + role).

**List (`GET /staff-users`)** — Super Admin may list any tenant; everyone else is limited to their own tenant. The response says whether the caller may add staff (drives the "Add" button).

## Roles & permissions

> **Purpose:** Define job functions as sets of permissions, and prevent anyone from granting more power than they hold (privilege escalation).

Seeded system roles (shared by every tenant, cannot be edited or deleted):

| Role | Purpose / key permissions |
|------|---------------------------|
| Platform Super Admin | Every permission |
| Tenant Admin | Every non-platform permission |
| Operations Manager | Catalog, layouts, trips, allocation, holds, boarding, crew, approval requests, reports |
| Counter Staff | Search/hold seats, create & cancel bookings, take payments, issue tickets, request refunds, view customers |
| Finance Officer | Payments, refunds (request/approve), ledger, settlements, promos, approvals (request/review), reports |
| Boarding Supervisor | View trips and bookings, board passengers, mark no-shows, view crew |

**Custom roles** (`/staff-users/roles`)
- A tenant can create its own roles. New roles start **empty** unless permissions or menu features are given.
- Role names are unique (`409 Role "x" already exists`).
- **No privilege escalation:** anyone except a Super Admin can only grant permissions and menu features their own role holds. Others → `403 … not found or not yours to grant`.
- Only a tenant's custom roles can be changed or deleted; system roles → `403 System roles cannot be changed`.
- A role assigned to staff cannot be deleted → `409 Role is assigned to staff users; reassign them before deleting it`.
- Deleting a role removes its menu-feature grants automatically.
- Tenant users cannot see or assign the platform role.

## Permission codes (full list)
Tenancy & access: `staff.manage`, `role.manage`, `branch.manage`, `agent.manage`, `setting.manage`, `apikey.manage`, `webhook.manage`, `approval.request`, `approval.review`, `audit.read`.
Catalog: `catalog.read`, `catalog.manage`, `layout.publish`, `rule.manage`, `fare.manage`.
Operations: `trip.read`, `trip.manage`, `trip.change`, `allocation.manage`, `hold.create`, `hold.release`.
Booking & money: `booking.read`, `booking.create`, `booking.cancel`, `booking.board`, `payment.capture`, `payment.read`, `ticket.issue`, `ticket.void`, `refund.request`, `refund.approve`, `promo.manage`, `ledger.read`, `settlement.manage`, `report.view`.
Customers: `customer.read`, `customer.manage`. Supplier: `supplier.manage`. Crew: `crew.read`, `crew.manage`.
Platform: `platform.tenant.manage`, `platform.plan.manage`, `platform.config.manage`.
