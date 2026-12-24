/**
 * One-off repair: add two already-delivered orders to an EXISTING cash payout
 * batch instead of creating a new one.
 *
 *   Batch    : CashPayoutBatch id=217, batchReference "21-23122026"
 *              (Mariam Lingerie, seller #21)
 *   Orders   : "2823-263" ($30) and "2823-262" ($25)
 *
 * Both orders currently sit in "Eligible Orders for Advance" because they have
 * cashPayoutBatchId = null. Linking them to batch 217 (setting
 * cashPayoutBatchId) is exactly what step 9 of
 *   POST /api/admin/merchants/[id]/cash-payouts
 * does when the payout is first created — and it is what removes them from the
 * eligible list, because the GET of that same route filters on
 * `cashPayoutBatchId: null`. The cashPayoutExcluded flag is deliberately NOT
 * touched (that is the manual "Remove" exclusion, a different concept).
 *
 * The batch totals are then recomputed from scratch (never just added to),
 * mirroring the canonical formula of that route:
 *
 *   fee          = zone rate rule total, else defaultSellerRate + defaultProfitRate
 *   grossAdvance = SUM( amountUsd - fee )  for each advance order (skip -Exchange)
 *   deductedReturns = SUM( amountUsd - fee ) for each settled return (skip -Exchange)
 *   netPaid      = grossAdvance - deductedReturns + SUM(adjustments)
 *   profit       = SUM( computeOrderProfit(merchant, driverException) ) for advance orders
 *
 * Usage:
 *   npx tsx scripts/include-orders-2823-262-263-in-payout-21-23122026.ts --dry-run
 *   npx tsx scripts/include-orders-2823-262-263-in-payout-21-23122026.ts
 */

import { PrismaClient } from "@prisma/client";
import { computeOrderProfit, resolveDriverSellerException } from "@/lib/profit";
import { resolveCashSellerOrderRate } from "@/lib/merchantRates";

const prisma = new PrismaClient();

const BATCH_REFERENCE = "21-23122026";
const ORDER_IDS = ["2823-263", "2823-262"];

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) {
    console.error(`ERROR: ${msg}. Aborting — no writes performed.`);
    process.exit(1);
  }
}

const round2 = (n: number) => Math.round(n * 100) / 100;

