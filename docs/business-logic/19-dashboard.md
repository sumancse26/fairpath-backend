# 19 — Dashboard

Source: `src/modules/operations-allocation/dashboard` (`GET /dashboard?date=YYYY-MM-DD`, console home)

> **Purpose:** Show each staff member the day's figures they are allowed to see.

Every role may open it. Each section needs its own permission (from the role or a [feature grant](03-staff-users-and-roles.md)) and is `null` without it.

| Section | Permission | Contents |
|---|---|---|
| `trips` | `trip.read` | Non-cancelled trips departing on the date (first 50), seat totals over all of them, vehicle warnings |
| `trips.items[].crew` | `crew.read` | Required, assigned and missing crew |
| `sales` | `booking.read` | Bookings **made** on the date with status CONFIRMED, BOARDED or COMPLETED, by channel and currency; the 5 latest bookings of any date and status |
| `refunds` | `refund.approve` | All refunds still REQUESTED or PENDING_APPROVAL |

- The day runs midnight to midnight in Asia/Dhaka. Amounts are minor units and currencies are never added together.
- Staff see their own company. A super admin sees the company named by the `tenant_id` cookie, or all of them.
- Seats come from seat quantities; container units with child units are not counted, and lapsed holds are not counted as held.
- Required crew is the minimum per role (the service line's rule, else the product type's); one role cannot cover another.
- Warnings, for trips not yet departed: no vehicle assigned (except real-time supplier trips), or a vehicle document type whose latest copy expired before the date.
- Customer phone numbers are masked. Lists are not limited by branch.
