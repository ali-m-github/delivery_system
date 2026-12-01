"use client";

import { useState, useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { WaybillQRCode } from "@/components/WaybillQRCode";

// ─── Types ────────────────────────────────────────────────────────────────────
interface Order {
  id: string;
  orderId: string;
  customerName: string;
  customerPhone: string;
  customerAddress: string;
  city: string | null;
  location: string;
  hasExchange: boolean;
  openParcelAllowed: boolean;
  isFragile: boolean;
  amountUsd: number;
  amountLbp: number;
  notes: string | null;
  packages: number;
  merchant: {
    merchantName: string | null;
    phone: string | null;
    logoUrl: string | null;
  } | null;
  createdAt: string;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
/** Waybill header date: "06 NOV 2026" (DD MMM YYYY, uppercase). */
function formatWaybillDate(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "—";
  return d
    .toLocaleDateString("en-GB", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    })
    .toUpperCase();
}

/** Print timestamp for the waybill footer. Always rendered in Beirut local
 *  time (GMT+2/GMT+3 with DST) regardless of the viewer's machine timezone.
 *  en-GB for the date, en-US for the time so the AM/PM marker is uppercase. */
function formatPrintTimestamp(): string {
  const d = new Date();
  const date = d.toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "Asia/Beirut",
  });
  const time = d.toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
    timeZone: "Asia/Beirut",
  });
  return `${date} ${time}`;
}

function formatLbp(value: number): string {
  const n = Number(value) || 0;
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

// ─── Design tokens (modern borderless waybill) ───────────────────────────────
const NAVY = "#0F172A"; // primary dark-navy text
const MUTED = "#475569"; // muted slate gray (dates, footer)
const DIVIDER = "#CBD5E1"; // subtle thin light-gray dividers
const ORANGE = "#F59E0B"; // courier phone accent
const BLUE = "#2563EB"; // header accent bar

/** 2-column label/value grid: bold left-aligned English label (never wraps),
 *  right-aligned dynamic value in the second column with RTL support and an
 *  optional 2-line clamp so long addresses can never push lower rows out of
 *  the fixed-height card. */
function InfoRow({
  label,
  value,
  clamp = false,
}: {
  label: string;
  value: React.ReactNode;
  clamp?: boolean;
}) {
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "max-content 1fr",
        columnGap: 12,
        rowGap: 1,
        alignItems: "baseline",
      }}
    >
      <span style={{ fontWeight: 700, whiteSpace: "nowrap" }}>{label}</span>
      <span
        dir="auto"
        lang="ar"
        style={{
          minWidth: 0,
          textAlign: "right",
          wordBreak: "break-word",
          overflowWrap: "anywhere",
          lineHeight: 1.25,
          ...(clamp
            ? {
                // 2-line clamp: a very long address stays inside the row.
                display: "-webkit-box",
                WebkitBoxOrient: "vertical",
                WebkitLineClamp: 2,
                overflow: "hidden",
              }
            : {}),
        }}
      >
        {value}
      </span>
    </div>
  );
}

/** Centered bold Arabic section title with a thin light-gray underline. */
function SectionTitleAr({ children }: { children: React.ReactNode }) {
  return (
    <div
      dir="rtl"
      lang="ar"
      style={{
        textAlign: "center",
        fontWeight: 700,
        fontSize: "12px",
        paddingBottom: 1,
        marginBottom: 2,
        borderBottom: `1px solid ${DIVIDER}`,
      }}
    >
      {children}
    </div>
  );
}

/** Thin full-width light-gray horizontal divider. */
const HDivider: React.CSSProperties = {
  height: 1,
  background: DIVIDER,
  margin: "2px 0",
  flexShrink: 0,
};

/** Small inline square checkbox bound to an order flag. */
function FlagBox({ checked, label }: { checked: boolean; label: string }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 6, whiteSpace: "nowrap" }}>
      <span
        style={{
          width: 15,
          height: 15,
          border: `1.5px solid ${NAVY}`,
          display: "inline-block",
          flexShrink: 0,
          background: checked ? NAVY : "#fff",
          boxSizing: "border-box",
        }}
      />
      {label}
    </span>
  );
}