async function main() {
  const dryRun = process.argv.includes("--dry-run");

  // 1. Load the batch (with everything that feeds its totals).
  const batch = await prisma.cashPayoutBatch.findUnique({
    where: { batchReference: BATCH_REFERENCE },
    include: {
      merchant: {
        select: {
          id: true,
          merchantId: true,
          sellerNumber: true,
          merchantName: true,
          defaultSellerRate: true,
          defaultProfitRate: true,
          rateRules: true,
        },
      },
      orders: {
        select: {
          id: true,
          orderId: true,
          amountUsd: true,
          zone: { select: { name: true } },
          driverId: true,
          createdAt: true,
        },
      },
      resolvedReturns: {
        select: {
          id: true,
          orderId: true,
          amountUsd: true,
          zone: { select: { name: true } },
          createdAt: true,
        },
      },
      adjustments: { select: { id: true, description: true, amountUsd: true } },
    },
  });
  assert(batch, `CashPayoutBatch "${BATCH_REFERENCE}" not found`);

  const merchant = batch.merchant;
  const defaultFee =
    (merchant.defaultSellerRate ?? 4.0) + (merchant.defaultProfitRate ?? 0);
  const resolveFee = (o: {
    zone?: { name?: string | null } | null;
    createdAt: Date;
  }) =>
    resolveCashSellerOrderRate(
      merchant,
      merchant.rateRules,
      o.zone?.name,
      o.createdAt,
    ).totalFeeUsd;

  // 2. Load the orders to add and validate them the way the API would.
  const toAdd = await prisma.order.findMany({
    where: { orderId: { in: ORDER_IDS } },
    select: {
      id: true,
      orderId: true,
      amountUsd: true,
      zone: { select: { name: true } },
      driverId: true,
      createdAt: true,
      merchantId: true,
      isArchived: true,
      location: true,
      financialStatus: true,
      cashPayoutBatchId: true,
      returnDeductionBatchId: true,
      cashPayoutExcluded: true,
    },
  });
  assert(
    toAdd.length === ORDER_IDS.length,
    `expected ${ORDER_IDS.length} orders (${ORDER_IDS.join(", ")}), found ${toAdd.length}`,
  );

  for (const o of toAdd) {
    assert(
      o.merchantId === merchant.id,
      `order "${o.orderId}" belongs to a different merchant than batch ${BATCH_REFERENCE}`,
    );
    assert(!o.isArchived, `order "${o.orderId}" is archived`);
    assert(
      !o.orderId.endsWith("-Exchange"),
      `order "${o.orderId}" is an exchange proof order and must never be advanced`,
    );
    assert(
      o.returnDeductionBatchId === null,
      `order "${o.orderId}" is already a return deduction in batch #${o.returnDeductionBatchId}`,
    );
    if (o.cashPayoutBatchId !== null) {
      assert(
        o.cashPayoutBatchId === batch.id,
        `order "${o.orderId}" already belongs to a DIFFERENT payout batch (#${o.cashPayoutBatchId}) — refusing to move it`,
      );
      console.log(
        `  note: "${o.orderId}" is already linked to this batch — link step is a no-op for it.`,
      );
    }
  }

  // 3. Recompute totals over (existing orders + newly added orders).
  const allAdvanceOrders = [
    ...batch.orders.filter((o) => !toAdd.some((n) => n.id === o.id)),
    ...toAdd,
  ];

  let grossAdvance = 0;
  let profit = 0;

  console.log("=".repeat(70));
  console.log(
    `Batch id=${batch.id} (${batch.batchReference}) — ${merchant.merchantName}`,
  );
  console.log(
    `Rates: seller=${merchant.defaultSellerRate}, profit=${merchant.defaultProfitRate}, default fee=${defaultFee}, zone rate rules=${merchant.rateRules.length}`,
  );
  console.log("=".repeat(70));

  console.log(`\n--- Advance Orders (${allAdvanceOrders.length}) ---`);
  for (const o of allAdvanceOrders) {
    if (o.orderId.endsWith("-Exchange")) {
      console.log(`  ${o.orderId}: SKIPPED (-Exchange)`);
      continue;
    }
    const added = toAdd.some((n) => n.id === o.id);
    const fee = resolveFee(o);
    const contribution = (o.amountUsd ?? 0) - fee;
    grossAdvance += contribution;

    const driverException = await resolveDriverSellerException(
      o.driverId,
      merchant.id,
    );
    const orderProfit = computeOrderProfit(
      {
        defaultSellerRate: merchant.defaultSellerRate,
        defaultProfitRate: merchant.defaultProfitRate,
        rateRules: merchant.rateRules,
      },
      driverException,
      { zoneName: o.zone?.name, orderCreatedAt: o.createdAt },
    );
    profit += orderProfit;

    console.log(
      `  ${o.orderId}${added ? " [ADDING]" : ""}: amountUsd=${o.amountUsd} zone=${o.zone?.name ?? "-"} fee=${fee} -> contribution=${contribution.toFixed(2)}, profit=${orderProfit.toFixed(2)}`,
    );
  }

  let deductedReturns = 0;
  console.log(`\n--- Return Orders (${batch.resolvedReturns.length}) ---`);
  for (const o of batch.resolvedReturns) {
    if (o.orderId.endsWith("-Exchange")) {
      console.log(`  ${o.orderId}: SKIPPED (-Exchange, $0)`);
      continue;
    }
    const fee = resolveFee(o);
    const deduction = (o.amountUsd ?? 0) - fee;
    deductedReturns += deduction;
    console.log(
      `  ${o.orderId}: amountUsd=${o.amountUsd} fee=${fee} -> deduction=${deduction.toFixed(2)}`,
    );
  }

  const totalAdjustments = round2(
    batch.adjustments.reduce((sum, a) => sum + (a.amountUsd ?? 0), 0),
  );
  console.log(`\n--- Adjustments (${batch.adjustments.length}) ---`);
  for (const adj of batch.adjustments) {
    console.log(`  ${adj.description}: ${adj.amountUsd.toFixed(2)}`);
  }
  console.log(`  => totalAdjustments = ${totalAdjustments.toFixed(2)}`);

  const newGrossAdvance = round2(grossAdvance);
  const newDeductedReturns = round2(deductedReturns);
  const newProfit = round2(profit);
  const newNetPaid = round2(
    newGrossAdvance - newDeductedReturns + totalAdjustments,
  );

  console.log("\n" + "=".repeat(70));
  console.log("OLD:");
  console.log(`  grossAdvance:    ${batch.grossAdvance.toFixed(2)}`);
  console.log(`  deductedReturns: ${batch.deductedReturns.toFixed(2)}`);
  console.log(`  netPaid:         ${batch.netPaid.toFixed(2)}`);
  console.log(`  profit:          ${batch.profit.toFixed(2)}`);
  console.log("NEW:");
  console.log(`  grossAdvance:    ${newGrossAdvance.toFixed(2)}`);
  console.log(`  deductedReturns: ${newDeductedReturns.toFixed(2)}`);
  console.log(`  netPaid:         ${newNetPaid.toFixed(2)}`);
  console.log(`  profit:          ${newProfit.toFixed(2)}`);
  console.log("=".repeat(70));

  if (dryRun) {
    console.log("\n[dry-run] No changes written.");
    await prisma.$disconnect();
    return;
  }

  // 4. Atomically link the orders and store the recalculated totals.
  await prisma.$transaction(async (tx) => {
    for (const o of toAdd) {
      // CAS: only link rows that are still unclaimed (same guard the API uses).
      const res = await tx.order.updateMany({
        where: { id: o.id, cashPayoutBatchId: null },
        data: { cashPayoutBatchId: batch.id },
      });
      if (res.count > 1) {
        throw new Error(
          `order "${o.orderId}" matched more than one row while linking`,
        );
      }
    }
    await tx.cashPayoutBatch.update({
      where: { id: batch.id },
      data: {
        grossAdvance: newGrossAdvance,
        deductedReturns: newDeductedReturns,
        netPaid: newNetPaid,
        profit: newProfit,
      },
    });
  });

  console.log(
    `\nDone. ${ORDER_IDS.join(" + ")} added to batch ${BATCH_REFERENCE} (id=${batch.id}) and removed from "Eligible Orders for Advance".`,
  );
  console.log(
    `  grossAdvance: ${batch.grossAdvance} -> ${newGrossAdvance.toFixed(2)}`,
  );
  console.log(
    `  netPaid:      ${batch.netPaid} -> ${newNetPaid.toFixed(2)}`,
  );
  console.log(
    `  profit:       ${batch.profit} -> ${newProfit.toFixed(2)}`,
  );

  await prisma.$disconnect();
}

main().catch((e) => {
  console.error("Fatal error:", e);
  prisma.$disconnect();
  process.exit(1);
});
