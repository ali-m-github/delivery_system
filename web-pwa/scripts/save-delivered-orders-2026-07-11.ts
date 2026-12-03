/**
 * Count and save delivered orders (location=DELIVERED, fin status WD or WO)
 * created between 1 July 2026 and 30 Nov 2026.
 *
 * The saved file is used later to exclude already-counted orders from a profit
 * calculation (their profit has already been cut off the total balance).
 *
 * Run: npx tsx scripts/save-delivered-orders-2026-07-11.ts
 */

import { PrismaClient } from "@prisma/client";
import * as fs from "fs";
import * as path from "path";

const prisma = new PrismaClient();

const FROM = new Date("2026-07-01T00:00:00.000Z");
const TO = new Date("2026-11-30T23:59:59.999Z");

function fmtDate(d: Date | null | undefined): string {
  if (!d) return "—";
  return d.toISOString().slice(0, 10);
}

function fmtMoney(n: number | null | undefined): string {
  if (n == null) return "—";
  return `$${n.toFixed(2)}`;
}

async function main() {
  const orders = await prisma.order.findMany({
    where: {
      location: "DELIVERED",
      financialStatus: { in: ["WD", "WO"] },
      createdAt: { gte: FROM, lte: TO },
    },
    select: {
      id: true,
      orderId: true,
      customerName: true,
      amountUsd: true,
      amountLbp: true,
      collectedUsd: true,
      collectedLbp: true,
      location: true,
      financialStatus: true,
      createdAt: true,
      deliveredAt: true,
      merchantId: true,
      driverId: true,
      zoneId: true,
      merchant: { select: { merchantName: true, merchantId: true } },
      driver: { select: { driverId: true, firstName: true, lastName: true } },
      zone: { select: { name: true } },
    },
    orderBy: { createdAt: "asc" },
  });

  const wdCount = orders.filter((o) => o.financialStatus === "WD").length;
  const woCount = orders.filter((o) => o.financialStatus === "WO").length;
  const totalAmountUsd = orders.reduce((s, o) => s + (o.amountUsd ?? 0), 0);
  const totalCollectedUsd = orders.reduce((s, o) => s + (o.collectedUsd ?? 0), 0);

  const lines: string[] = [];
  lines.push("# Delivered Orders (WD / WO) — 1 Jul 2026 → 30 Nov 2026");
  lines.push("");
  lines.push(`**Generated:** ${new Date().toISOString()}`);
  lines.push(`**Filter:** location = DELIVERED AND financialStatus IN (WD, WO) AND createdAt between 2026-07-01 and 2026-11-30`);
  lines.push("");
  lines.push("## Summary");
  lines.push("");
  lines.push(`- **Total orders:** ${orders.length}`);
  lines.push(`- **WD (With Driver):** ${wdCount}`);
  lines.push(`- **WO (With Office):** ${woCount}`);
  lines.push(`- **Total amount USD:** ${fmtMoney(totalAmountUsd)}`);
  lines.push(`- **Total collected USD:** ${fmtMoney(totalCollectedUsd)}`);
  lines.push("");
  lines.push("## Orders");
  lines.push("");
  lines.push("| # | Order ID | Customer | Merchant | Driver | Zone | Status | Amount USD | Collected USD | Created | Delivered |");
  lines.push("|---|----------|----------|----------|--------|------|--------|------------|---------------|---------|----------|");

  orders.forEach((o, i) => {
    const driverName = o.driver
      ? `${o.driver.firstName} ${o.driver.lastName}`.trim()
      : "—";
    const driverCode = o.driver?.driverId ?? "—";
    const merchantName = o.merchant?.merchantName ?? "—";
    const zoneName = o.zone?.name ?? "—";
    lines.push(
      `| ${i + 1} | ${o.orderId} | ${o.customerName} | ${merchantName} | ${driverName} (${driverCode}) | ${zoneName} | ${o.financialStatus} | ${fmtMoney(o.amountUsd)} | ${fmtMoney(o.collectedUsd)} | ${fmtDate(o.createdAt)} | ${fmtDate(o.deliveredAt)} |`,
    );
  });

  lines.push("");
  lines.push("## Order IDs (for exclusion in profit calculations)");
  lines.push("");
  lines.push("```");
  lines.push(orders.map((o) => o.orderId).join("\n"));
  lines.push("```");
  lines.push("");
  lines.push("## Order IDs (comma-separated)");
  lines.push("");
  lines.push("```");
  lines.push(orders.map((o) => o.orderId).join(", "));
  lines.push("```");
  lines.push("");

  const outPath = path.join(
    __dirname,
    "..",
    "data",
    "delivered-orders-wd-wo-2026-07-01-to-2026-11-30.md",
  );
  fs.writeFileSync(outPath, lines.join("\n"), "utf8");

  console.log("Saved:", outPath);
  console.log("Total orders:", orders.length);
  console.log("  WD:", wdCount);
  console.log("  WO:", woCount);
  console.log("Total amount USD:", totalAmountUsd.toFixed(2));
  console.log("Total collected USD:", totalCollectedUsd.toFixed(2));
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());