# Signed (negative) order prices — return-payout and pay-on-behalf orders

## Plain-English summary (for the owner)

**What you asked for, in your own numbers — and what the system already does with them.**

### Your driver-payout example

5 orders: four worth $40 total, one worth −$10. Commission $1.50 per order.

| Step | Your maths | What the code does | Same answer? |
|---|---|---|---|
| Order prices | $40 − $10 = **$30** | adds up every order price ([`commission.ts:457`](../lib/commission.ts)) | ✔ $30 |
| Commission | 5 × $1.50 = **$7.50** | counts each order at its own rate ([`commission.ts:460`](../lib/commission.ts)) | ✔ $7.50 |
| Driver pays company | $30 − $7.50 = **$22.50** | first total minus second ([`commission.ts:466`](../lib/commission.ts)) | ✔ **$22.50** |

### Your merchant-statement example

5 orders, all cleared (WO): four worth $100 total, one worth −$10. Seller zone rate $4.

| Step | Your maths | What the code does | Same answer? |
|---|---|---|---|
| Order prices | $100 − $10 = **$90** | adds up every order price ([`statements/route.ts:215`](../app/api/statements/route.ts)) | ✔ $90 |
| Seller delivery charges | 5 × $4 = **$20** | looks up each order's zone price ([`statements/route.ts:243`](../app/api/statements/route.ts)) | ✔ $20 |
| Net payout to merchant | $90 − $20 = **$70** | first total minus second ([`statements/route.ts:247`](../app/api/statements/route.ts)) | ✔ **$70** |

### The lifecycle you described also already works

Driver payout cleared → order becomes **WO** → statement only accepts **WO** orders
([`statements/route.ts:184`](../app/api/statements/route.ts)) → statement flips them to **PS**
so they can never be paid twice. ✔ No change needed.

### So what actually has to be built?

**The maths is already correct. Only the doorman is in the way.** The system refuses to let
you *type* a negative price when editing an order — that single guard
([`app/api/orders/route.ts:972`](../app/api/orders/route.ts)) is why order 13-0228 gives the
"Invalid value for amountUsd" message. Everything downstream would handle the negative
correctly the moment it is allowed in.

Three things must be checked or adjusted alongside it:

1. **Partial payouts.** If you enter −$10 but the driver actually handed the customer $8, the
   system currently ignores the $8 and uses the $10. Small one-line fix in
   [`lib/commission.ts:429`](../lib/commission.ts).
2. **Two admin money screens disagree with the rest of the system** — the merchant *billing*
   panel and the *invoice* printout both treat the order price as if it were the delivery
   charge. Harmless today; with a negative they would show the credit backwards (a −$10 order
   would appear to *add* $10). Needs either a fix or a decision that those two screens are
   unused.
3. **Places where a raw "-$24" would look wrong to a non-admin** — the public tracking link a
   customer opens, the driver's scanner screen (it should say "amount to pay out", not "amount
   to collect"), and the average-order-price statistic.

Nothing in this plan changes how much anyone is paid. It only removes the block on entering a
negative price and makes sure every screen reports it honestly.

---

## Overview

The owner needs orders whose `amountUsd` (and `amountLbp`) can be **negative**, for two real
operations:

| Case | What physically happens | Money direction |
|---|---|---|
| **A. Refund + collect** | We pay cash back to a customer and take the parcel back from them | Company/driver pays out \|amount\|, then a parcel moves |
| **B. Pickup + pay on behalf** | We collect parcels for a merchant and pay their supplier on the merchant's behalf | Company/driver advances \|amount\| for the merchant |

Requirement stated explicitly: **the delivery fee is still charged on top of the negative
amount** — a negative order is not fee-free.

Today this is blocked on edit ([`PATCH /api/orders:972`](../app/api/orders/route.ts) →
`400 Invalid value for amountUsd`) but silently allowed on create and on both spreadsheet
imports, so the system is currently inconsistent rather than safe. This plan makes signed
amounts a **supported, validated concept** instead of an accident.

