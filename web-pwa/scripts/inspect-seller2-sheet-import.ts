/**
 * inspect-seller2-sheet-import.ts
 *
 * READ-ONLY inspection: find the 116 orders imported via Google Sheets for
 * seller "2" (Electroni) and summarize them.
 *
 * Identification:
 *   - Merchant: sellerNumber = 2 (confirmed by name; falls back to merchantId = 2)
 *   - Import signature: OrderHistory action containing "Imported via Google Sheets"
 *     (written by app/api/admin/orders/import-sheet/route.ts Step 6)
 *
 * Usage:
 *   npx tsx scripts/inspect-seller2-sheet-import.ts
 */
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function main() {
  // ── 1. Resolve the seller ────────────────────────────────────────────────
  const bySellerNumber = await prisma.merchant.findUnique({
    where: { sellerNumber: 2 },
    select: {
      id: true,
      merchantId: true,
      sellerNumber: true,
      merchantName: true,
      isCashSeller: true,
    },
  });
  const byMerchantId = await prisma.merchant.findUnique({
    where: { merchantId: 2 },
    select: {
      id: true,
      merchantId: true,
      sellerNumber: true,
      merchantName: true,
      isCashSeller: true,
    },
  });

  console.log("── Seller candidates ──");
  console.log(
    "sellerNumber=2 →",
    bySellerNumber
      ? `#${bySellerNumber.merchantId} "${bySellerNumber.merchantName}" (cuid=${bySellerNumber.id}, cashSeller=${bySellerNumber.isCashSeller})`
      : "not found",
  );
  console.log(
    "merchantId=2 →",
    byMerchantId
      ? `#${byMerchantId.merchantId} "${byMerchantId.merchantName}" (cuid=${byMerchantId.id}, sellerNumber=${byMerchantId.sellerNumber}, cashSeller=${byMerchantId.isCashSeller})`
      : "not found",
  );

  const merchant =
    bySellerNumber ?? byMerchantId; // prefer sellerNumber=2 if it exists
  if (!merchant) {
    console.error("No merchant found for seller 2. Aborting.");
    process.exit(1);
  }
  console.log(`\nUsing merchant: #${merchant.merchantId} "${merchant.merchantName}"`);

  // ── 2. Find the imported orders via history stamp ────────────────────────
  const importHistory = await prisma.orderHistory.findMany({
    where: {
      action: { contains: "Imported via Google Sheets" },
      order: { merchantId: merchant.id },
    },
    select: {
      orderId: true,
      createdAt: true,
      user: { select: { username: true } },
      order: {
        select: {
          id: true,
          orderId: true,
          location: true,
          financialStatus: true,
          amountUsd: true,
          amountLbp: true,
          collectedUsd: true,
          collectedLbp: true,
          packages: true,
          isArchived: true,
          createdAt: true,
          customerName: true,
          customerPhone: true,
          customerAddress: true,
        },
      },
    },
    orderBy: { createdAt: "asc" },
  });

  console.log(`\n── Orders stamped "Imported via Google Sheets" for this seller ──`);
  console.log(`Count: ${importHistory.length}`);

  // ── 3. Also count ALL orders for the seller, grouped by import stamp ────
  const totalOrders = await prisma.order.count({
    where: { merchantId: merchant.id },
  });
  console.log(`Total orders for this seller (any source): ${totalOrders}`);

  // Orders for this seller whose ONLY creation history mentions import
  const ordersWithoutImportStamp = await prisma.order.count({
    where: {
      merchantId: merchant.id,
      history: { none: { action: { contains: "Imported via Google Sheets" } } },
    },
  });
  console.log(`Seller orders WITHOUT the import stamp: ${ordersWithoutImportStamp}`);

  if (importHistory.length === 0) {
    console.log("\nNo stamped imports found — nothing more to summarize.");
    return;
  }

  // ── 4. Summary ───────────────────────────────────────────────────────────
  const orders = importHistory.map((h) => h.order);
  const distinct = new Set(orders.map((o) => o.orderId));
  console.log(`Distinct orderIds imported: ${distinct.size}`);

  const byLocation = new Map<string, number>();
  const byFinStatus = new Map<string, number>();
  let totalUsd = 0;
  let totalLbp = 0;
  let totalCollectedUsd = 0;
  let totalCollectedLbp = 0;
  let totalPackages = 0;
  const createdDates = new Set<string>();
  const importRunDates = new Map<string, number>();
  const importers = new Map<string, number>();

  for (const h of importHistory) {
    const o = h.order;
    byLocation.set(o.location, (byLocation.get(o.location) ?? 0) + 1);
    byFinStatus.set(o.financialStatus, (byFinStatus.get(o.financialStatus) ?? 0) + 1);
    totalUsd += o.amountUsd ?? 0;
    totalLbp += o.amountLbp ?? 0;
    totalCollectedUsd += o.collectedUsd ?? 0;
    totalCollectedLbp += o.collectedLbp ?? 0;
    totalPackages += o.packages ?? 0;
    createdDates.add(o.createdAt.toISOString().split("T")[0]);
    const runDay = h.createdAt.toISOString().split("T")[0];
    importRunDates.set(runDay, (importRunDates.get(runDay) ?? 0) + 1);
    const who = h.user?.username ?? "unknown";
    importers.set(who, (importers.get(who) ?? 0) + 1);
  }

  console.log("\n── Breakdown ──");
  console.log("By location:", JSON.stringify(Object.fromEntries(byLocation)));
  console.log("By financialStatus:", JSON.stringify(Object.fromEntries(byFinStatus)));
  console.log(
    `Amount totals: USD ${totalUsd.toFixed(2)} | LBP ${totalLbp.toLocaleString()}`,
  );
  console.log(
    `Collected totals: USD ${totalCollectedUsd.toFixed(2)} | LBP ${totalCollectedLbp.toLocaleString()}`,
  );
  console.log(`Total packages: ${totalPackages}`);
  console.log(
    "createdAt dates (backdated received dates):",
    JSON.stringify([...createdDates].sort()),
  );
  console.log(
    "Import run dates (when history was written):",
    JSON.stringify(Object.fromEntries([...importRunDates.entries()].sort())),
  );
  console.log("Imported by:", JSON.stringify(Object.fromEntries(importers)));

  // ── 5. Sample rows (first 10 + last 5) ──────────────────────────────────
  const sample = (arr: typeof importHistory, label: string) => {
    console.log(`\n── ${label} ──`);
    for (const h of arr) {
      const o = h.order;
      console.log(
        `${o.orderId} | ${o.customerName} | ${o.location}/${o.financialStatus} | ` +
          `USD ${o.amountUsd} / LBP ${o.amountLbp} | created ${o.createdAt.toISOString().split("T")[0]}`,
      );
    }
  };
  sample(importHistory.slice(0, 10), "First 10 imported orders");
  if (importHistory.length > 15) {
    sample(importHistory.slice(-5), "Last 5 imported orders");
  }

  // Archived / anomaly flags
  const archived = orders.filter((o) => o.isArchived);
  const zeroAmount = orders.filter((o) => (o.amountUsd ?? 0) <= 0);
  const noLbp = orders.filter((o) => (o.amountLbp ?? 0) === 0);
  console.log(`\nArchived: ${archived.length} | amountUsd <= 0: ${zeroAmount.length} | amountLbp == 0: ${noLbp.length}`);

  // ── 6. TODAY's import run (2026-12-07) — the fresh batch ─────────────────
  const todayStart = new Date("2026-12-07T00:00:00Z");
  const todayEnd = new Date("2026-12-08T00:00:00Z");
  const todayRun = importHistory.filter(
    (h) => h.createdAt >= todayStart && h.createdAt < todayEnd,
  );
  console.log(`\n── Import run on 2026-12-07 (today) ──`);
  console.log(`Orders in this run: ${todayRun.length}`);
  const todayOrders = todayRun.map((h) => h.order);
  const todayByLoc = new Map<string, number>();
  for (const o of todayOrders) {
    const k = `${o.location}/${o.financialStatus}`;
    todayByLoc.set(k, (todayByLoc.get(k) ?? 0) + 1);
  }
  console.log("By location/finStatus:", JSON.stringify(Object.fromEntries(todayByLoc)));
  console.log(
    `Amounts: USD ${todayOrders.reduce((s, o) => s + (o.amountUsd ?? 0), 0).toFixed(2)} | packages ${todayOrders.reduce((s, o) => s + (o.packages ?? 0), 0)}`,
  );
  const todayImporters = new Map<string, number>();
  for (const h of todayRun) {
    const who = h.user?.username ?? "unknown";
    todayImporters.set(who, (todayImporters.get(who) ?? 0) + 1);
  }
  console.log("Imported by:", JSON.stringify(Object.fromEntries(todayImporters)));
  const todayIdPrefixes = new Map<string, number>();
  for (const o of todayOrders) {
    const prefix = o.orderId.split("-")[0];
    todayIdPrefixes.set(prefix, (todayIdPrefixes.get(prefix) ?? 0) + 1);
  }
  console.log("orderId prefixes:", JSON.stringify(Object.fromEntries(todayIdPrefixes)));
  console.log("\nFull list of today's imported orderIds:");
  console.log(todayOrders.map((o) => o.orderId).join(", "));

  // ── 7. Detail of the oddities in today's run ─────────────────────────────
  const oddities = todayOrders.filter(
    (o) => !/^2-\d+$/.test(o.orderId),
  );
  console.log(`\n── Odd rows in today's run (not "2-NNNN") ──`);
  for (const o of oddities) {
    console.log(
      `orderId="${o.orderId}" | customer="${o.customerName}" | phone=${o.customerPhone} | ` +
        `address="${o.customerAddress}" | USD ${o.amountUsd} | pkgs ${o.packages} | ` +
        `${o.location}/${o.financialStatus} | archived=${o.isArchived}`,
    );
  }
  const subTotal = todayOrders.find((o) => o.orderId === "Sub Total 1");
  if (subTotal) {
    console.log(`\n"Sub Total 1" row details:`);
    console.log(`  amountUsd=${subTotal.amountUsd}, packages=${subTotal.packages}, location=${subTotal.location}/${subTotal.financialStatus}`);
  }
  const arc = todayOrders.find((o) => o.location === "Archive");
  if (arc) {
    console.log(`\nArchived row in today's run: ${arc.orderId} | USD ${arc.amountUsd}`);
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());