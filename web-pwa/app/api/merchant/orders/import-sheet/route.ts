import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { ensureFallbackZone } from "@/lib/zoneMatcher";
import { generateTrackTokens } from "@/lib/tracking";
import { requireServerRole } from "@/lib/server-permissions";
import { validateOrderMoney } from "@/lib/order-money";

// Shared Prisma client singleton (see lib/prisma.ts) — one client per process, reused across requests.

// ─── POST /api/merchant/orders/import-sheet ───────────────────────────────────
// Merchant-scoped Google Sheets CSV import. Unlike the admin endpoint, the
// merchant is resolved from the logged-in session (never trusted from the
// body), so a seller can only import orders into their OWN ledger.
// Expects JSON body: { url, merchantId, startRow?, colMapping?, receivedDate? }
export async function POST(request: Request) {
  try {
    // ── Authenticate via session cookie ──────────────────────────────────
    // The role is re-read from the database (not the stale 24-hour token
    // claim) so a role change takes effect immediately.
    const auth = await requireServerRole(request, "MERCHANT");
    if (auth instanceof Response) return auth;
    const user = auth.user;

    // ── Resolve merchant profile from the session (never from the body) ──
    const merchant = await prisma.merchant.findUnique({
      where: { userId: user.id },
    });

    if (!merchant) {
      return NextResponse.json(
        { error: "No merchant profile linked to your account" },
        { status: 403 },
      );
    }

    const body = await request.json();

    // Cross-check: if the client sent a merchantId it must match the session
    // seller. This is defense-in-depth against a forged/duplicated request.
    if (body.merchantId != null) {
      const parsedId = parseInt(String(body.merchantId), 10);
      if (!isNaN(parsedId) && parsedId !== merchant.merchantId) {
        return NextResponse.json(
          {
            error:
              "Forbidden: you can only import orders for your own seller account.",
          },
          { status: 403 },
        );
      }
    }

    // ── Validate required fields ─────────────────────────────────────────
    const { url, receivedDate } = body;
    if (!url || typeof url !== "string") {
      return NextResponse.json(
        { error: "Missing or invalid 'url' parameter." },
        { status: 400 },
      );
    }

    let customDate: Date;
    if (receivedDate && typeof receivedDate === "string") {
      const parsed = new Date(receivedDate + "T00:00:00Z");
      customDate = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
    } else {
      customDate = new Date();
    }

    const startRow: number =
      typeof body.startRow === "number" ? body.startRow : 1;

    const colMapping: Record<string, number> = body.colMapping || {
      orderId: 0,
      customerName: 1,
      phone: 2,
      address: 3,
      amountUsd: 4,
      packages: 5,
    };

    // ── Step 1: Parse Google Sheets URL ──────────────────────────────────
    const spreadsheetIdMatch = url.match(/\/d\/([a-zA-Z0-9-_]+)/);
    if (!spreadsheetIdMatch) {
      return NextResponse.json(
        {
          error: "Invalid Google Sheets URL. Could not extract spreadsheet ID.",
        },
        { status: 400 },
      );
    }
    const spreadsheetId = spreadsheetIdMatch[1];

    let gid = "0";
    const gidQueryMatch = url.match(/[?&]gid=(\d+)/);
    const gidHashMatch = url.match(/#gid=(\d+)/);
    if (gidQueryMatch) {
      gid = gidQueryMatch[1];
    } else if (gidHashMatch) {
      gid = gidHashMatch[1];
    }

    // ── Step 2: Fetch CSV from Google Sheets ─────────────────────────────
    const csvUrl = `https://docs.google.com/spreadsheets/d/${spreadsheetId}/export?format=csv&gid=${gid}`;
    const csvResponse = await fetch(csvUrl);

    if (!csvResponse.ok) {
      return NextResponse.json(
        {
          error:
            "Unable to access spreadsheet. Please ensure the Google Sheet permission is set to 'Anyone with the link can view'.",
        },
        { status: 400 },
      );
    }

    const csvText = await csvResponse.text();
    // Lazy-loaded to keep the route graph light
    const { default: Papa } = await import("papaparse");
    const parseResult = Papa.parse<string[]>(csvText, { skipEmptyLines: true });
    const parsedRows: string[][] = parseResult.data;

    const slicedRows = parsedRows.slice(startRow);

    const dataRows = slicedRows.filter((row) => {
      const rawTracking = String(row[colMapping.orderId] || "").trim();
      const rawPhone = String(row[colMapping.phone] || "").trim();

      if (!rawTracking && !rawPhone) return false;

      if (
        rawTracking.toLowerCase() === "tracking" ||
        rawPhone.toLowerCase() === "mobile"
      )
        return false;

      return true;
    });

    if (dataRows.length === 0) {
      return NextResponse.json(
        { error: "No data rows found after applying startRow offset." },
        { status: 400 },
      );
    }

    // ── Step 3: Default zone for merchant imports ─────────────────────────
    // Merchants never pick a zone. All imported orders are staged in the CP
    // (customer pickup) warehouse under the fallback zone "99"; the correct
    // delivery zone is auto-assigned when staff move them to the warehouse.
    const defaultZoneId = await ensureFallbackZone();

    // ── Step 4: Map & sanitize rows ─────────────────────────────────────
    const moneyErrors: { row: number; orderId: string; error: string }[] = [];
    const trackTokens = await generateTrackTokens(dataRows.length);
    const mappedOrders = dataRows.map((row, index) => {
      const rawOrderId = row[colMapping.orderId]?.trim() || "";
      const rawCustomerName = row[colMapping.customerName]?.trim() || "";
      const rawPhone = row[colMapping.phone]?.trim() || "";
      const rawAddress = row[colMapping.address]?.trim() || "";
      const rawAmountUsd = row[colMapping.amountUsd]?.trim() || "0";
      const rawPackages = row[colMapping.packages]?.trim() || "1";

      const orderId =
        rawOrderId.length > 0
          ? rawOrderId
          : `ORD-IMP-${Date.now()}-${Math.floor(Math.random() * 1000)}`;

      const cleanedAmount = String(rawAmountUsd).replace(/[^0-9.-]/g, "");
      const amountUsd = parseFloat(cleanedAmount);
      const finalAmountUsd = isNaN(amountUsd) ? 0 : amountUsd;

      // Negative order values (money paid out instead of collected) are an
      // office-staff capability only, so a merchant sheet row may never carry
      // one. Offending rows are collected and reported below instead of being
      // silently coerced to a positive.
      const money = validateOrderMoney({
        values: { amountUsd: finalAmountUsd },
        allowSigned: false,
      });
      if (!money.ok) {
        moneyErrors.push({ row: index + startRow + 1, orderId, error: money.error });
      }

      const packages = parseInt(rawPackages, 10);
      const finalPackages = isNaN(packages) || packages < 1 ? 1 : packages;

      return {
        orderId,
        trackToken: trackTokens[index] ?? null,
        customerName: rawCustomerName || "Unknown",
        customerPhone: rawPhone || "N/A",
        customerAddress: rawAddress || "N/A",
        amountUsd: finalAmountUsd,
        amountLbp: 0,
        collectedUsd: 0,
        collectedLbp: 0,
        packages: finalPackages,
        zoneId: defaultZoneId,
        // Merchant-imported orders are staged in the CP warehouse just like
        // manually entered merchant orders.
        location: "CP",
        creatorId: user.id, // the merchant's own user account
        merchantId: merchant.id, // the merchant's cuid (session-scoped)
        createdAt: customDate,
      };
    });

    // Refuse the whole import if any row tried to store a negative amount, so a
    // merchant cannot quietly credit their own ledger. Listing the sheet rows
    // lets the seller fix the spreadsheet and re-import.
    if (moneyErrors.length > 0) {
      const shown = moneyErrors
        .slice(0, 5)
        .map((e) => `row ${e.row} (${e.orderId})`)
        .join(", ");
      return NextResponse.json(
        {
          error:
            `Negative amounts are not allowed in merchant imports — ${shown}` +
            (moneyErrors.length > 5
              ? ` and ${moneyErrors.length - 5} more row(s)`
              : ""),
        },
        { status: 400 },
      );
    }

    // ── Step 5: Bulk insert with deduplication ──────────────────────────
    // Drop in-sheet duplicates and rows whose tracking ID already exists, so
    // the history entries written in Step 6 attach only to orders this import
    // actually created (never to a pre-existing order with the same ID).
    const seenOrderIds = new Set<string>();
    const uniqueOrders = mappedOrders.filter((o) => {
      if (seenOrderIds.has(o.orderId)) return false;
      seenOrderIds.add(o.orderId);
      return true;
    });

    const existingRows = await prisma.order.findMany({
      where: { orderId: { in: uniqueOrders.map((o) => o.orderId) } },
      select: { orderId: true },
    });
    const existingOrderIds = new Set(existingRows.map((r) => r.orderId));
    const newOrders = uniqueOrders.filter((o) => !existingOrderIds.has(o.orderId));

    const result = await prisma.order.createMany({
      data: newOrders,
      skipDuplicates: true,
    });

    // ── Step 6: Record creation history for the imported orders ─────────
    // createMany cannot return ids, so re-resolve the created rows through
    // their unique tracking IDs and write one creation entry per order,
    // attributed to the importing merchant and tagged with the import source.
    if (result.count > 0) {
      const createdOrders = await prisma.order.findMany({
        where: { orderId: { in: newOrders.map((o) => o.orderId) } },
        select: { id: true },
      });

      await prisma.orderHistory.createMany({
        data: createdOrders.map((o) => ({
          orderId: o.id,
          action: "Order Created (Imported via Google Sheets)",
          location: "CP",
          userId: user.id,
        })),
      });
    }

    // ── Step 7: Return summary ──────────────────────────────────────────
    return NextResponse.json(
      {
        success: true,
        totalRowsParsed: dataRows.length,
        successfullyInserted: result.count,
        skippedDuplicates: dataRows.length - result.count,
      },
      { status: 200 },
    );
  } catch (error: unknown) {
    const err = error as { code?: string; meta?: unknown; message?: string };
    console.error("[POST /api/merchant/orders/import-sheet] Error:", error);

    if (err.code === "P2002") {
      return NextResponse.json(
        {
          error:
            "Some orders have duplicate tracking IDs. The import was partially applied (duplicates skipped).",
        },
        { status: 400 },
      );
    }

    return NextResponse.json(
      {
        error: "Internal Server Error",
      },
      { status: 500 },
    );
  }
}