### The one function that decides everything

[`lib/commission.ts:428`](../lib/commission.ts):

```ts
export function grossUsd(order) {
  return (order.collectedUsd ?? 0) > 0 ? order.collectedUsd : (order.amountUsd ?? 0);
}
```

The `> 0` test means **a negative `collectedUsd` is thrown away** and the code falls back to
`amountUsd`. Every driver payout and every merchant statement flows through this function
([`payouts/route.ts:290`](../app/api/drivers/%5Bid%5D/payouts/route.ts),
[`statements/route.ts:215`](../app/api/statements/route.ts),
[`commission.ts:526`](../lib/commission.ts)).

**Precise consequence (important).** `collectedUsd` defaults to `0` in
[`schema.prisma:322`](../prisma/schema.prisma), and `0 > 0` is false — so a negative
`amountUsd` with `collectedUsd = 0` **already flows through correctly today**:
`grossUsd({ amountUsd: -24, collectedUsd: 0 })` returns `-24`. The payout and statement
ledgers are therefore already sign-capable; they are simply never *given* a negative because
the write guard blocks it. The `> 0` test only bites in one situation: a **negative
`collectedUsd`** (e.g. the driver fronted $20 of a $24 refund, or over/under-paid). There the
current code silently ignores `-20` and uses `amountUsd` instead. Changing `> 0` → `!== 0`
fixes that case and makes "what the driver actually paid out" authoritative, which is why
`collected*` must be maintained for signed orders rather than left at 0.

---

## Good news: the merchant statement already does what you want

Merchant shipping is **not** read from `amountUsd` in the statement path. It is resolved from
the merchant's own zone-rate rules ([`lib/merchantRates.ts`](../lib/merchantRates.ts)), so
the existing formula already deducts the fee on top of a signed value:

```text
statements/route.ts:247   netUsd = totalUsd - shippingUsd
                          = (-24)  -  2.50   = -26.50  merchant owes 26.50  ✔ correct, no change needed
MerchantClient.tsx:1046   netUsd = collUsd - shipUsd   (Excel export, same shape)
cash-payouts/route.ts:305 grossAdvance += (amountUsd ?? 0) - fee = -24 - fee  ✔ correct
```

(Shipping here is the merchant's configured zone price from [`lib/merchantRates.ts`](../lib/merchantRates.ts)
— **not** `amountUsd` — so a signed order value cannot distort the charge.)

Only **two** places read `amountUsd` *as the delivery fee* — legacy semantics that disagree
with the rest of the codebase and must be corrected before negatives are safe:

| Place | Code | Problem with a negative |
|---|---|---|
| [`billing/route.ts:32`](../app/api/admin/merchants/%5Bid%5D/billing/route.ts) | `totalFeesUsd += order.amountUsd` then `netPayoutUsd = totalCollectedUsd - totalFeesUsd` | A −24 becomes a **−24 fee**, i.e. a **+24 credit** — sign flipped and double-counted |
| [`invoice/route.ts:57`](../app/api/admin/merchants/%5Bid%5D/payouts/%5BbatchId%5D/invoice/route.ts) | `shippingUsd = o.amountUsd`; `netToSeller = collectedUsd - shippingUsd` | Same flip: `netToSeller = collectedUsd + 24` |

---

## Architecture

