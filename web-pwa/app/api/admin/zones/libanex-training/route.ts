import { NextResponse } from "next/server";
import { requireServerPermission } from "@/lib/server-permissions";
import {
  previewLibanexZoneTraining,
  ZoneTrainingInputError,
} from "@/lib/libanexZoneTraining";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/zones/libanex-training
 *
 * Seller search: { sellerQuery?: string }
 * Read-only training preview: { sellerIds: string[], orderLimit?: number }
 *
 * No orders, Libanex links, or zone mappings are written by this route.
 */
export async function POST(request: Request) {
  const auth = await requireServerPermission(request, "MANAGE_ZONES");
  if (auth instanceof Response) return auth;

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json(
      { error: "Request body must be a JSON object" },
      { status: 400 },
    );
  }

  try {
    const result = await previewLibanexZoneTraining(body);
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof ZoneTrainingInputError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error(
      "[POST /api/admin/zones/libanex-training] Request failed",
      error instanceof Error ? error.name : "Unknown error",
    );
    return NextResponse.json(
      { error: "Libanex zone-training preview failed" },
      { status: 502 },
    );
  }
}
