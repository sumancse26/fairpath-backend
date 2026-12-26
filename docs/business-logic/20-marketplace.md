# Marketplace

The customer-facing site that sells every listed operator's trips.

## What is listed

A trip shows only when it is `OPEN` and its operator is `ACTIVE` on a plan with
`MARKETPLACE_LISTING`. Seats come from marketplace pools; seats set aside for a
branch are not offered. Responses never include pools, branches, agents, hold
data or travelers.

| Endpoint | Who | Returns |
|---|---|---|
| `GET /marketplace/locations` | anyone | cities, terminals, stops |
| `GET /marketplace/booking-options` | anyone | traveler type, gender and country ids |
| `GET /marketplace/trips/search` | anyone | `origin_id`, `destination_id`, `date`, `travelers`; a city includes its terminals |
| `GET /marketplace/trips/:id` | anyone | stops, seat map, prices, seat and hold limits |
| `GET /holds/:id` | the holder | seats, locked prices, seconds left |
| `GET /customer/bookings` | customer, own site only | bookings across all operators |
| `GET /customer/bookings/:ref` | customer, own site only | travelers, price lines, payments, tickets |
| `POST /customer/session/switch` | customer, own site only | a token for another operator |

## One customer, many operators

A customer token belongs to one operator. Before holding, paying or cancelling,
the site switches the token to that trip's operator: the same identity, that
operator's profile (created on first use, with no consents). The new session
ends when the old one would have; the old token stops working.

"Own site only" means the request carries `X-Proxy-Secret` equal to
`BACKEND_PROXY_SECRET`. An operator's white-label site holds its customers'
tokens and must not be able to reach other operators with them. Without the
variable these endpoints refuse every call.

Blocked customers and other sign-in rules of the target operator apply to a
switch as they do to OTP login.

## Not included

Guests cannot look a booking up by reference and phone; they sign in by email.

## Cancellation preview

`GET /customer/bookings/:ref` includes `cancellation: { allowed, refund_amount }`: what cancelling the
whole booking now would do. It comes from `BookingCancelService.preview`, which uses the same refund
rules, discount share and remaining-payment limit as the cancel itself, and writes nothing. The amount
holds only for the moment asked, because the refund slabs depend on the time left before departure.