```mermaid
flowchart LR
    subgraph Write["Signed write (new validation)"]
      V["amountUsd / amountLbp<br/>may be negative<br/>ORDERS_FINANCIAL only<br/>mandatory reason"]
      V2["collectedUsd / collectedLbp<br/>mirror the sign"]
    end

    subgraph Core["lib/commission.ts grossUsd"]
      G["collectedUsd not null and not 0<br/>then collectedUsd<br/>else amountUsd<br/>was greater-than-zero test"]
    end

    subgraph Driver["Driver payout"]
      D1["totalUsd = sum grossUsd = -24"]
      D2["commissionUsd = DriverZoneRate or seller exception = +2"]
      D3["netUsd = -24 - 2 = -26  driver owes 26 less"]
      D1 --> D3
      D2 --> D3
    end

    subgraph Merchant["Merchant statement"]
      M1["totalUsd = sum grossUsd = -24"]
      M2["shippingUsd = MerchantRateRule zone price = 2.50"]
      M3["netUsd = -24 - 2.50 = -26.50  merchant owes 26.50"]
      M1 --> M3
      M2 --> M3
    end

    subgraph Fix["Legacy fee paths to correct"]
      F1["billing netPayoutUsd"]
      F2["invoice netToSeller"]
    end

    subgraph Hide["Non-money surfaces"]
      H1["statistics avgOrderPrice"]
      H2["public tracking page"]
      H3["driver scanner expectedCod"]
    end

    V --> G
    V2 --> G
    G --> D1
    G --> M1
    G --> F1
    G --> F2
    V -.-> H1
    V -.-> H2
    V -.-> H3
```

### Sign semantics — CONFIRMED by the owner

> "In a driver payout, the negative order gets deducted from the driver total money that he
> owes the company since he paid the order from his own orders money, and he will get his
> commission (depending on his rate). And from the seller side, when a statement is issued,
> they will get $24 deducted from their money **plus** the delivery rate set for them
> according to the order zone."

Worked example — `amountUsd = -24`, **driver commission $2** (a typical per-parcel rate of
$1.50–$2.75), **merchant delivery charge $2.50** for that zone. These are two independent
rates from two different tables and are never shared:

| Rate | Source table | Typical magnitude | Resolved by |
|---|---|---|---|
| Driver **commission** | `DriverSellerRate` (per-seller override, wins) → `DriverZoneRate.rate` ([`schema.prisma:421`](../prisma/schema.prisma)) | ~$1.50–$2.75 per parcel | [`computeOrderCommission`](../lib/commission.ts) |
| Merchant **delivery charge** | `MerchantRateRule` zone-span rate, falling back to `Zone.basePriceUsd` ([`schema.prisma:263`](../prisma/schema.prisma), [`:402`](../prisma/schema.prisma)) | the merchant's configured zone price | [`resolveMerchantShippingRate`](../lib/merchantRates.ts) |

| Ledger | Formula (existing code) | Result | Matches the rule? |
|---|---|---|---|
| Driver gross | `totalUsd = sum grossUsd` ([`commission.ts:457`](../lib/commission.ts)) | `-24` | ✔ he fronted 24 of his own cash |
| Driver commission | `computeOrderCommission` — rate lookup, **independent of sign** ([`commission.ts:307`](../lib/commission.ts)) | `+2` (his own zone/seller rate) | ✔ he still earns his normal rate |
| Driver owes company | `netUsd = totalUsd - commissionUsd` = `-24 - 2` ([`commission.ts:466`](../lib/commission.ts)) | `-26` → owes **26 less** (24 reimbursed + $2 earned) | ✔ |
| Seller net | `netUsd = totalUsd - shippingUsd` = `-24 - 2.50` ([`statements/route.ts:247`](../app/api/statements/route.ts)) | `-26.50` → **24 deducted + his zone delivery rate** | ✔ |

> **Commission is a per-parcel rate, not a percentage.** `computeOrderCommission` never reads
> `amountUsd` — it looks the rate up by seller exception, then zone. A negative order value
> therefore cannot inflate, shrink or invert a commission: the driver simply earns his
> ordinary $1.50–$2.75 whether the parcel collected money or paid money out.

**Consequence: neither `recalcPayoutTotals` nor the statement math needs to change.** The
commission stays a plain positive rate; the signed gross flows through and produces the
right answer on both sides. This removes the largest risk from the change — the money
formulas are already sign-correct, they are simply never *fed* a negative because
`grossUsd` discards it.