// ─── Waybill card — one 6×4 inch label per order (matches Jett-Delivery-Waybill-6x4.pdf) ──
function WaybillCard({ order, printedAt }: { order: Order; printedAt: string }) {
  const merchantName = order.merchant?.merchantName || "—";
  const merchantPhone = order.merchant?.phone || "—";
  const logoUrl = order.merchant?.logoUrl || null;
  const codUsd = Number(order.amountUsd) || 0;
  const codLbp = Number(order.amountLbp) || 0;
  const packages = Number(order.packages) || 1;
  const address = (order.customerAddress || "").trim();
  // Internal import markers (e.g. bulk Excel/CSV imports) are metadata, not
  // merchant/user notes — never print them as Special Instructions.
  const AUTO_IMPORT_NOTE = "Imported via Bulk Excel/CSV tool";
  const rawNotes = (order.notes || "").trim();
  const notes = rawNotes === AUTO_IMPORT_NOTE ? "" : rawNotes;

  return (
    <div
      className="waybill-card"
      style={{
        position: "relative",
        // The closed outer frame lives ON the card itself. Because
        // box-sizing is border-box and the card fills exactly 100% of the
        // 6×4in / A5 slot (no min-height, no extra bottom padding), the
        // 1px black border always closes at the bottom and all 5 bands —
        // including the options strip and footer — sit inside it.
        width: "100%",
        height: "100%",
        boxSizing: "border-box",
        border: "1px solid #000",
        background: "#fff",
        padding: "6px 10px",
        fontFamily:
          "var(--font-geist-sans), Arial, 'Helvetica Neue', sans-serif",
        color: NAVY,
        fontSize: "11.5px",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        overflow: "hidden",
      }}
    >
      {/* ── HEADER (~90px): courier info | QR | merchant branding ──
          The band grows naturally to fit the 88px QR (no maxHeight cap):
          ~384px card − ~196px of fixed bands below ≈ 180px of headroom, so
          +18px here can never push the options strip or footer out of the
          label. space-between absorbs any leftover slack. */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          padding: "2px 0",
          flexShrink: 0,
          boxSizing: "border-box",
        }}
      >
        {/* Left: courier info — tight line-height keeps 4 lines compact */}
        <div
          style={{
            flex: "1 1 36%",
            paddingRight: 8,
            minWidth: 0,
            lineHeight: 1.12,
          }}
        >
          <div
            style={{
              fontWeight: 900,
              fontSize: "18px",
              letterSpacing: "0.5px",
              lineHeight: 1.05,
              textTransform: "uppercase",
            }}
          >
            JET DELIVERY
          </div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 5,
              marginTop: 2,
              fontWeight: 700,
              fontSize: "12.5px",
            }}
          >
            {/* Orange phone glyph */}
            <svg
              width="11"
              height="11"
              viewBox="0 0 24 24"
              fill={ORANGE}
              style={{ flexShrink: 0 }}
              aria-hidden="true"
            >
              <path d="M6.62 10.79a15.05 15.05 0 0 0 6.59 6.59l2.2-2.2a1 1 0 0 1 1.02-.24c1.12.37 2.33.58 3.57.58a1 1 0 0 1 1 1V20a1 1 0 0 1-1 1C10.61 21 3 13.39 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.24.2 2.45.57 3.57a1 1 0 0 1-.24 1.02l-2.21 2.2Z" />
            </svg>
            78 981 891
          </div>
          <div
            style={{
              marginTop: 2,
              fontWeight: 700,
              fontSize: "12px",
              textTransform: "uppercase",
              letterSpacing: "1px",
              whiteSpace: "nowrap",
            }}
          >
            WAYBILL{"  "}
            <span style={{ letterSpacing: 0 }}>{order.orderId}</span>
          </div>
          <div style={{ marginTop: 1, color: MUTED, fontSize: "11px" }}>
            {formatWaybillDate(order.createdAt)}
          </div>
        </div>
        <div style={{ width: 1, alignSelf: "stretch", background: DIVIDER, flexShrink: 0 }} />
        {/* Center: waybill QR (88px — bigger for faster scans; the two
            vertical borders beside it stretch to the new header height and
            stay flush on both sides) */}
        <div
          style={{
            flex: "0 0 auto",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: "0 6px",
          }}
        >
          <WaybillQRCode value={order.orderId} size={88} level="M" />
        </div>
        <div style={{ width: 1, alignSelf: "stretch", background: DIVIDER, flexShrink: 0 }} />
        {/* Right: merchant logo alongside the name — the logo+name pair is
            centered inside the column (reads as the middle of the top-right
            box). The logo is enlarged (up to 52px tall, 60% of the column)
            while staying under the header's 76px max height. */}
        <div
          style={{
            flex: "1 1 36%",
            paddingLeft: 8,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 8,
            overflow: "hidden",
            minWidth: 0,
          }}
        >
          {logoUrl && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={logoUrl}
              alt={merchantName}
              style={{
                maxWidth: "58%",
                height: "auto",
                maxHeight: 52,
                objectFit: "contain",
                display: "block",
                flexShrink: 0,
              }}
            />
          )}
          <span
            style={{
              flex: "0 1 auto",
              fontWeight: 800,
              fontSize: "12px",
              textAlign: "right",
              overflowWrap: "anywhere",
              wordBreak: "break-word",
              lineHeight: 1.2,
              minWidth: 0,
              maxHeight: 44,
              overflow: "hidden",
            }}
          >
            {merchantName}
          </span>
        </div>
      </div>

      {/* ── HEADER ACCENT BAR: 18% orange / 82% blue (inline styles so
          Tailwind purging can never strip the colors) ── */}
      <div style={{ display: "flex", height: 4, margin: "2px 0", flexShrink: 0 }}>
        <div style={{ width: "18%", backgroundColor: ORANGE, height: "4px" }} />
        <div style={{ width: "82%", backgroundColor: BLUE, height: "4px" }} />
      </div>

      {/* ── MIDDLE ROW: customer info (left) | parcel value box (right) ──
          Fixed height (flexShrink 0): the address is clamped to 2 lines, so
          this band always renders fully — the wrapped address is never cut
          mid-line the way a shrinkable overflow:hidden band would cut it. */}
      <div style={{ display: "flex", gap: 10, flexShrink: 0 }}>
        <div style={{ flex: "0 0 55%", minWidth: 0, fontSize: "11.5px" }}>
          <SectionTitleAr>معلومات الزبون</SectionTitleAr>
          <div style={{ display: "grid", rowGap: 2 }}>
            <InfoRow label="Phone Number:" value={order.customerPhone || "—"} />
            <InfoRow label="Receiver:" value={order.customerName || "—"} />
            <InfoRow label="Address:" value={address || "—"} clamp />
          </div>
        </div>
        <div
          style={{
            flex: 1,
            border: `1px solid ${DIVIDER}`,
            padding: "4px 10px",
            boxSizing: "border-box",
          }}
        >
          <SectionTitleAr>قيمة الطرد</SectionTitleAr>
          <div>
            <span style={{ fontWeight: 800, fontSize: "18px" }}>
              {codUsd.toFixed(2)}
            </span>{" "}
            <span style={{ fontWeight: 700, fontSize: "11px" }}>USD</span>
          </div>
          <div style={{ height: 1, background: "#E2E8F0", margin: "3px 0" }} />
          <div>
            <span style={{ fontWeight: 800, fontSize: "16px" }}>
              {formatLbp(codLbp)}
            </span>{" "}
            <span style={{ fontWeight: 700, fontSize: "11px" }}>LBP</span>
          </div>
        </div>
      </div>

      <div style={HDivider} />

      {/* ── LOWER ROW: special instructions (left) | seller info (right) ──
          Fixed height too; long notes are clamped to 2 lines instead. */}
      <div style={{ display: "flex", gap: 10, flexShrink: 0 }}>
        <div style={{ flex: "0 0 55%", minWidth: 0, fontSize: "11.5px" }}>
          <SectionTitleAr>تعليمات خاصة</SectionTitleAr>
          {notes ? (
            <div
              dir="auto"
              style={{
                whiteSpace: "pre-wrap",
                fontSize: "11px",
                lineHeight: 1.25,
                wordBreak: "break-word",
                overflowWrap: "anywhere",
                display: "-webkit-box",
                WebkitBoxOrient: "vertical",
                WebkitLineClamp: 2,
                overflow: "hidden",
              }}
            >
              {notes}
            </div>
          ) : (
            <div style={{ minHeight: 13 }} />
          )}
        </div>
        <div
          style={{
            flex: 1,
            minWidth: 0,
            fontSize: "11.5px",
            borderLeft: `1px solid ${DIVIDER}`,
            paddingLeft: 10,
          }}
        >
          <SectionTitleAr>معلومات البائع</SectionTitleAr>
          <div style={{ display: "grid", rowGap: 2 }}>
            <InfoRow label="Seller:" value={merchantName} />
            <InfoRow label="Phone Number:" value={merchantPhone} />
          </div>
        </div>
      </div>

      <div style={HDivider} />

      {/* ── OPTIONS & PACKAGE STRIP: package count | flag checkboxes ── */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          padding: "2px 0",
          fontSize: "11px",
          flexWrap: "wrap",
          flexShrink: 0,
        }}
      >
        <span
          style={{
            fontWeight: 800,
            textTransform: "uppercase",
            letterSpacing: "0.5px",
            fontSize: "10.5px",
            whiteSpace: "nowrap",
          }}
        >
          {packages} PACKAGE{packages > 1 ? "S" : ""}
        </span>
        <span style={{ width: 1, height: 16, background: DIVIDER }} />
        <FlagBox checked={!!order.hasExchange} label="Exchange" />
        <FlagBox checked={!!order.openParcelAllowed} label="Open parcel allowed" />
        <FlagBox checked={!!order.isFragile} label="Fragile" />
      </div>

      {/* ── FOOTER: print timestamp | Arabic declaration (no signature line) ── */}
      <div
        style={{
          marginTop: "auto",
          display: "flex",
          alignItems: "center",
          gap: 10,
          padding: "2px 0 0",
          flexShrink: 0,
        }}
      >
        <span style={{ fontSize: "9.5px", color: MUTED, whiteSpace: "nowrap" }}>
          Printed {printedAt}
        </span>
        <span style={{ width: 1, height: 14, background: DIVIDER, flexShrink: 0 }} />
        <span
          dir="rtl"
          lang="ar"
          style={{
            flex: 1,
            textAlign: "right",
            fontSize: "10.5px",
            lineHeight: 1.25,
            minWidth: 0,
          }}
        >
          يؤكد المرسل أن هذا الطرد لا يحتوي على أية مواد محظورة أو ممنوعة قانوناً.
        </span>
      </div>
    </div>
  );
}

