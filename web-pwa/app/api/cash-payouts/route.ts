import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireServerPermission } from "@/lib/server-permissions";

// ============================================================
// GET /api/cash-payouts
// Read-only list of PAID cash payouts (CashPayoutBatch rows).
// Every CashPayoutBatch row is a payout that was actually recorded/paid —
// there is no pending/draft state on the model — so listing the table is
// listing paid payouts. Creation/voiding stays in
// POST /api/admin/merchants/[id]/cash-payouts (MANAGE_FINANCE).
//
// Authorization: CASH_PAYOUTS_VIEW. ADMINS bypass the permission map via
// hasPermission; other employees need it assigned (Permission Group or
// per-user Custom Permissions) or the API returns 403.
//
// Query params:
//   sellers=true  Return active seller options for the filter dropdown
//                 ({ id, numericId, name }) instead of payout rows. Uses the
//                 same CASH_PAYOUTS_VIEW permission as the payout list.
//   seller        Merchant.id (uuid) — exact seller filter.
//   from, to      YYYY-MM-DD payout date range on CashPayoutBatch.createdAt.
//                 `from` = start of day (inclusive), `to` = end of day.
//   search        Case-insensitive substring on batchReference or seller
//                 (merchant) name; a numeric term also matches the seller's
//                 public numeric id (Merchant.merchantId).
//   skip, take    Pagination (take clamped to 1..100, default 20).
//   meta=true     Return { data, meta: { total, skip, take } } instead of a
//                 bare array.
// ============================================================
export async function GET(request: Request) {
  const auth = await requireServerPermission(request, "CASH_PAYOUTS_VIEW");
  if (auth instanceof Response) return auth;

  try {
    const { searchParams } = new URL(request.url);

    if (searchParams.get("sellers") === "true") {
      const sellers = await prisma.merchant.findMany({
        where: { isActive: true },
        select: { id: true, merchantId: true, merchantName: true },
        orderBy: { merchantName: "asc" },
      });
      return NextResponse.json(
        sellers.map((s) => ({
          id: s.id,
          numericId: s.merchantId,
          name: s.merchantName,
        })),
      );
    }

    const seller = searchParams.get("seller") || null;
    const from = searchParams.get("from") || null;
    const to = searchParams.get("to") || null;
    const search = (searchParams.get("search") || "").trim();
    const wantMeta = searchParams.get("meta") === "true";

    const parsedTake = Number.parseInt(searchParams.get("take") || "", 10);
    const take =
      Number.isFinite(parsedTake) && parsedTake > 0
        ? Math.min(parsedTake, 100)
        : 20;
    const parsedSkip = Number.parseInt(searchParams.get("skip") || "", 10);
    const skip =
      Number.isFinite(parsedSkip) && parsedSkip > 0 ? parsedSkip : 0;

    // Date range on the payout recording date (CashPayoutBatch.createdAt),
    // following the same day-boundary convention as the per-merchant
    // cash-payouts GET.
    const dateFilter: { gte?: Date; lte?: Date } = {};
    if (from) dateFilter.gte = new Date(from);
    if (to) dateFilter.lte = new Date(`${to}T23:59:59.999Z`);

    const where: Record<string, unknown> = {};
    if (seller) where.merchantId = seller;
    if (Object.keys(dateFilter).length) where.createdAt = dateFilter;
    if (search) {
      const numericTerm = Number.parseInt(search, 10);
      const isNumeric = search !== "" && Number.isInteger(numericTerm);
      where.OR = [
        { batchReference: { contains: search, mode: "insensitive" } },
        {
          merchant: {
            merchantName: { contains: search, mode: "insensitive" },
          },
        },
        // Public seller number, e.g. searching "2" finds seller #2's batches.
        ...(isNumeric ? [{ merchant: { merchantId: numericTerm } }] : []),
      ];
    }

    const [batches, total] = await Promise.all([
      prisma.cashPayoutBatch.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip,
        take,
        include: {
          merchant: {
            select: {
              id: true,
              merchantId: true,
              sellerNumber: true,
              merchantName: true,
            },
          },
          _count: { select: { orders: true, resolvedReturns: true } },
        },
      }),
      prisma.cashPayoutBatch.count({ where }),
    ]);

    // Flatten the join count into orderCount/returnCount so the client does
    // not need to know Prisma's _count shape.
    const data = batches.map((batch) => {
      const { _count, ...rest } = batch;
      return {
        ...rest,
        orderCount: _count.orders,
        returnCount: _count.resolvedReturns,
      };
    });

    if (wantMeta) {
      return NextResponse.json({
        data,
        meta: { total, skip, take },
      });
    }
    return NextResponse.json(data);
  } catch (error: unknown) {
    console.error("CashPayouts list GET Error:", error);
    return NextResponse.json(
      { error: "Internal Server Error" },
      { status: 500 },
    );
  }
}
