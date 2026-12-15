# CLAUDE.md

Read `AGENTS.md` first. It covers the NestJS 12 ESM rules (`.js` relative imports, `import.meta.dirname`, Vitest `vi.fn()`), Nest first-party packages, and NestJS Observe. This file adds the project-specific details.

## Commands

- `npm run start:dev` runs with watch. `npm run build`, `npm run lint` (oxlint, type-aware) and `npm run format` (prettier) also exist.
- `npm test` runs all unit specs (`*.spec.ts`, beside the code). One file: `npx vitest run src/path/to.spec.ts`. e2e: `npm run test:e2e`.
- The Prisma config file is `prisma7.config.ts`, not the default name. Pass it explicitly, e.g. `npx prisma generate --config prisma7.config.ts` (same for `migrate dev`, `validate`).
- The client is generated into `src/generated/prisma` (gitignored). Regenerate it after editing `prisma/schema.prisma`. Seed script: `tsx prisma/seed.ts`.

## Architecture

- `src/main.ts` sets the global prefix `api`, URI versioning (default `API_VERSION`), helmet, a CORS allow-list from `FRONTEND_URL` (required in production), `TRUST_PROXY`, and a global `StandardSchemaValidationPipe`.
- `src/app.module.ts` registers these globally:
  - `ThrottlerGuard`.
  - `JwtAuthGuard`. Every route needs auth unless it is marked `@Public()`.
  - `TransformResponseInterceptor`. It wraps responses as `{ success, statusCode, message, data, meta? }`. Set the message with `@ResponseMessage()`. Return `{ data, meta }` for paginated results.
  - `HttpExceptionFilter`.
- Domain modules are in `src/modules/`:
  - `auth`
  - `tenancy-access` (tenants, staff-users, approval-requests)
  - `catalog` (locations, service-lines, offerings, resources, schedules, fare-rules, ancillaries, layout-templates)
  - `registries-rules` (currencies, exchange-rates, product-types, attribute-definitions, rules)
  - `customers-integration` (customers, customer-auth, otp, api-keys, webhooks)
  - `lookups`
- Each feature has a controller, a service, and a Zod DTO file under `dto/`. Controllers validate with `@Body({ schema })` and `@Query({ schema })`. `@CurrentUser()` supplies the `AuthUser`.
- `DatabaseService` (`src/database`) extends the generated `PrismaClient` through `@prisma/adapter-pg`. Pool size and timeouts come from the `DB_*` env vars.
- Tenant and access checks live in per-module helpers: `catalog/common/catalog-access.service.ts`, `registries-rules/common/registry-access.service.ts`, `customers-integration/common/tenant-access.service.ts`. Reuse them for new endpoints.
- There are two auth domains. Staff use `JWT_SECRET` with a refresh-token store and cookies (`modules/auth`). Customers use `CUSTOMER_JWT_SECRET` with email OTP login, sent through `@nestjs/mail` (`SMTP_URL`, `MAIL_FROM`).

## Gotchas

- Database ids are `BigInt`. Use `parseIdHeader` (`customers-integration/common/id.ts`) to parse ids from text safely.
- `JWT_SECRET` must be at least 32 characters, with no fallback. `DATABASE_URL` and `FRONTEND_URL` are required in production. `.env` is local-only, and there is no `.env.example`.
- `docs/` holds the API doc v1.1 and SRS v2.0. They define endpoint contracts, so check them before changing an API shape.