// ─── Print page ───────────────────────────────────────────────────────────────
// Two paper modes, selected via the ?paper= URL parameter:
//   label (default) — one 6×4in thermal sticker per waybill (unchanged behaviour)
//   a5              — waybills uniformly scaled down, exactly 2 per A5 portrait
//                     sheet, minimal gap (for merchants printing on A5 paper)
// Everything is layout-only: the WaybillCard markup is identical in both modes,
// so the waybill design itself never changes.
const A5_PAPER = {
  pageWidthIn: 5.83,
  pageHeightIn: 8.27,
  // The print dialog must use Margins: None (the on-screen hint says so) —
  // Chrome's "Default" margins eat ~0.4in per side and cap the usable width.
  // With Margins: None the whole sheet is usable, so @page margin is 0.
  pageMarginIn: 0,
  // Small separator between the two waybills on one sheet.
  gapIn: 0.2,
  // Uniform scale applied to the 6×4 card, filling the sheet like the
  // merchant's reference photo: width constraint 5.83 / 6 = 0.972 max; 0.9
  // prints each waybill 5.4in wide (≈93% of the sheet, a 0.215in side band —
  // outside a laser jet's ~0.2in non-printable edge). Height:
  // 2 × 3.6 + 0.2 gap = 7.4in ≤ 8.27in sheet. If the dialog keeps the
  // "Default" margins instead, Chrome just scales the page down a few percent
  // — still one pair per sheet, only slightly smaller.
  scale: 0.9,
  contentWidthIn: 6 * 0.9, // 5.4in
  contentHeightIn: 4 * 0.9, // 3.6in
} as const;

