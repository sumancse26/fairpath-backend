# 16 — Ledger & Settlements

Source: `src/modules/booking-money/{common/ledger.service.ts,settlements}`. Permission `settlement.manage`.

> **Purpose:** Keeps an **accurate record of all money** and makes sure operators are **paid correctly** after the platform's commission. It gives the platform and each operator a statement they can trust.

## Ledger

> **Purpose:** Record every money event as balanced entries so totals can always be reconciled.

Every money event (payment captured, promo given, refund, prepayment) is written as **balanced entries** (debits = credits) under one business reference type. The ledger is the source of truth for settlements.

## Settlement

> **Purpose:** Calculate and approve what the platform owes each operator for a period, after refunds, promos and commission; operators only view the result.

A **settlement** is a statement of what the platform owes a tenant for a period (a *cycle*). **Tenants only see statements; platform finance drafts and approves them.**

### Draft (`POST /settlements/generate`)
For one tenant (the `tenant_id` cookie), from the ledger within the dates: **revenue** credited by payments, **promo** given, **refunds** reversed.
- Platform finance only (`403 Only platform finance can do this`).
- The cycle's **last day must be over** (`422 A cycle can only be settled once its last day is over`) — an open cycle could still receive entries and the approval would no longer match.
- Cycles of one tenant **cannot overlap** (`409 Cycle overlaps settlement X to Y`).
- No sales or refunds → `422`. More than one currency → `422` (settle each separately).
- **Commission** = `PLATFORM_COMMISSION_PERCENT` tenant setting, default **5%**. Tenant payout = revenue − promo − refunds − commission (as computed in the statement).

### Approve (`POST /settlements/:id/approve`)
- Only a **DRAFT** (`409`). Needs cycle dates and exactly one currency.
- The cycle's revenue is **cleared** into the tenant payable, the platform commission and the promo expense.
- The statement must still describe the ledger. If the ledger for the cycle changed after drafting → `409 …it must be drafted again`.

### List (`GET /settlements`)
A tenant sees its own statements. A Super Admin sees all, or one tenant via header.
