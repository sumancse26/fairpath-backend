# 04 — Approval Requests (Maker-Checker)

Source: `src/modules/tenancy-access/approval-requests`. Needs the `MAKER_CHECKER` plan feature (Growth and Enterprise).

> **Purpose:** Adds a **second pair of eyes** to risky actions. One person asks, another approves, so one employee cannot alone publish a seat layout, release seats near departure, or approve a sensitive financial change. It reduces fraud and costly mistakes and leaves an audit record.

## Idea
A **maker** asks for a sensitive change. A different **checker** approves or rejects it. Only on approval does the change happen.

## Action types
`REFUND_OVER_LIMIT`, `FARE_CHANGE`, `LAYOUT_PUBLISH`, `RULE_CHANGE`, `ALLOCATION_CHANGE_NEAR_DEPARTURE`, `PAYOUT_APPROVAL`, `AGENT_CREDIT_LIMIT_CHANGE`, `KYC_OVERRIDE`.

Only two are carried out automatically on approval:
- **LAYOUT_PUBLISH** — approving turns the DRAFT layout template into PUBLISHED; rejecting turns it REJECTED.
- **ALLOCATION_CHANGE_NEAR_DEPARTURE** — moves the requested seats into their new pool.

The others are recorded decisions that people act on.

## Statuses
`PENDING` → `APPROVED` or `REJECTED`. Final states cannot change.

## Rules
**Submit (`POST /approval-requests`)**
- Needs permission `approval.request`.
- Needs a tenant (cookie for Super Admin).
- Stored as PENDING with the maker, action type and a JSON payload; the action type must exist in the lookup table.

**List (`GET /approval-requests`)** — each row says `can_decide` for the viewer: the request is pending, they hold `approval.review`, and it is not their own (unless they are a Super/Tenant Admin). The response also says whether the viewer may raise requests, so the "New request" button can be hidden.

**Checkers (`GET /approval-requests/checkers`)** — active staff in the tenant holding `approval.review`.

**Decide (`POST /approval-requests/:id/approve|reject`)**
- Needs `approval.review`.
- Must belong to the caller's tenant (`403` otherwise).
- **The maker cannot approve or reject their own request** (`403`) — except Super Admins and Tenant Admins.
- Already decided → `409 Approval request is already APPROVED/REJECTED`.
- The status flip is conditional on still being PENDING, so two checkers deciding at once cannot both succeed (`409 no longer pending`).
- The follow-up action runs **in the same transaction** as the decision, so they cannot diverge.
  - Layout publish fails with `409` if the request has no `layout_id` or the template is no longer a DRAFT or REJECTED one of this tenant.
  - Seat move fails with `409` if the request has no seats.
- Every decision is written to the audit trail.

## Caching
Permission lookups are cached for 30 seconds and lookup ids for 10 minutes, so role changes reach running instances within ~30 s.
