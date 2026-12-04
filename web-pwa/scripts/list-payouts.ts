import { PrismaClient } from "@prisma/client";
const prisma = new PrismaClient();
async function main() {
  const payouts = await prisma.driverPayout.findMany({
    include: {
      driver: { select: { driverId: true } },
      orders: { select: { orderId: true } }
    },
    orderBy: { createdAt: "desc" },
    take: 50
  });
  for (const p of payouts) {
    console.log(`id=${p.id} ref=${p.payoutReference} driver=${p.driver?.driverId} status=${p.status} orders=${p.orders.map(o => o.orderId).join(", ")}`);
  }
}
main().finally(() => prisma.$disconnect());
