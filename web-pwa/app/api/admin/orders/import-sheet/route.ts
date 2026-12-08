import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { generateTrackTokens } from "@/lib/tracking";
import { requireServerPermission } from "@/lib/server-permissions";

// Shared Prisma client singleton (see lib/prisma.ts) — one client per process, reused across requests.

// ─── POST /api/admin/orders/import-sheet ────────────────────────────────────────
// Imports orders from a public Google Sheet CSV for a Cash Seller.
// Expects JSON body: { url, merchantId, startRow?, colMapping?, zoneId?, creatorId?, receivedDate? }
export async function POST(request: Request) {
  const auth = await requireServerPermission(request, "ORDERS_CREATE");
  if (auth instanceof Response) return auth;
  try {
    const body = await request.json();

    // ── Validate required fields ──────────────────────────────────────────
    const { url, merchantId, receivedDate } = body;

    // ── Parse custom received date (optional) ─────────────────────────────
    let customDate: Date;
    if (receivedDate && typeof receivedDate === "string") {
      const parsed = new Date(receivedDate + "T00:00:00Z");
      customDate = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
    } else {
      customDate = new Date();
    }
    if (!url || typeof url !== "string") {
      return NextResponse.json(
        { error: "Missing or invalid 'url' parameter." },
        { status: 400 },
      );
    }
    if (merchantId == null) {
      return NextResponse.json(
        { error: "Missing 'merchantId' parameter." },
        { status: 400 },
      );
    }
    const startRow: number =
      typeof body.startRow === "number" ? body.startRow : 1;

    const colMapping: Record<string, number | null | undefined> =
      body.colMapping || {
        orderId: 0,
        customerName: 1,
        phone: 2,
        address: 3,
        amountUsd: 4,
        packages: 5,
      };

    // Optional columns (orderId, packages, notes, status) may be disabled:
    // undefined, null, "" or any negative index (e.g. -1) means "do not read
    // this column". Required columns (customerName, phone, address, amountUsd)
    // fall back to a sane default when missing.
    const colIndex = (key: string): number | null => {
      const v = colMapping[key];
      const n = typeof v === "number" ? v : parseInt(String(v ?? ""), 10);
      return Number.isInteger(n) && n >= 0 ? n : null;
    };
    const reqCol = (key: string, fallback: number): number =>
      colIndex(key) ?? fallback;

    const orderIdCol = colIndex("orderId");
    const customerNameCol = reqCol("customerName", 1);
    const phoneCol = reqCol("phone", 2);
    const addressCol = reqCol("address", 3);
    const amountUsdCol = reqCol("amountUsd", 4);
    const packagesCol = colIndex("packages");
    const notesCol = colIndex("notes");
    const statusCol = colIndex("status");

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

    // Extract gid from query string or URL hash, default to "0"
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

    // Parse CSV with PapaParse (lazy-loaded to keep the route graph light)
    const { default: Papa } = await import("papaparse");
    const parseResult = Papa.parse<string[]>(csvText, { skipEmptyLines: true });
    const parsedRows: string[][] = parseResult.data;

    // Slice from startRow to skip headers
    const slicedRows = parsedRows.slice(startRow);

    // Strict row pruning: remove empty rows and accidental header rows
    const dataRows = slicedRows.filter((row) => {
      const rawTracking =
        orderIdCol !== null ? String(row[orderIdCol] || "").trim() : "";
      const rawPhone = String(row[phoneCol] || "").trim();

      // Ignore rows where both tracking and phone are empty (blank grid lines)
      if (!rawTracking && !rawPhone) return false;

      // Ignore header rows if startRow was set too low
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

    // ── Step 3: Verify merchant & resolve required relations ────────────
    let merchant = null;

    // Check if the incoming ID is a UUID string (contains hyphens or letters)
    if (
      typeof merchantId === "string" &&
      (merchantId.includes("-") || isNaN(Number(merchantId)))
    ) {
      merchant = await prisma.merchant.findUnique({
        where: { id: merchantId }, // Search by UUID primary key
      });
    } else {
      // Otherwise, search by the integer merchantId field
      const parsedId = parseInt(String(merchantId), 10);
      merchant = await prisma.merchant.findUnique({
        where: { merchantId: parsedId },
      });
    }

    if (!merchant) {
      return NextResponse.json(
        { error: `Merchant (${merchantId}) does not exist in the database.` },
        { status: 404 },
      );
    }

    // Use the database-confirmed integer ID for creating the orders
    const targetMerchantId = merchant.merchantId;

    if (!merchant.isCashSeller) {
      console.warn(
        `[import-sheet] Merchant ${targetMerchantId} is not marked as a Cash Seller. Proceeding anyway.`,
      );
    }

    // Resolve default zone — prefer Zone 99, then explicit zoneId, then first available
    let defaultZoneId = body.zoneId;

    if (!defaultZoneId) {
      // Try to find Zone 99 by name
      const zone99 = await prisma.zone.findFirst({
        where: { name: { contains: "99" } },
      });
      defaultZoneId = zone99?.id || (await prisma.zone.findFirst())?.id;
    }

    if (!defaultZoneId) {
      return NextResponse.json(
        {
          error:
            "No zone found in the system. Please create a zone first or provide zoneId.",
        },
        { status: 400 },
      );
    }

    // ── Resolve the acting user for the creator field ─────────────────────
    // A valid session is mandatory (see guard above); the creator is always
    // the authenticated user, never a client-supplied id or an arbitrary
    // admin fallback.
    const adminUser = { id: auth.user.id };

    // ── Step 4: Map & sanitize rows ─────────────────────────────────────
    const trackTokens = await generateTrackTokens(dataRows.length);
    const mappedOrders = dataRows.map((row, index) => {
      // Extract raw values using resolved column indices (optional columns
      // may be disabled — null means "column not mapped")
      const rawOrderId =
        orderIdCol !== null ? row[orderIdCol]?.trim() || "" : "";
      const rawCustomerName = row[customerNameCol]?.trim() || "";
      const rawPhone = row[phoneCol]?.trim() || "";
      const rawAddress = row[addressCol]?.trim() || "";
      const rawAmountUsd = row[amountUsdCol]?.trim() || "0";
      const rawPackages =
        packagesCol !== null ? row[packagesCol]?.trim() || "1" : "1";

      // --- Optional Note column → Order.notes ---
      const rawNotes =
        notesCol !== null ? row[notesCol]?.trim() || "" : "";
      const notes = rawNotes.length > 0 ? rawNotes : null;

      // --- Optional Status column → hasExchange / isFragile flags ---
      // "بدل" (exchange) and "قابل للكسر" (fragile) are detected anywhere in
      // the cell text so variants like "يوجد بدل" also match.
      const statusRaw =
        statusCol !== null ? String(row[statusCol] ?? "").trim() : "";
      const hasExchange = statusRaw.includes("بدل");
      const isFragile = statusRaw.includes("قابل للكسر");

      // --- Sanitize tracking ID ---
      const orderId =
        rawOrderId.length > 0
          ? rawOrderId
          : `ORD-IMP-${Date.now()}-${Math.floor(Math.random() * 1000)}`;

      // --- Sanitize amountUsd: preserve negative sign, digits, and decimals ---
      const cleanedAmount = String(rawAmountUsd).replace(/[^0-9.-]/g, "");
      const amountUsd = parseFloat(cleanedAmount);
      const finalAmountUsd = isNaN(amountUsd) ? 0 : amountUsd;

      // --- Sanitize packages ---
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
        // Force collected amounts to 0 since the order is just entering the warehouse
        collectedUsd: 0,
        collectedLbp: 0,
        packages: finalPackages,
        notes,
        hasExchange,
        isFragile,
        zoneId: defaultZoneId,
        // Imported orders are staged in the CP warehouse with unpaid financial status
        location: "CP",
        financialStatus: "UD",
        creatorId: adminUser.id,
        merchantId: merchant.id, // Merchant's cuid
        createdAt: customDate,
      };
    });

    // ── Step 5: Bulk insert with deduplication ──────────────────────────
    // Drop in-sheet duplicates and rows whose tracking ID already exists, so
    // the history entries written in Step 6 attach only to orders this import
    // actually created (never to a pre-existing order with the same ID).
    // Skipped rows are collected for the drill-down summary in Step 7.
    // rowNumber is the 1-based spreadsheet row: PapaParse may drop blank
    // lines, so derive it from each row's index in parsedRows.
    const rowNumberFor = (dataRow: (typeof dataRows)[number]): number =>
      parsedRows.indexOf(dataRow) + 1;

    const skippedOrders: {
      rowNumber: number;
      orderId?: string;
      customerName?: string;
      customerPhone?: string;
      reason: string;
    }[] = [];

    const seenOrderIds = new Set<string>();
    const uniqueOrders = mappedOrders.filter((o, i) => {
      if (seenOrderIds.has(o.orderId)) {
        skippedOrders.push({
          rowNumber: rowNumberFor(dataRows[i]),
          orderId: o.orderId,
          customerName: o.customerName,
          customerPhone: o.customerPhone,
          reason: "Duplicate tracking ID inside the sheet",
        });
        return false;
      }
      seenOrderIds.add(o.orderId);
      return true;
    });

    const existingRows = await prisma.order.findMany({
      where: { orderId: { in: uniqueOrders.map((o) => o.orderId) } },
      select: { orderId: true },
    });
    const existingOrderIds = new Set(existingRows.map((r) => r.orderId));
    const newOrders = uniqueOrders.filter((o) => {
      if (existingOrderIds.has(o.orderId)) {
        skippedOrders.push({
          rowNumber: rowNumberFor(dataRows[mappedOrders.indexOf(o)]),
          orderId: o.orderId,
          customerName: o.customerName,
          customerPhone: o.customerPhone,
          reason: "Order with this tracking ID already exists",
        });
        return false;
      }
      return true;
    });

    const result = await prisma.order.createMany({
      data: newOrders,
      skipDuplicates: true,
    });

    // ── Step 6: Record creation history for the imported orders ─────────
    // createMany cannot return ids, so re-resolve the created rows through
    // their unique tracking IDs and write one creation entry per order,
    // attributed to the importing user and tagged with the import source.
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
          userId: auth.user.id,
        })),
      });
    }

    // ── Step 7: Return summary ──────────────────────────────────────────
    // Detailed lists power the interactive Import Summary modal.
    const importedOrders = newOrders.map((o) => ({
      rowNumber: rowNumberFor(dataRows[mappedOrders.indexOf(o)]),
      orderId: o.orderId,
      customerName: o.customerName,
      customerPhone: o.customerPhone,
      amountUsd: o.amountUsd,
      notes: o.notes,
      hasExchange: o.hasExchange,
      isFragile: o.isFragile,
    }));

    return NextResponse.json(
      {
        success: true,
        totalRowsParsed: dataRows.length,
        successfullyInserted: result.count,
        skippedDuplicates: dataRows.length - result.count,
        importedOrders,
        skippedOrders,
      },
      { status: 200 },
    );
  } catch (error: any) {
    console.error("[POST /api/admin/orders/import-sheet] Error:", error);

    // Prisma unique constraint violation
    if (error.code === "P2002") {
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