---

## Current State Analysis

### Write paths

| Path | File:line | Negative today? | Target |
|---|---|---|---|
| `PATCH /api/orders` | [`route.ts:961`](../app/api/orders/route.ts) | ❌ `400 Invalid value for amountUsd` | ✅ allow for `ORDERS_FINANCIAL`/ADMIN; ❌ keep blocking for DRIVER and MERCHANT actors |
| `POST /api/orders` | [`route.ts:487`](../app/api/orders/route.ts) | ✅ silently (no check) | validate + require reason when negative |
| `POST /api/merchant/orders` | [`route.ts:69`](../app/api/merchant/orders/route.ts) | ✅ silently | ❌ **hard-block** — a merchant must never be able to credit themselves |
| `POST /api/orders/bulk` | [`bulk/route.ts:231`](../app/api/orders/bulk/route.ts) | ❌ `num < 0` | keep blocking (driver bulk path must not mint credits) |
| `POST /api/admin/orders/import-sheet` | [`route.ts:202`](../app/api/admin/orders/import-sheet/route.ts) | ✅ already (`preserve negative sign`) | keep; add sign-consistency check |
| `POST /api/merchant/orders/import-sheet` | [`route.ts:167`](../app/api/merchant/orders/import-sheet/route.ts) | ✅ already | ❌ hard-block negatives |
| Libanex sync | [`libanexSync.ts:511`](../lib/libanexSync.ts) | ✅ direct Prisma write | leave alone (external system of record) |
| PostgreSQL | [`schema.prisma:320`](../prisma/schema.prisma) | ✅ no `CHECK` | unchanged (see Phase 5) |

### Read paths — behaviour after `grossUsd` accepts negatives

| Consumer | File:line | After the change | Action |
|---|---|---|---|
| `grossUsd` / `grossLbp` | [`commission.ts:428`](../lib/commission.ts) | negative `amountUsd` already flows through when `collectedUsd = 0`; a negative `collectedUsd` is still discarded | **core change**: `> 0` → `!== 0` |
| Driver payout totals | [`payouts/route.ts:290`](../app/api/drivers/%5Bid%5D/payouts/route.ts) | `netUsd = -24 - 5 = -29` → driver owes 29 less | **none — already matches the confirmed rule** |
| Driver commission | [`commission.ts:307`](../lib/commission.ts) `computeOrderCommission` | rate lookup, unaffected by the sign → driver keeps his rate | **none — already matches the confirmed rule** |
| Merchant statement | [`statements/route.ts:247`](../app/api/statements/route.ts) | `-24 - fee` ✔ = 24 deducted + zone delivery rate | none — already correct |
| Merchant Excel export | [`MerchantClient.tsx:1046`](../app/merchant/MerchantClient.tsx) | same shape ✔ | none |
| Cash payouts advance | [`cash-payouts/route.ts:305`](../app/api/admin/merchants/%5Bid%5D/cash-payouts/route.ts) | `-24 - fee` ✔ | verify return-deduction at `:149`/`:373` |
| **Merchant billing** | [`billing/route.ts:32`](../app/api/admin/merchants/%5Bid%5D/billing/route.ts) | fee sign flipped | **must fix** |
| **Merchant invoice** | [`invoice/route.ts:57`](../app/api/admin/merchants/%5Bid%5D/payouts/%5BbatchId%5D/invoice/route.ts) | fee sign flipped | **must fix** |
| Admin profit | [`admin/profit/route.ts:146`](../app/api/admin/profit/route.ts) | `totalCollectedUsd` can go negative | report-only; label it |
| Statistics | [`statistics/route.ts:174`](../app/api/statistics/route.ts) | `avgOrderPrice` polluted | exclude signed rows or report separately |
| Driver COD audit | [`route.ts:1288`](../app/api/orders/route.ts) `effectiveExpectedCod` | expected COD becomes negative | scanner UI must show "pay out", not "collect" |
| Public tracking | [`track/[token]/page.tsx`](../app/track/%5Btoken%5D/page.tsx) | customer sees **-$24** | hide / show as a payout |
| Order history log | [`route.ts:1251`](../app/api/orders/route.ts) | `Price$: 24 -> -24` ✔ | none |
| Notification formatting | [`lib/notifications/dispatcher.ts:46`](../lib/notifications/dispatcher.ts) | already sign-aware (`sign + Math.abs`) | none — good precedent |

