import { NextResponse } from "next/server";
import { requireServerPermission } from "@/lib/server-permissions";
import { listExportableOrders } from "@/lib/libanexSync";

/**
 * GET /api/admin/libanex/pwa-orders — list PWA orders that have never been
 * exported to Libanex (no LibanexLink) and are not archived, for the export
 * picker. ALL matching orders are returned (no row cap; the UI paginates).
 *
 * Query params (all optional):
 *   ?search=  (or legacy ?q=) comma-separated order ids / customer / phone
 *   ?merchantId=  Jett seller (Merchant.id) to restrict to
 *   ?date=     calendar day "YYYY-MM-DD" in Asia/Beirut, matched on createdAt
 */
export async function GET(request: Request) {
  const auth = await requireServerPermission(request, "MANAGE_ORDERS");
  if (auth instanceof Response) return auth;

  const url = new URL(request.url);
  const search = url.searchParams.get("search") ?? url.searchParams.get("q") ?? "";
  const merchantId = url.searchParams.get("merchantId") ?? "";
  const date = url.searchParams.get("date") ?? "";

  try {
    const orders = await listExportableOrders({ search, merchantId, date });
    return NextResponse.json({ orders, total: orders.length });
  } catch (error) {
    return NextResponse.json(
      { error: `Order list failed: ${(error as Error).message}` },
      { status: 500 },
    );
  }
}
