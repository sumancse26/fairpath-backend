# 18 — Crew Management

Source: `src/modules/crew-management`. Permissions `crew.read`, `crew.manage`; plan feature `CREW_MANAGEMENT` (Growth, Enterprise).

> **Purpose:** Makes sure each trip is **staffed by qualified, available, rested people**. It records crew and their documents, tracks leave, and refuses assignments that break safety or legal rules (for example a driver with no valid licence).

## Crew members (`/crew-members`)

> **Purpose:** Keep a register of drivers and other staff, the roles they can fill, and prevent duplicate identities.

- A member has employment type, status, optional branch, optional linked staff login, and the **roles** they can fill (Driver, Co-driver, Helper, Supervisor … plus product-type-specific roles).
- A **new** member cannot start in a *terminated* status.
- **Phone** must not belong to another active crew member of the tenant (`409`).
- A **staff login** can be linked to **one** person only (`409`).
- A terminated member cannot receive documents or assignments.

## Documents (`/crew-members/:id/documents`)

> **Purpose:** Track licences and certificates and their expiry, protecting sensitive numbers with encryption, so only compliant crew are rostered.

Statutory documents: **DRIVING_LICENSE, NID, HEALTH_CERT, TRAINING_CERT** (lookup group `CREW_DOC_TYPE`).
- `doc_type_id` must be a value of `CREW_DOC_TYPE`. **Use the id of the exact type** — a driving licence recorded under the NID id will not count as a licence.
- The document **number is encrypted** (`DATA_ENCRYPTION_KEY`, AES-256-GCM, stored as `enc:v1:…`) and never written to the audit trail.
- The same document (type + issue date + expiry date) cannot be recorded twice (`409`).
- Marking it verified stamps `verified_by` and `verified_at`.
- Expiry date is **valid through the whole expiry day**.

## Leave (`/crew-members/:id/leaves`)

> **Purpose:** Record time off and block it from clashing with trips the person is already on.

- A new leave is **PENDING** or **APPROVED** only; longest single leave **366 days**.
- Cannot overlap another pending or approved leave of the same person (`409`).
- An approved leave cannot cover a trip the person is already rostered on — replace them on that trip first (`409`).
- Takes the same lock as the roster so a leave and an assignment cannot both slip in.
- **Approve / reject** (`POST /crew-members/:id/leaves/:leaveId/approve|reject`): pending leave only, needs `crew.leave.approve` (Platform Super Admin, Tenant Admin, HR Officer). Recording a new leave as already approved needs it too. Approval is refused while the person is rostered in those dates. Decisions are audited.

## Trip roster (`/trips/:id/crew`)

> **Purpose:** Assign and replace crew on trips only when every safety and availability rule passes.

**Assign (`POST`)** — every rule must pass:
1. Trip is not COMPLETED/CANCELLED, has a schedule, and has not ended.
2. Member is **ACTIVE** and **registered for that role**; the role applies to the trip's product type.
3. Not already on this trip.
4. **Room under the crew requirement** (the service line's own `max_count` for the role, else the product type's).
5. **Driving roles (DRIVER, CO_DRIVER)** need a driving-licence document valid **through the trip's end** (the latest-expiring licence counts). Messages: `has no driving licence on file`, `has no driving licence with an expiry date`, `driving licence expires on YYYY-MM-DD, before the trip ends`.
6. **No approved leave** during the trip.
7. **No overlapping trip**, and at least the tenant's **minimum rest** between jobs (`crew.min_rest_hours`, default **8**, clamped 0–48) → `would have less than N hours of rest next to trip X`.

**Replace (`POST /:tripCrewId/replace`)** — for sick/absent crew. The substitute passes the same checks in the same role. The old assignment becomes **REPLACED** and points to the new one (`replaced_by_id`). Must be a different person; the old assignment must still be active. Both people are locked in id order so two swaps cannot deadlock.

Duty states: ASSIGNED, CONFIRMED, CHECKED_IN count as on the roster; COMPLETED also uses up time for rest/overlap checks. REPLACED and no-show rows do not count.
