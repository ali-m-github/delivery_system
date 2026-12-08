/**
 * check-duplicates-merchant-4-2026-12-07.ts
 *
 * READ-ONLY audit: finds duplicate orders entered on 7 Dec 2026 for Merchant
 * ID 4 (Merchant.merchantId = 4).
 *
 * Duplicate = orders created the same day that share the same customer
 * phone AND (normalized) customer name OR customer address. Also reports any
 * repeated order IDs that follow the "<id>-<n>" duplicate-suffix convention.
 *
 * Customer PII is masked via lib/pii helpers in the output.
 *
 * Run: npx tsx scripts/check-duplicates-merchant-4-2026-12-07.ts
 */
import { PrismaClient } from "@prisma/client";
import { maskName, maskPhone, maskAddress } from "../lib/pii";

const prisma = new PrismaClient();

const MERCHANT_NO = 4; // Merchant.merchantId (the seller-facing number)

// ── Day window: 7 Dec 2026, UTC day boundaries (server stores UTC) ──────────
const DAY_START = new Date("2026-12-07T00:00:00.000Z");
const DAY_END = new Date("2026-12-08T00:00:00.000Z");

/** Normalize free text for comparison: lowercase, strip punctuation/whitespace. */
function normalize(s: string | null | undefined): string {
  return (s ?? "")
    .toLowerCase()
    .replace(/[.,;:/\-()#]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Normalize a phone: keep digits only (handles +961/00961 prefixes loosely). */
function normalizePhone(s: string | null | undefined): string {
  const digits = (s ?? "").replace(/\D/g, "");
  // Strip a leading country code so "+96171123456" matches "071123456"-style.
  return digits.replace(/^961/, "").replace(/^00961/, "");
}

interface Row {
  id: string;
  orderId: string;
  createdAt: Date;
  customerName: string;
  customerPhone: string;
  customerAddress: string;
  amountUsd: number;
  amountLbp: number;
  location: string;
  financialStatus: string;
  isCorrection: boolean;
  isArchived: boolean;
  zone: { name: string };
  creator: { username: string };
}

async function main() {
  const merchant = await prisma.merchant.findUnique({
    where: { merchantId: MERCHANT_NO },
    select: { id: true, merchantId: true, merchantName: true },
  });
  if (!merchant) {
    console.error(`Merchant with merchantId=${MERCHANT_NO} not found. Aborting.`);
    process.exit(1);
  }
  console.log(
    `Merchant: #${merchant.merchantId} — ${merchant.merchantName} (DB id ${merchant.id})`,
  );

  const orders = await prisma.order.findMany({
    where: {
      merchantId: merchant.id,
      createdAt: { gte: DAY_START, lt: DAY_END },
    },
    select: {
      id: true,
      orderId: true,
      createdAt: true,
      customerName: true,
      customerPhone: true,
      customerAddress: true,
      amountUsd: true,
      amountLbp: true,
      location: true,
      financialStatus: true,
      isCorrection: true,
      isArchived: true,
      zone: { select: { name: true } },
      creator: { select: { username: true } },
    },
    orderBy: { createdAt: "asc" },
  });

  console.log(
    `\nOrders entered 2026-12-07 (UTC): ${orders.length}\n`,
  );

  // ── 1. Same phone+name or phone+address groups (regardless of entry day) ──
  // First look inside the day itself.
  const byPhoneName = new Map<string, Row[]>();
  const byPhoneAddr = new Map<string, Row[]>();
  for (const o of orders) {
    const pn = `${normalizePhone(o.customerPhone)}|${normalize(o.customerName)}`;
    const pa = `${normalizePhone(o.customerPhone)}|${normalize(o.customerAddress)}`;
    if (normalizePhone(o.customerPhone)) {
      (byPhoneName.get(pn) ?? byPhoneName.set(pn, []).get(pn)!).push(o as Row);
      (byPhoneAddr.get(pa) ?? byPhoneAddr.set(pa, []).get(pa)!).push(o as Row);
    }
  }

  const dayGroups = new Map<string, Row[]>();
  for (const [key, rows] of [...byPhoneName, ...byPhoneAddr]) {
    if (rows.length > 1) {
      const existing = dayGroups.get(key);
      if (existing) {
        for (const r of rows) if (!existing.includes(r)) existing.push(r);
      } else {
        dayGroups.set(key, rows);
      }
    }
  }

  // ── 2. Same name+address but different phone (possible typo'd phone) ──────
  const byNameAddr = new Map<string, Row[]>();
  for (const o of orders) {
    const na = `${normalize(o.customerName)}|${normalize(o.customerAddress)}`;
    (byNameAddr.get(na) ?? byNameAddr.set(na, []).get(na)!).push(o as Row);
  }
  const nameAddrGroups = [...byNameAddr.values()].filter((r) => r.length > 1);

  // ── 3. Duplicate-suffix order IDs (e.g. "70617533-1") ─────────────────────
  const baseIds = new Map<string, Row[]>();
  for (const o of orders) {
    const m = o.orderId.match(/^(\d+)-(\d+)$/);
    const base = m ? m[1] : o.orderId;
    (baseIds.get(base) ?? baseIds.set(base, []).get(base)!).push(o as Row);
  }
  const idGroups = [...baseIds.values()].filter((r) => r.length > 1);

  const report: string[] = [];
  const fmt = (o: Row) =>
    `  - ${o.orderId} | ${o.createdAt.toISOString()} | ${maskName(o.customerName)} ` +
    `| ${maskPhone(o.customerPhone)} | ${maskAddress(o.customerAddress)} ` +
    `| USD ${o.amountUsd} / LBP ${o.amountLbp} | ${o.location}/${o.financialStatus}` +
    `${o.isCorrection ? " | CORRECTION" : ""}${o.isArchived ? " | ARCHIVED" : ""}` +
    ` | zone ${o.zone.name} | by ${o.creator.username}`;

  const printGroup = (title: string, groups: Row[][]) => {
    report.push(`\n=== ${title} (${groups.length} group(s)) ===`);
    if (groups.length === 0) report.push("  none");
    for (const g of groups) {
      report.push(`  Group of ${g.length}:`);
      for (const o of g) report.push(fmt(o));
    }
  };

  printGroup("Same phone + name or phone + address (same day)", [...dayGroups.values()]);
  printGroup("Same name + address (possible different phone)", nameAddrGroups);
  printGroup("Duplicate-suffix order IDs (e.g. 12345 and 12345-1)", idGroups);

  const output = report.join("\n");
  console.log(output);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());