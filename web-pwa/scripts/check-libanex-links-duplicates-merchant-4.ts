/**
 * check-libanex-links-duplicates-merchant-4.ts
 *
 * READ-ONLY audit: for the duplicate order pairs found for Merchant #4 on
 * 7 Dec 2026, report whether each order has a LibanexLink row.
 *
 * Run: npx tsx scripts/check-libanex-links-duplicates-merchant-4.ts
 */
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

const MERCHANT_NO = 4;
const DAY_START = new Date("2026-12-07T00:00:00.000Z");
const DAY_END = new Date("2026-12-08T00:00:00.000Z");

// Order IDs from the duplicate audit (pairs: original + zero-prefixed copy).
const PAIR_IDS = [
  "3425910",
  "03425910",
  "75752",
  "075752",
  "84966",
  "084966",
  "12839",
  "012839",
];

async function main() {
  const merchant = await prisma.merchant.findUnique({
    where: { merchantId: MERCHANT_NO },
    select: { id: true, merchantId: true, merchantName: true },
  });
  if (!merchant) {
    console.error(`Merchant ${MERCHANT_NO} not found.`);
    process.exit(1);
  }

  const orders = await prisma.order.findMany({
    where: {
      merchantId: merchant.id,
      orderId: { in: PAIR_IDS },
    },
    select: {
      id: true,
      orderId: true,
      createdAt: true,
      location: true,
      financialStatus: true,
      isArchived: true,
      libanexLink: {
        select: { libanexOrderId: true, libanexSellerId: true, lastSyncedAt: true },
      },
    },
    orderBy: { orderId: "asc" },
  });

  console.log(`Merchant: #${merchant.merchantId} — ${merchant.merchantName}\n`);

  const notLinked: string[] = [];
  for (const o of orders) {
    const linked = o.libanexLink !== null;
    if (!linked) notLinked.push(o.orderId);
    console.log(
      `${o.orderId.padEnd(10)} | ${linked ? "LINKED" : "NOT LINKED"}` +
        (o.libanexLink
          ? ` → libanex id ${o.libanexLink.libanexOrderId} (seller ${o.libanexLink.libanexSellerId}, last sync ${o.libanexLink.lastSyncedAt?.toISOString() ?? "never"})`
          : "") +
        ` | ${o.location}/${o.financialStatus}${o.isArchived ? " | ARCHIVED" : ""} | created ${o.createdAt.toISOString()}`,
    );
  }

  // Cross-check: does any LibanexLink row carry a libanexOrderId equal to one
  // of these order ids (e.g. the id exists on Libanex side even though this
  // PWA order row was never linked)?
  console.log("\n--- LibanexLink rows whose libanexOrderId matches any of these ids ---");
  const links = await prisma.libanexLink.findMany({
    where: { libanexOrderId: { in: PAIR_IDS } },
    select: { libanexOrderId: true, orderId: true, order: { select: { orderId: true } } },
  });
  if (links.length === 0) console.log("  none");
  for (const l of links) {
    console.log(`  libanexOrderId ${l.libanexOrderId} → linked to PWA order ${l.order.orderId} (id ${l.orderId})`);
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());