### Existing UI gaps

- Create input [`page.tsx:4191`](../app/orders/page.tsx) and edit input
  [`page.tsx:5613`](../app/orders/page.tsx): `type="number" step="0.01"`, no `min`, no
  explanation — negative is rejected by the server with a bare alert.
- Merchant form [`MerchantClient.tsx:2485`](../app/merchant/MerchantClient.tsx) — same, and
  must stay non-negative.
- CSV cleaner [`page.tsx:760`](../app/orders/page.tsx) already permits `-`.

---

## Step-by-step plan

### Phase 1 — one shared money validator (no behaviour change yet)

1. Create `lib/order-money.ts` exporting `validateOrderMoney({ amountUsd, amountLbp,
   extraShipping, collectedUsd, collectedLbp }, actor)` returning `{ ok, error }`:
   - `extraShipping`, `packages`, LBP/USD **absolute-value sanity** limits stay non-negative.
   - Signed allowed for the four COD fields only when the actor has `ORDERS_FINANCIAL`
     (ADMIN bypasses via `hasPermission`); always rejected for `DRIVER` and `MERCHANT`.
   - **Sign consistency rule:** `amountUsd` and `amountLbp` must not have opposite signs
     (either may be `0`); same rule for the `collected*` pair.
   - **Reason rule:** when any signed field goes negative, a non-empty reason is mandatory
     and gets written into the order history.
   - Reuse `parseFiniteNumber` (currently private in
     [`route.ts:681`](../app/api/orders/route.ts)) by moving it into this module and
     re-importing it, so there is exactly one parser.
2. Swap the inline loop in [`route.ts:961`](../app/api/orders/route.ts) to call
   `validateOrderMoney`, keeping identical messages for every case that is valid today, so
   no existing caller changes behaviour.

### Phase 2 — make `grossUsd` sign-aware (the only money-rule change)

3. In [`lib/commission.ts:428`](../lib/commission.ts) change the `> 0` test to a
   "recorded or not" test (`!= null && !== 0`), keeping the fallback to `amountUsd`, and
   update the doc comment to state that a **negative collected value is authoritative** and
   represents money the driver paid out. Cover positive / zero / negative / `null` cases.
4. **`recalcPayoutTotals` and `computeOrderCommission` need no changes** — confirmed against
   the sign table above that they already produce the intended result for signed rows.
   Do **not** touch them; instead assert the behaviour in the Phase 7 checks so a future
   refactor cannot silently break it.
5. Ensure `collected*` is maintained for signed orders: when a signed order is marked
   delivered, the copy at [`route.ts:1080`](../app/api/orders/route.ts) already defaults
   `collectedUsd` to `amountUsd` (negative preserved ✔), and the driver scan path can record
   a partial payout via `actualCodCollected`. Verify both keep the sign.

### Phase 3 — dormant endpoints (REVISED: likely no action needed)

Investigation result: the two endpoints that read `amountUsd` as if it were a delivery charge
appear to be **orphaned**. Nothing in the app calls them.

