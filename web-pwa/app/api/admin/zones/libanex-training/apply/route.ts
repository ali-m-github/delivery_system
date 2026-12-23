import { NextResponse } from "next/server";
import { requireServerPermission } from "@/lib/server-permissions";
import {
  applyLibanexZoneTraining,
  ZoneTrainingInputError,
} from "@/lib/libanexZoneTraining";

/**
 * POST /api/admin/zones/libanex-training/apply
 *
 * Body: {
 *   sellerIds: string[];
 *   proposalKeys: string[];
 *   orderLimit?: number;
 *   allowVerifiedOverwrite: boolean;
 * }
 *
 * The server recomputes proposals from Libanex and accepts only the exact
 * reviewed keys. Arbitrary addresses, zones, and vote counts are not accepted.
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
    const result = await applyLibanexZoneTraining({
      sellerIds: body.sellerIds,
      proposalKeys: body.proposalKeys,
      orderLimit: body.orderLimit,
      allowVerifiedOverwrite: body.allowVerifiedOverwrite,
    });
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof ZoneTrainingInputError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error(
      "[POST /api/admin/zones/libanex-training/apply] Request failed",
      error instanceof Error ? error.name : "Unknown error",
    );
    return NextResponse.json(
      { error: "Applying Libanex zone training failed" },
      { status: 502 },
    );
  }
}
