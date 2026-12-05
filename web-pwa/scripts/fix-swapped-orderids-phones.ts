/**
 * fix-swapped-orderids-phones.ts
 *
 * One-off data fix for the 2026-12-04 import (merchant 61d8d846-d526-41bb-
 * b580-1431a72a1db0) where the import swapped the orderId and customerPhone
 * columns. The 6 order IDs below are currently stored in `customerPhone`,
 * and the 6 phone numbers are currently stored in `orderId`. This swaps them
 * back.
 *
 * The targets are the ORDER IDs (per the operator), currently sitting in the
 * customerPhone column — so we locate the rows by customerPhone.
 *
 *   DRY RUN : npx tsx scripts/fix-swapped-orderids-phones.ts
 *   APPLY   : APPLY=1 npx tsx scripts/fix-swapped-orderids-phones.ts
 */
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

const APPLY = process.env.APPLY === "1";

// The order IDs that are (wrongly) sitting in the customerPhone column.
const TARGET_ORDER_IDS_IN_PHONE = [
  "10007894",
  "10007262",
  "10007263",
  "10007264",
  "10007266",
  "10007267",
];

async function main() {
  // Locate rows by the values currently in customerPhone.
  const rows = await prisma.order.findMany({
    where: {
      customerPhone: { in: TARGET_ORDER_IDS_IN_PHONE },
    },
    select: {
      id: true,
      orderId: true,
      customerPhone: true,
    },
    orderBy: { customerPhone: "asc" },
  });

  const found = new Set(rows.map((r) => r.customerPhone));
  const missing = TARGET_ORDER_IDS_IN_PHONE.filter((t) => !found.has(t));

  console.log(
    `${APPLY ? "APPLY" : "DRY RUN"} — rows found: ${rows.length}/${TARGET_ORDER_IDS_IN_PHONE.length}`,
  );
  if (missing.length > 0) {
    console.log(`  NOT FOUND in customerPhone column: ${missing.join(", ")}`);
  }
  console.log("");

  for (const r of rows) {
    console.log(
      `  [${r.id}]`,
      `\n      orderId       ${JSON.stringify(r.orderId)} -> ${JSON.stringify(r.customerPhone)}`,
      `\n      customerPhone ${JSON.stringify(r.customerPhone)} -> ${JSON.stringify(r.orderId)}`,
    );
  }

  if (rows.length === 0) {
    console.log("\nNothing to do.");
    return;
  }

  if (!APPLY) {
    console.log("\nDRY RUN — no writes. Re-run with APPLY=1 to swap.");
    return;
  }

  // Swap in a single transaction. Each row's orderId becomes the current phone
  // and vice-versa. (Values were captured above, so the update data is stable.)
  await prisma.$transaction(
    rows.map((r) =>
      prisma.order.update({
        where: { id: r.id },
        data: {
          orderId: r.customerPhone,
          customerPhone: r.orderId,
        },
      }),
    ),
  );

  // Verify.
  const after = await prisma.order.findMany({
    where: { id: { in: rows.map((r) => r.id) } },
    select: { id: true, orderId: true, customerPhone: true },
    orderBy: { orderId: "asc" },
  });
  console.log(`\n✓ Swapped ${after.length} rows. After:`);
  for (const r of after) {
    console.log(`  [${r.id}] orderId=${JSON.stringify(r.orderId)}  customerPhone=${JSON.stringify(r.customerPhone)}`);
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