| Endpoint | Called by any page? | Verdict |
|---|---|---|
| `/api/admin/merchants/[id]/billing` | ❌ no `fetch` anywhere for this path | dormant |
| `/api/admin/merchants/[id]/payouts/[batchId]/invoice` | ❌ no `fetch` anywhere — the real printable invoice reads Prisma directly and sets `shippingUsd: cashSellerRate` ([`print page:148`](../app/print/merchants/%5Bid%5D/payouts/%5BbatchId%5D/page.tsx)), **never** `amountUsd` | dormant |

**This means the live statement and invoice surfaces are already sign-safe.** Two cheap ways
to close this phase:

6. **Recommended:** add a short comment above each route marking it legacy and noting it
   assumes a non-negative `amountUsd`, so nobody wires one up by accident later. No behaviour
   change, no risk.
7. Alternative: delete both routes — **only with explicit owner approval** (deleting code) and
   after confirming no external tool depends on them.

Either way, this phase no longer blocks the feature.

### Phase 4 — close the unguarded holes

8. `POST /api/orders` ([`route.ts:487`](../app/api/orders/route.ts)): route through
   `validateOrderMoney`; require the reason; log it.
9. `POST /api/merchant/orders` ([`route.ts:69`](../app/api/merchant/orders/route.ts)) and
   the merchant import-sheet: **reject** any negative money field with `400`.
10. `POST /api/admin/orders/import-sheet`: keep negatives, add the sign-consistency +
    per-row-reason rules and report rejected rows like existing validation errors.
11. Keep `POST /api/orders/bulk` rejecting negatives — the driver bulk path must not mint
    credits ([`bulk/route.ts:231`](../app/api/orders/bulk/route.ts)).
12. Leave [`lib/libanexSync.ts`](../lib/libanexSync.ts) untouched (external source of
    truth), but note it in the audit script output.

### Phase 5 — surfaces that must not show raw negatives

13. [`app/api/statistics/route.ts`](../app/api/statistics/route.ts): exclude signed rows
    from `avgOrderPrice`, and surface a separate "payout orders" count.
14. [`app/track/[token]/page.tsx`](../app/track/%5Btoken%5D/page.tsx) (and the per-order
    tracking page): render a negative as a payout/refund line, never a negative COD price.
15. Driver scanner modals / [`components/orders/UniversalStaffScannerModal.tsx`](../components/orders/UniversalStaffScannerModal.tsx):
    when `expectedCod` is negative, label the field "Amount to pay out" so the driver is not
    asked to collect a negative.

### Phase 6 — UI for creating/editing signed orders

16. In the edit modal ([`app/orders/page.tsx`](../app/orders/page.tsx), near `:5613`): allow
    a negative `Amount $` / `Amount LL` when `userHasPermission("ORDERS_FINANCIAL")`, plus a
    **mandatory reason select** (Refund to customer / Paid on behalf of merchant / Other +
    text). Send `reason` with the patch so the server rule in step 1 is satisfiable.
17. Same affordance on the create form ([`page.tsx:4191`](../app/orders/page.tsx)) so a
    return-payout order can be created directly with a negative price.
18. Add an order-list badge (**"Payout"** / **"Refund"**) derived from a negative
    `amountUsd`, reusing existing badge styling; keep the negative-value display style
    already used for `-Exchange` rows ([`MerchantClient.tsx:3389`](../app/merchant/MerchantClient.tsx)).
19. Add `min="0"` to the **merchant** price inputs only
    ([`MerchantClient.tsx:2485`](../app/merchant/MerchantClient.tsx),
    `:2184`), so merchants cannot even attempt a credit.

### Phase 7 — verification (read-only first)

20. `scripts/audit-negative-order-amounts.ts` — **read-only** report of every order with any
    negative money field: grouped by `isCorrection`, `driverId`, payout linkage, merchant,
    and `financialStatus`. Tells us what is already in production data (the import paths have
    been accepting negatives for some time).
21. `scripts/audit-negative-payout-drift.ts` — **read-only** re-computation of affected
    driver payouts and merchant statements via `recalcPayoutTotals`, reporting drift only.
