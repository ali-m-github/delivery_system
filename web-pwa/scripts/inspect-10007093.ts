import { PrismaClient } from "@prisma/client";
const prisma = new PrismaClient();

async function main() {
  const order = await prisma.order.findFirst({
    where: { orderId: "10007093" },
    include: {
      history: { orderBy: { createdAt: "asc" } },
      driver: { select: { driverId: true, firstName: true, lastName: true } },
      merchant: { select: { merchantId: true, merchantName: true } },
      zone: { select: { name: true } },
      driverPayout: {
        select: {
          id: true,
          payoutReference: true,
          status: true,
          totalUsd: true,
          totalLbp: true,
          createdAt: true,
          clearedAt: true,
          driver: { select: { driverId: true, firstName: true, lastName: true } },
        },
      },
      merchantPayout: { select: { id: true, totalUsd: true, totalLbp: true, status: true, createdAt: true } },
      cashPayoutBatch: { select: { id: true, batchReference: true, grossAdvance: true, netPaid: true, createdAt: true } },
    },
  });

  if (!order) {
    console.log("ORDER NOT FOUND: 10007093");
    return;
  }

  console.log("=== ORDER 10007093 ===");
  console.log("id:", order.id);
  console.log("customerName:", order.customerName);
  console.log("customerPhone:", order.customerPhone);
  console.log("location:", order.location);
  console.log("financialStatus:", order.financialStatus);
  console.log("amountUsd:", order.amountUsd, "amountLbp:", order.amountLbp);
  console.log("collectedUsd:", order.collectedUsd, "collectedLbp:", order.collectedLbp);
  console.log("deliveredAt:", order.deliveredAt);
  console.log("createdAt:", order.createdAt);
  console.log("zone:", order.zone?.name);
  console.log("driver:", JSON.stringify(order.driver));
  console.log("merchant:", JSON.stringify(order.merchant));
  console.log("cashPayoutExcluded:", order.cashPayoutExcluded);

  console.log("\n=== DRIVER PAYOUT LINK ===");
  console.log("driverPayoutId:", order.driverPayoutId);
  console.log("driverPayout:", JSON.stringify(order.driverPayout, null, 2));

  console.log("\n=== MERCHANT PAYOUT LINK ===");
  console.log("merchantPayoutId:", order.merchantPayoutId);
  console.log("merchantPayout:", JSON.stringify(order.merchantPayout, null, 2));

  console.log("\n=== CASH PAYOUT BATCH LINK ===");
  console.log("cashPayoutBatchId:", order.cashPayoutBatchId);
  console.log("cashPayoutBatch:", JSON.stringify(order.cashPayoutBatch, null, 2));

  console.log("\n=== ORDER HISTORY (chronological) ===");
  for (const h of order.history) {
    console.log(h.createdAt.toISOString(), "|", h.action, "| location:", h.location || "-", "| driverId:", h.driverId || "-");
  }
}

main().then(() => prisma.$disconnect()).catch((e) => { console.error(e); prisma.$disconnect(); });
