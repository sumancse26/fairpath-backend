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

**Account control** — `PATCH /staff-users/:id/status` (ACTIVE or SUSPENDED), `POST /staff-users/:id/reset-password`, `POST /staff-users/:id/reset-mfa`. Each signs the user out everywhere. Needs Tenant Admin or `staff.manage`; without Tenant Admin the target may have no more access than the caller. Never your own account, never another company's.

**List (`GET /staff-users`, and the role reads)** — needs `staff.manage` or `role.manage`. Super Admin may list any tenant; everyone else is limited to their own tenant. The response says whether the caller may add staff (drives the "Add" button).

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
| HR Officer | View and manage crew, documents, leave and rosters; approve leave |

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
Customers: `customer.read`, `customer.manage`. Supplier: `supplier.manage`. Crew: `crew.read`, `crew.manage`, `crew.leave.approve`.
Platform: `platform.tenant.manage`, `platform.plan.manage`, `platform.config.manage`.

## Feature access

Source: `src/modules/tenancy-access/feature-access` (`/feature-access/*`, console screen **Feature Access**)

> **Purpose:** Open a screen to a whole role, or to one staff member, without building a new role.

- A grant shows the screen in the menu **and** gives the permission that screen carries (`features.permission_code`), so the API accepts its calls.
- A user gets their role's screens (`role_features`, with their company's changes in `tenant_role_features`) plus direct grants (`user_features`). There is no per-user "deny". A feature switched off by the tenant's plan stays hidden.
- A screen carries one permission, usually the viewing one: granting **Bookings** gives `booking.read`, not `booking.create`. Screens sharing a code open the same API reads (e.g. all `catalog.read` screens).
- Managing access needs `role.manage` (or super admin). Non-super admins stay inside their tenant and can only give or remove features they hold.
- System roles are shared by every tenant. A super admin changes them for everyone; a tenant admin's change applies to their own company only and is kept when the seed runs again. Non-super admins cannot change the Tenant Admin role or their own role; nobody can change the super admin role.
- Unticking a screen on a role also takes away its permission from the role, unless another of the role's screens carries it. Permissions with no screen (e.g. `booking.create`) are not touched.
- Granting **Staff Users** gives `staff.manage`, which allows creating staff with roles that carry no more access than the creator's own (never Tenant Admin).
- Checks made on role names are not affected: managing roles stays with the Tenant Admin, and creating agents with the Tenant Admin or Operations Manager.
