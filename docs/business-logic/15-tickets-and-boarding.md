# 15 — Tickets & Boarding

Source: `src/modules/booking-money/tickets`

> **Purpose:** Proves a passenger **has paid** and lets staff **admit them once** at the gate. It prevents forged, copied or reused tickets and keeps boarding and refunds from clashing.

A ticket is issued per seat when a booking is confirmed. Each has a unique **ticket number** and a **signature** so it cannot be forged.

## Verify (`GET /tickets/:ticketNo/verify`, public)

> **Purpose:** Let anyone check a ticket is genuine without exposing passenger details.

Checks the signature and reports the **current state**. Shows only trip and seat — **never traveler details**, and never the QR payload or signature. With `?qr=<scanned text>` it also answers `qr_matches`.

## Board (`POST /tickets/:ticketNo/board`)

> **Purpose:** Mark a passenger as boarded exactly once and block invalid or duplicate scans.

The body may carry `{ "qr": "<scanned text>" }`, which must match the ticket. Ticket numbers issued before the long random format (six digits) can only be boarded with it.

Permission `booking.board`. A staff scan at the gate: an **ISSUED** ticket becomes **USED** and its booking item **BOARDED**.

Refused with `409` when:
- the ticket signature is not valid;
- the ticket is not ISSUED (already used, cancelled…);
- the booking item is not active, or the booking is not in a boardable status;
- the trip is not in a boardable status — only **OPEN, CLOSED, BOARDING** allow boarding;
- the ticket was *just used* by a concurrent scan.

Boarding takes the same per-booking lock as cancellation, so a passenger can never be boarded and refunded at once. Boarded items can no longer be cancelled, and the booking becomes BOARDED when every remaining passenger has boarded.