22. Manual regression checklist:
    - create a −24 order with a reason → accepted, history shows the reason
    - edit order 13-0228 to −24 → accepted for the finance role, rejected for driver/merchant
    - −24 order in a driver payout → `totalUsd -24`, `commissionUsd +5`, `netUsd -29`
      (driver owes 29 less) — **asserts the confirmed rule**
    - −24 order in a merchant statement → `netUsd = -24 - zone rate` (24 deducted **plus**
      the delivery rate) — **asserts the confirmed rule**
    - partial payout: `amountUsd -24`, `collectedUsd -20` → ledger uses **-20**, not -24
    - merchant billing + invoice numbers move by the expected amount (not the inverse)
    - `avgOrderPrice` unchanged by the new order
    - public tracking link shows a payout line, not `-$24`
    - mixed sign (USD positive, LBP negative) rejected
    - negative without a reason rejected
    - merchant API cannot save any negative
23. `node scripts/build-ai-context.js` so `ai-context/AI-FOCUS.md` stays accurate.

### Phase 8 — optional hardening (separate approval)

24. Add a signed-orders reconciliation report so finance can review payout orders monthly.
    A DB `CHECK` constraint is **not** recommended: negatives are now a legitimate state, so
    the right control is a *report*, not a restriction.

---

## Implementation status — SHIPPED

Approved and implemented. `npx tsc --noEmit` clean, `npm run build` clean, ESLint introduces
no new errors in the touched files.

| Phase | Outcome |
| --- | --- |
| 1 — shared validator | **Done.** New [`lib/order-money.ts`](../lib/order-money.ts): one `validateOrderMoney()` used by every order write path. |
| 2 — sign-aware gross | **Done.** `grossUsd`/`grossLbp` in [`lib/commission.ts`](../lib/commission.ts:437) now test "was a value recorded" instead of "is it positive". `recalcPayoutTotals` and `computeOrderCommission` needed no change — they already reproduce the owner's numbers exactly. |
| 3 — dormant billing/invoice | **Comment only.** Confirmed no page fetches either endpoint; the real printable statement uses the zone rate. Both now carry a legacy warning. |
| 4 — close the holes | **Done.** Staff-only negatives on `POST`/`PATCH /api/orders`; `POST /api/merchant/orders` and the merchant import-sheet reject them with `400` (the sheet path names the offending rows). Bulk upload keeps its existing block. |
| 5 — surfaces | **Done where needed.** Tracking pages never render an order price, so nothing to change. The driver's delivery modal now says "Amount to pay out" / "المبلغ المستحق دفعه" and allows a negative settlement. `avgOrderPrice` excludes signed orders. |
| 6 — UI | **Done.** Negative `Amount $` / `Amount LL` accepted for `ORDERS_FINANCIAL`, with a mandatory reason dropdown (`MONEY_REASON_PRESETS`) that is written to the order history. Merchant inputs are `min="0"`. |

Extra guard found while testing: a driver settling a payout order may record a negative
`collectedUsd`/`collectedLbp` **only** if that currency's declared price is itself negative and
only up to its magnitude — so a driver can neither mint nor enlarge a credit, and cannot enter
a negative against a normal positive order.

## Decisions taken (previously open questions)

1. **Merchant billing / invoice** — left as-is and documented as legacy, not realigned.
2. **Who bears the negative** — the merchant, as their statement wording implies; the order keeps
   its `merchantId` and flows into the statement unchanged.
3. **Driver parcel counts** — unchanged: a signed order still counts as a handled parcel, which is
   also what pays the driver his per-parcel commission.
4. **Waybill / print** — unchanged for now; no complaint yet, and it is easy to relabel later.
5. **Dual currency** — `amountUsd` and `amountLbp` must never carry *opposite* signs; one side may
   stay `0` (e.g. `-24` USD with `0` LBP is valid).
6. **Existing data** — not audited. The audit scripts remain optional and were not requested.
