/**
 * export-116-electroni-orders-to-libanex-5219.ts
 *
 * One-off: export the 116 REAL orders from today's (2026-12-07) Electroni
 * Google Sheets import into Libanex under seller 5219.
 *
 * Scope (exactly 116 rows):
 *   - merchant "Electroni" (sellerNumber=2)
 *   - imported via Google Sheets on 2026-12-07 (history stamp)
 *   - location WAREHOUSE / financialStatus UD
 *   → excludes the junk "Sub Total 1" row (Archive/Arc) that also came in
 *     with the same import run.
 *
 * Initial Libanex status: location "CP", fin "UD".
 * After export, exportOrdersToLibanex (lib/libanexSync.ts):
 *   - creates each order in Libanex as 5219-<tail>,
 *   - assigns driver D999 ("Libanex") on the PWA side,
 *   - maps CP → PWA location "CP" (LOCATION_MAP) and keeps fin "UD"
 *     (LOCATION_FIN has no CP entry, so UD is preserved),
 *   - writes a LibanexLink + "Exported to Libanex" history row.
 *
 * Safety:
 *   - DRY RUN by default; pass APPLY=1 to write.
 *   - Orders already linked to Libanex are never re-exported.
 *   - Uses the same exportOrdersToLibanex() as the /admin/libanex UI.
 *
 * Usage (LIBANEX_API_KEY is read from .env):
 *   DRY RUN : npx tsx --env-file=.env scripts/export-116-electroni-orders-to-libanex-5219.ts
 *   APPLY   : APPLY=1 npx tsx --env-file=.env scripts/export-116-electroni-orders-to-libanex-5219.ts
 */
import { PrismaClient } from "@prisma/client";
import { exportOrdersToLibanex } from "../lib/libanexSync";

const prisma = new PrismaClient();

const APPLY = process.env.APPLY === "1";
const SELLER_ID = "5219";
const LOCATION = "CP"; // → PWA location "CP"
const FIN_STATUS = "UD"; // preserved (CP carries no money meaning)

async function main() {
  // ── 1. Resolve seller Electroni ───────────────────────────────────────────
  const merchant = await prisma.merchant.findUnique({
    where: { sellerNumber: 2 },
    select: { id: true, merchantId: true, merchantName: true },
  });
  if (!merchant) {
    console.error("Merchant with sellerNumber=2 not found. Aborting.");
    process.exit(1);
  }
  console.log(
    `Seller: #${merchant.merchantId} "${merchant.merchantName}" (cuid=${merchant.id})`,
  );

  // ── 2. Today's import run, WAREHOUSE/UD only (the 116 real orders) ───────
  const dayStart = new Date("2026-12-07T00:00:00Z");
  const dayEnd = new Date("2026-12-08T00:00:00Z");

  const orders = await prisma.order.findMany({
    where: {
      merchantId: merchant.id,
      location: "WAREHOUSE",
      financialStatus: "UD",
      isArchived: false,
      libanexLink: null,
      history: {
        some: {
          action: { contains: "Imported via Google Sheets" },
          createdAt: { gte: dayStart, lt: dayEnd },
        },
      },
    },
    select: { id: true, orderId: true, amountUsd: true, packages: true },
    orderBy: { orderId: "asc" },
  });

  console.log(`\n${APPLY ? "APPLY" : "DRY RUN"} — matched ${orders.length} order(s) to export.`);
  if (orders.length !== 116) {
    console.warn(
      `  ! Expected 116 orders, matched ${orders.length}. Review before applying.`,
    );
    if (!APPLY) {
      console.log("Dry run only — nothing written.");
      return;
    }
  }
  const totalUsd = orders.reduce((s, o) => s + (o.amountUsd ?? 0), 0);
  console.log(`  Total USD: ${totalUsd.toFixed(2)} | packages: ${orders.reduce((s, o) => s + (o.packages ?? 0), 0)}`);
  console.log(`  First: ${orders[0]?.orderId}  Last: ${orders[orders.length - 1]?.orderId}`);

  if (orders.length === 0) {
    console.log("\nNothing to export.");
    return;
  }

  if (!APPLY) {
    console.log(
      `\nDRY RUN — would export ${orders.length} order(s) to Libanex seller ${SELLER_ID} as ${LOCATION}/${FIN_STATUS}.`,
    );
    console.log("Re-run with APPLY=1 to export.");
    return;
  }

  // ── 3. Export via the sanctioned flow ─────────────────────────────────────
  const summary = await exportOrdersToLibanex(
    orders.map((o) => o.id),
    SELLER_ID,
    LOCATION,
    FIN_STATUS,
  );

  console.log(
    `\n✓ Exported ${summary.exported}/${summary.requested}, skipped ${summary.skipped}.`,
  );
  if (summary.warnings.length > 0) {
    console.log("Warnings:");
    for (const w of summary.warnings) console.log(`  - ${w}`);
  }

  // ── 4. Verify resulting PWA status on a sample ────────────────────────────
  const sample = await prisma.order.findMany({
    where: { id: { in: orders.slice(0, 3).map((o) => o.id) } },
    select: {
      orderId: true,
      location: true,
      financialStatus: true,
      driver: { select: { driverId: true } },
      libanexLink: { select: { libanexOrderId: true } },
    },
  });
  console.log("\nSample after export:");
  for (const o of sample) {
    console.log(
      `  ${o.orderId} → ${o.location}/${o.financialStatus} | driver=${o.driver?.driverId} | libanexId=${o.libanexLink?.libanexOrderId}`,
    );
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());