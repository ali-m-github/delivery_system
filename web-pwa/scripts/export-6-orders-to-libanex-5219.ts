/**
 * export-6-orders-to-libanex-5219.ts
 *
 * One-off: export the 6 orders whose orderId/customerPhone were just un-swapped
 * (2026-12-04 import incident) into Libanex under seller 5219.
 *
 * These orders are currently WAREHOUSE / UD, so we export with the matching
 * Libanex initial status: location "W" (warehouse), fin "UD". After export,
 * Libanex becomes the source of truth (a LibanexLink is created and the order
 * is assigned driver D999), exactly like the /admin/libanex export does.
 *
 *   DRY RUN : npx tsx scripts/export-6-orders-to-libanex-5219.ts
 *   APPLY   : APPLY=1 npx tsx scripts/export-6-orders-to-libanex-5219.ts
 */
import { PrismaClient } from "@prisma/client";
import { exportOrdersToLibanex } from "../lib/libanexSync";

const prisma = new PrismaClient();

const APPLY = process.env.APPLY === "1";
const SELLER_ID = "5219";
const LOCATION = "W"; // WAREHOUSE
const FIN_STATUS = "UD";

const ORDER_IDS = [
  "10007894",
  "10007262",
  "10007263",
  "10007264",
  "10007266",
  "10007267",
];

async function main() {
  // Resolve internal ids by (human-readable) orderId.
  const orders = await prisma.order.findMany({
    where: { orderId: { in: ORDER_IDS } },
    select: { id: true, orderId: true, location: true, financialStatus: true, libanexLink: true },
    orderBy: { orderId: "asc" },
  });

  const found = new Set(orders.map((o) => o.orderId));
  const missing = ORDER_IDS.filter((id) => !found.has(id));

  console.log(`${APPLY ? "APPLY" : "DRY RUN"} — found ${orders.length}/${ORDER_IDS.length}`);
  if (missing.length > 0) console.log(`  MISSING: ${missing.join(", ")}`);
  for (const o of orders) {
    console.log(
      `  ${o.orderId}  loc=${o.location} fin=${o.financialStatus} libanexLink=${o.libanexLink ? "YES" : "no"}`,
    );
  }

  // Refuse to export any order that is already linked (would be a duplicate).
  const alreadyLinked = orders.filter((o) => o.libanexLink);
  if (alreadyLinked.length > 0) {
    console.log(`  ! Already linked to Libanex (will be skipped): ${alreadyLinked.map((o) => o.orderId).join(", ")}`);
  }

  if (orders.length === 0) {
    console.log("\nNothing to export.");
    return;
  }

  if (!APPLY) {
    console.log(`\nDRY RUN — would export ${orders.length} order(s) to Libanex seller ${SELLER_ID} as ${LOCATION}/${FIN_STATUS}.`);
    console.log("Re-run with APPLY=1 to export.");
    return;
  }

  const internalIds = orders.map((o) => o.id);
  const summary = await exportOrdersToLibanex(internalIds, SELLER_ID, LOCATION, FIN_STATUS);

  console.log(`\n✓ Exported ${summary.exported}/${summary.requested}, skipped ${summary.skipped}.`);
  if (summary.warnings.length > 0) {
    console.log("Warnings:");
    for (const w of summary.warnings) console.log(`  - ${w}`);
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
