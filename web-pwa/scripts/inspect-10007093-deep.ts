import { PrismaClient } from "@prisma/client";
const prisma = new PrismaClient();

function safeJson(obj: unknown): string {
  return JSON.stringify(obj, (_key, val) => typeof val === "bigint" ? val.toString() : val, 2);
}

async function main() {
  const orderId = "cmuoebgvl00sggw8qnkvhwisc"; // order 10007093
  const driverProfileId = "cmqoa8d7u000d13ihfqb8z43n"; // Ahmad Malla

  // 2. Check ALL driver payouts for this driver
  console.log("=== ALL DRIVER PAYOUTS FOR DRIVER ===");
  const allDp = await prisma.$queryRaw<Array<Record<string, unknown>>>`
    SELECT dp.id as payout_id, dp."payoutReference" as payout_ref, dp.status,
           dp."totalUsd" as total_usd, dp."netUsd" as net_usd,
           dp."createdAt" as created_at, dp."clearedAt" as cleared_at,
           COUNT(o.id) as order_count
    FROM "DriverPayout" dp
    LEFT JOIN "Order" o ON o."driverPayoutId" = dp.id
    WHERE dp."driverId" = ${driverProfileId}
    GROUP BY dp.id
    ORDER BY dp."createdAt"
  `;
  allDp.forEach((r) => console.log(safeJson(r)));

  // 3. Check the cash payout batch 109 in detail
  console.log("\n=== CASH PAYOUT BATCH 109 - ORDER DETAIL ===");
  const cpo = await prisma.$queryRaw<Array<Record<string, unknown>>>`
    SELECT o.id as order_id, o."orderId" as order_orderId, o.location,
           o."financialStatus" as financial_status, o."amountUsd" as amount_usd,
           o."collectedUsd" as collected_usd
    FROM "Order" o
    WHERE o."cashPayoutBatchId" = 109
    ORDER BY o."orderId"
  `;
  console.log("Total orders in batch 109:", cpo.length);
  const target = cpo.find((r) => r.order_id === orderId);
  console.log("Order 10007093 in batch:", safeJson(target));

  // 4. Check if the order was in any merchant payout
  console.log("\n=== MERCHANT PAYOUTS INCLUDING ORDER 10007093 ===");
  const mpOrders = await prisma.$queryRaw<Array<Record<string, unknown>>>`
    SELECT mp.id as payout_id, mp."totalUsd" as total_usd, mp.status, mp."createdAt" as created_at
    FROM "MerchantPayout" mp
    JOIN "Order" o ON o."merchantPayoutId" = mp.id
    WHERE o.id = ${orderId}
  `;
  console.log("Count:", mpOrders.length);
  mpOrders.forEach((r) => console.log(safeJson(r)));

  // 5. Check for any adjustments in cash payout batch 109
  console.log("\n=== ADJUSTMENTS IN CASH PAYOUT BATCH 109 ===");
  const adjustments = await prisma.$queryRaw<Array<Record<string, unknown>>>`
    SELECT id, description, "amountUsd" as amount_usd, "createdAt" as created_at
    FROM "PayoutAdjustment"
    WHERE "batchId" = 109
  `;
  console.log("Count:", adjustments.length);
  adjustments.forEach((r) => console.log(safeJson(r)));

  // 6. Check the exact timeline
  console.log("\n=== TIMELINE CHECK ===");
  const batch = await prisma.$queryRaw<Array<Record<string, unknown>>>`
    SELECT "batchReference" as batch_ref, "grossAdvance" as gross_advance,
           "deductedReturns" as deducted_returns, "netPaid" as net_paid,
           "createdAt" as created_at, "updatedAt" as updated_at
    FROM "CashPayoutBatch" WHERE id = 109
  `;
  console.log(safeJson(batch[0]));

  console.log("\nOrder was DELIVERED at: 2026-10-02T09:32:33");
  console.log("Order was RETURNED to ASSIGNED/UD at: 2026-10-26T09:59:01");
  console.log("Cash batch 109 created at:", batch[0]?.created_at);
  console.log("Cash batch 109 updated at:", batch[0]?.updated_at);

  // 7. Check the driver payout that was supposed to cover the DELIVERED period
  // The order was delivered on Oct 2, so check if there was a driver payout created around that time
  console.log("\n=== DRIVER PAYOUTS CREATED AROUND DELIVERY DATE (Oct 1-10, 2026) ===");
  const aroundDelivery = await prisma.$queryRaw<Array<Record<string, unknown>>>`
    SELECT dp.id as payout_id, dp."payoutReference" as payout_ref, dp."driverId" as driver_id,
           dp.status, dp."totalUsd" as total_usd, dp."createdAt" as created_at,
           COUNT(o.id) as order_count
    FROM "DriverPayout" dp
    LEFT JOIN "Order" o ON o."driverPayoutId" = dp.id
    WHERE dp."createdAt" >= '2026-10-01' AND dp."createdAt" <= '2026-10-15'
    GROUP BY dp.id
    ORDER BY dp."createdAt"
  `;
  console.log("Count:", aroundDelivery.length);
  aroundDelivery.forEach((r) => console.log(safeJson(r)));
}

main().then(() => prisma.$disconnect()).catch((e) => { console.error(e); prisma.$disconnect(); });
