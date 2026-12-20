# 06 — API Keys & Webhooks

Source: `src/modules/customers-integration/{api-keys,webhooks}`

> **Purpose:** Connects an operator's **own website, app, agents and systems** to the platform. API keys let outside software sell and read data; webhooks push events (a booking confirmed, a trip cancelled) out to the operator's systems in real time.

## API keys (`/api-keys`)

> **Purpose:** Give operators and agents safe, revocable credentials for their sites and servers, restricted by origin and plan rate limit.

Permission `apikey.manage`; plan feature `API_ACCESS`.
- Two kinds: **publishable** (public, embedded in a tenant's website/app, restricted by allowed origins) and **server** (secret).
- The secret is shown **once**, at creation: `API key generated; store the secret now, it is shown once`. Only a hash is stored, so a lost secret cannot be recovered — generate a new key.
- A publishable key is public by design and has no usable secret.
- A key can be tied to an **agent**. The agent must exist and be **active**; a suspended or inactive agent gets no new credentials (`400`).
- Rate limit comes from the plan (Growth 300/min, Enterprise 3000/min).

## Webhooks (`/webhooks`)

> **Purpose:** Notify an operator's systems the moment something happens, so they need not keep polling, with a signature to prove the message is genuine.

Permission `webhook.manage`; plan feature `WEBHOOKS` (Growth 5 endpoints, Enterprise 50).
- A tenant registers an HTTPS endpoint and chooses the event types it wants (from a fixed list of event codes).
- The **signing secret** is returned once at registration (`store the signing secret now, it is shown once`). Receivers use it to verify each delivery.
- One URL cannot be registered twice for a tenant → `409 A webhook for this URL already exists (id N)`, otherwise every event would be delivered twice.
- Events are queued through the outbox (e.g. trip status changes, `PAYMENT_CAPTURED`, `BOOKING_CONFIRMED`). An event type that is not seeded yet is skipped with a warning instead of failing the business operation.