export default function PrintPage() {
  const searchParams = useSearchParams();
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);

  // Paper mode is URL-driven so the print page stays a plain link target for
  // every existing caller (they simply get the default label mode).
  const paper = searchParams.get("paper") === "a5" ? "a5" : "label";

  // Computed once per render so every waybill in the batch shares the same
  // print timestamp (the cards only render after the client-side fetch).
  const printedAt = formatPrintTimestamp();

  // Switch paper mode: rewrite ?paper= in place. `auto` is replaced by an
  // explicit `print=1` flag so the print dialog re-opens for the new layout
  // (in either direction) without looping; `pdf` is kept so the PDF export
  // follows the selected paper.
  const switchPaper = (mode: "label" | "a5") => {
    const params = new URLSearchParams(searchParams.toString());
    if (mode === "a5") {
      params.set("paper", "a5");
    } else {
      params.delete("paper");
    }
    params.delete("auto");
    params.set("print", "1");
    window.location.search = params.toString();
  };

  useEffect(() => {
    const idsParam = searchParams.get("ids");

    if (!idsParam) {
      // Guard: no IDs selected — resolve the loading state synchronously.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setLoading(false);
      return;
    }

    const ids = idsParam.split(",").filter(Boolean);

    // Ask the API for exactly the selected order IDs (?ids=…) instead of
    // downloading the entire order table and filtering client-side. The GET
    // handler includes the `merchant` relation (merchantName + logoUrl) plus
    // `notes`, `packages` and `hasExchange`, so each card renders fully.
    // Normalize both the legacy array format and the current { data, meta }
    // response shape returned by GET /api/orders.
    fetch(`/api/orders?ids=${encodeURIComponent(ids.join(","))}`)
      .then((res) => res.json())
      .then((result) => {
        const filtered: Order[] = Array.isArray(result)
          ? result
          : (result.data ?? []);
        setOrders(filtered);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, [searchParams]);

  // ── Auto-handle: browser print (triggered by "Save & Print" in order entry) ──
  // Also re-opens the print dialog after the paper selector changes mode
  // (`print=1` is set by the switch handler), so the merchant sees the new
  // layout immediately.
  useEffect(() => {
    if (orders.length === 0) return;
    const shouldPrint =
      searchParams.get("auto") === "true" || searchParams.get("print") === "1";
    if (!shouldPrint) return;
    // Delay briefly so the QR data-URL <img>s finish rendering before the
    // print dialog opens.
    const timer = setTimeout(() => window.print(), 800);
    return () => clearTimeout(timer);
  }, [orders, searchParams]);

  // ── Auto-handle: PDF generation ──
  // label mode: one 6×4in landscape page per waybill (unchanged).
  // a5 mode: one A5 portrait page per pair, two scaled waybills per page,
  // matching the browser print layout.
  useEffect(() => {
    if (orders.length > 0 && searchParams.get("pdf") === "true") {
      import("html2pdf.js").then(async (html2pdf) => {
        const element = document.getElementById("print-container");
        if (!element) return;

        // Grab the exact waybill cards (skip the on-screen spacing/toolbar).
        const cards = Array.from(
          element.querySelectorAll<HTMLElement>(".waybill-label"),
        );
        if (cards.length === 0) return;

        // The html2pdf.js bundle is CJS — the callable factory is exposed on
        // the `default` property of the dynamic-import module namespace.
        const jsPDF = (await import("jspdf")).jsPDF;
        const isA5 = paper === "a5";
        const doc = new jsPDF({
          orientation: isA5 ? "portrait" : "landscape",
          unit: "in",
          format: isA5 ? "a5" : [6, 4],
          compress: true,
        });

        // A5 placement: mirrors the @page CSS above — page margins, the first
        // card at the top, the gap, then the second card.
        const imgW = isA5 ? A5_PAPER.contentWidthIn : 6;
        const imgH = isA5 ? A5_PAPER.contentHeightIn : 4;
        const marginX = isA5
          ? (A5_PAPER.pageWidthIn - imgW) / 2
          : 0;
        const rowY = isA5
          ? [
              A5_PAPER.pageMarginIn,
              A5_PAPER.pageMarginIn + imgH + A5_PAPER.gapIn,
            ]
          : [0, 0];

        for (let i = 0; i < cards.length; i++) {
          const slot = cards[i];
          // A5 mode nests the unscaled 6×4 card inside a transform:scale(0.9)
          // wrapper within a 5.4×3.6in overflow:hidden slot. html2canvas
          // ignores the CSS transform when rasterizing, so capturing the slot
          // directly clips the RIGHT 0.6in and BOTTOM 0.4in of the card —
          // exactly the cut-off package row / footer seen in the PDF.
          // Neutralize the transform + clip for the capture (the PDF placement
          // below already scales the image into the A5 slot), then restore.
          const wrap = slot.firstElementChild as HTMLElement | null;
          const prevSlotOverflow = slot.style.overflow;
          const prevWrapTransform = wrap ? wrap.style.transform : "";
          const target: HTMLElement =
            isA5 && wrap ? wrap : slot;
          if (isA5 && wrap) {
            slot.style.overflow = "visible";
            wrap.style.transform = "none";
          }

          let canvas: HTMLCanvasElement;
          try {
            // toCanvas() resolves to the rendered <canvas> at runtime; the
            // library types it as the worker chain, hence the cast.
            canvas = (await html2pdf.default()
              .set({
                margin: 0,
                image: { type: "jpeg" },
                html2canvas: {
                  scale: 2,
                  useCORS: true,
                  backgroundColor: "#ffffff",
                  logging: false,
                },
              })
              .from(target)
              .toCanvas()) as unknown as HTMLCanvasElement;
          } finally {
            if (isA5 && wrap) {
              slot.style.overflow = prevSlotOverflow;
              wrap.style.transform = prevWrapTransform;
            }
          }

          const imgData = canvas.toDataURL("image/jpeg", 0.95);
          if (isA5) {
            const slot = i % 2;
            if (i > 0 && slot === 0) doc.addPage("a5", "portrait");
            doc.addImage(imgData, "JPEG", marginX, rowY[slot], imgW, imgH);
          } else {
            if (i > 0) doc.addPage([6, 4], "landscape");
            doc.addImage(imgData, "JPEG", 0, 0, 6, 4);
          }
        }

        doc.save("Waybills.pdf");
        window.close();
      }).catch((err) => {
        console.error("[orders/print] PDF generation failed:", err);
      });
    }
  }, [orders, searchParams, paper]);

  if (loading) {
    return <div className="bg-white text-black p-8">Loading orders...</div>;
  }

  if (orders.length === 0) {
    return <div className="bg-white text-black p-8">No orders selected.</div>;
  }

  // Screen container width mirrors the paper so the preview matches the print.
  const containerWidth =
    paper === "a5" ? `${A5_PAPER.pageWidthIn}in` : "6in";

  return (
    <>
      <style
        dangerouslySetInnerHTML={{
          __html: `
        /* ── Label mode: 6×4 inch thermal label — exact page size, no browser margins. ── */
        @page { size: 6in 4in; margin: 0; }
        .print-toolbar { display: flex; gap: 8px; align-items: center; margin-bottom: 16px; font-size: 14px; }
        .print-toolbar button { padding: 6px 14px; border: 1px solid #000; background: #fff; cursor: pointer; border-radius: 6px; }
        .print-toolbar button.active { background: #000; color: #fff; }

        @media print {
          html, body {
            background: #fff !important;
            margin: 0 !important;
            padding: 0 !important;
            width: 6in;
            height: auto;
          }
          body * { visibility: hidden; }
          #print-container, #print-container * { visibility: visible; }
          /* Preserve the colored accents (orange/blue header bar, gray
             dividers, filled checkboxes) — browsers drop backgrounds by
             default unless color adjust is forced. */
          #print-container, #print-container * {
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          #print-container {
            position: absolute;
            left: 0;
            top: 0;
            width: 6in;
          }
          /* Toolbar is screen-only in every mode. */
          .no-print { display: none !important; }
          .waybill-label {
            width: 6in !important;
            height: 4in !important;
            margin: 0 !important;
            box-shadow: none !important;
            page-break-after: always;
            page-break-inside: avoid;
          }
          .waybill-label:last-child { page-break-after: auto; }
        }
      `,
        }}
      />
      {paper === "a5" && (
        <style
          dangerouslySetInnerHTML={{
            __html: `
        /* ── A5 mode: exactly 2 scaled waybills per A5 portrait sheet. ──
           Each .waybill-label is a fixed-size box (contentWidth × contentHeight)
           with the unmodified 6×4 card scaled down inside it, so the design is
           identical to label mode — just smaller and packed tightly. */
        @page { size: A5 portrait; margin: ${A5_PAPER.pageMarginIn}in; }

        @media print {
          html, body {
            background: #fff !important;
            margin: 0 !important;
            padding: 0 !important;
            width: ${A5_PAPER.pageWidthIn}in;
            height: auto;
          }
          body * { visibility: hidden; }
          #print-container, #print-container * { visibility: visible; }
          #print-container, #print-container * {
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          #print-container {
            position: absolute;
            left: 0;
            top: 0;
            width: ${A5_PAPER.pageWidthIn}in;
            /* Drop the on-screen preview padding so the pair is positioned
               exactly by the @page margins above. */
            padding: 0 !important;
            display: flex;
            flex-direction: column;
            align-items: center;
          }
          .no-print { display: none !important; }
          .waybill-label {
            position: relative;
            width: ${A5_PAPER.contentWidthIn}in !important;
            height: ${A5_PAPER.contentHeightIn}in !important;
            margin: 0 0 ${A5_PAPER.gapIn}in !important;
            box-shadow: none !important;
            page-break-inside: avoid;
            overflow: hidden;
            /* Undo the label-mode rule that forces a break after EVERY
               waybill — in A5 mode pairs must share one sheet. */
            page-break-after: auto !important;
            break-after: auto !important;
          }
          /* Deterministic 2-per-sheet pagination: the card handler tags the
             second card of each pair with .pair-end, so exactly two waybills
             land on every sheet no matter which margins the printer applies. */
          .waybill-label.pair-end {
            page-break-after: always !important;
            break-after: page !important;
          }
          /* Don't emit a trailing blank sheet when the batch ends on a pair. */
          .waybill-label.pair-end:last-child {
            page-break-after: auto !important;
            break-after: auto !important;
          }
        }
      `,
          }}
        />
      )}
      <div
        id="print-container"
        className="bg-white text-black"
        style={{
          width: containerWidth,
          margin: "0 auto",
          padding: "16px",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          boxSizing: "border-box",
        }}
      >
        <div className="print-toolbar no-print">
          <span>Paper:</span>
          <button
            type="button"
            className={paper === "label" ? "active" : ""}
            onClick={() => switchPaper("label")}
          >
            6×4 label
          </button>
          <button
            type="button"
            className={paper === "a5" ? "active" : ""}
            onClick={() => switchPaper("a5")}
          >
            A5 (2 per page)
          </button>
          {paper === "a5" && (
            // The page already packs two waybills per sheet and uses the full
            // sheet, so the dialog settings matter — tell the merchant exactly
            // what to pick.
            <span style={{ color: "#666" }}>
              In the print dialog, set: Paper&nbsp;size = <b>A5</b> ·
              Pages&nbsp;per&nbsp;sheet = <b>1</b> · Margins = <b>None</b> ·
              Scale = <b>100%</b> — this page already puts 2 waybills on every
              A5 sheet and sizes them to fill it.
            </span>
          )}
        </div>
        {orders.map((o, i) => (
          <div
            key={o.id}
            // .pair-end marks the second card of each A5 pair (see the print
            // CSS above) — label mode never uses the class.
            className={`waybill-label${paper === "a5" && i % 2 === 1 ? " pair-end" : ""}`}
            style={
              paper === "a5"
                ? {
                    // Fixed box; the unscaled 6×4 card sits inside it, scaled
                    // from the top-left corner. Inline styles (not print CSS)
                    // so the on-screen preview matches the printed sheet too.
                    position: "relative",
                    width: `${A5_PAPER.contentWidthIn}in`,
                    height: `${A5_PAPER.contentHeightIn}in`,
                    overflow: "hidden",
                    marginBottom: `${A5_PAPER.gapIn}in`,
                    boxShadow: "none",
                  }
                : {
                    // Label mode: give the slot the exact 6×4in page size on
                    // screen too, so the height:100% card fills it exactly
                    // (the @media print rule above already forces this).
                    width: "6in",
                    height: "4in",
                    boxSizing: "border-box",
                    overflow: "hidden",
                    marginBottom: "16px",
                    boxShadow: "0 2px 10px rgba(0,0,0,0.35)",
                  }
            }
          >
            <div
              style={
                paper === "a5"
                  ? {
                      // The scaled wrapper keeps the unscaled 6×4 footprint
                      // so the height:100% card fills 4in exactly, then the
                      // 0.9 scale shrinks it into the 5.4×3.6in A5 slot.
                      width: "6in",
                      height: "4in",
                      boxSizing: "border-box",
                      transform: `scale(${A5_PAPER.scale})`,
                      transformOrigin: "top left",
                    }
                  : {
                      // Label mode: the wrapper MUST have an explicit height,
                      // otherwise the card's height:100% resolves against an
                      // auto-height block (= content height). A content-taller
                      // card then overflowed the 6×4 slot and the slot's
                      // overflow:hidden clipped the bottom black border.
                      width: "100%",
                      height: "100%",
                      boxSizing: "border-box",
                    }
              }
            >
              <WaybillCard order={o} printedAt={printedAt} />
            </div>
          </div>
        ))}
      </div>
    </>
  );
}
