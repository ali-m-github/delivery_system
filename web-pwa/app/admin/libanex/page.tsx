"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import PermissionGuard from "@/components/PermissionGuard";

interface SellerRow {
  sellerId: string;
  businessName: string;
  telNumber: string;
  linkedOrders: number;
}

interface OrderRow {
  order_id: string;
  date_rcvd: string | null;
  customer: string | null;
  tel_number: string | null;
  amount: string | null;
  location: string | null;
  fin_status: string | null;
  alreadyLinked: boolean;
  existsInPwa: boolean;
}

interface ImportSummary {
  sellerId: string;
  fetched: number;
  created: number;
  adopted: number;
  skipped: number;
  warnings: string[];
}

// One of OUR merchants, for assigning imported orders to a seller
// (same shape as GET /api/admin/merchants/list).
interface MerchantOption {
  id: string;
  numericId: number;
  name: string;
}

interface SyncResult {
  sellerId: string;
  historyRows: number;
  ordersUpdated: number;
  ordersDriverProtected: number;
  warnings: string[];
}

interface PwaOrderRow {
  id: string;
  orderId: string;
  customerName: string;
  customerPhone: string;
  amountUsd: number;
  amountLbp: number;
  location: string;
  financialStatus: string;
  zoneName: string;
  merchantId: string | null;
  merchantName: string | null;
  createdAt: string;
}

interface ExportSummary {
  sellerId: string;
  requested: number;
  exported: number;
  skipped: number;
  warnings: string[];
}

// Mirrors the codes accepted by the Libanex create_order endpoint.
const LX_LOCATIONS: { code: string; label: string }[] = [
  { code: "W", label: "W — Warehouse" },
  { code: "WH", label: "WH — Warehouse hold" },
  { code: "W9", label: "W9 — Warehouse 9" },
  { code: "OP", label: "OP — Overdue / problem" },
  { code: "CP", label: "CP — CP" },
  { code: "CP1", label: "CP1 — CP1" },
  { code: "Dr", label: "Dr — With driver" },
  { code: "DrD", label: "DrD — Driver delivering" },
  { code: "DrR", label: "DrR — Driver returning" },
  { code: "Tr", label: "Tr — In transit" },
  { code: "De", label: "De — Delivered" },
  { code: "Re", label: "Re — Returned" },
  { code: "Ba", label: "Ba — Back to seller" },
  { code: "Rc", label: "Rc — Received back" },
];

const LX_FIN_CODES = [
  "DC", "DP", "PS", "RD", "RM", "RS", "RW", "UD",
  "UP", "UR", "WC", "WD", "WO", "XD", "XS", "XW",
];

function parseOrderSearchTokens(query: string): string[] {
  return query
    .split(",")
    .flatMap((part) => part.split("\n"))
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
}

function matchesOrderSearchTokens(
  tokens: string[],
  orderId: string | null | undefined,
  customerName: string | null | undefined,
  customerPhone: string | null | undefined,
): boolean {
  if (tokens.length === 0) return true;
  const id = (orderId || "").toLowerCase();
  const name = (customerName || "").toLowerCase();
  const phone = customerPhone || "";
  const phoneDigits = phone.replace(/\D/g, "");
  return tokens.some((token) => {
    if (id.includes(token) || name.includes(token) || phone.includes(token)) {
      return true;
    }
    const digits = token.replace(/\D/g, "");
    return digits.length > 0 && phoneDigits.includes(digits);
  });
}

export default function LibanexAdminPage() {
  const [query, setQuery] = useState("");
  const [sellers, setSellers] = useState<SellerRow[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [importResult, setImportResult] = useState<ImportSummary | null>(null);

  // Order picker state (per selected seller)
  const [previewSeller, setPreviewSeller] = useState<SellerRow | null>(null);
  const [previewRows, setPreviewRows] = useState<OrderRow[]>([]);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [importingSelected, setImportingSelected] = useState(false);
  // Client-side date & search filters on the picker: orders that don't match
  // are hidden ("YYYY-MM-DD" or "" = no date filter).
  const [previewDate, setPreviewDate] = useState("");
  const [previewQuery, setPreviewQuery] = useState("");

  // Which of our merchants newly imported orders are assigned to ("" = none)
  const [merchantOptions, setMerchantOptions] = useState<MerchantOption[]>([]);
  const [importMerchantId, setImportMerchantId] = useState("");

  const [syncing, setSyncing] = useState(false);
  const [syncResults, setSyncResults] = useState<SyncResult[] | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);

  // Export (PWA → Libanex) state
  const [exportQuery, setExportQuery] = useState("");
  const [exportRows, setExportRows] = useState<PwaOrderRow[]>([]);
  const [exportLoading, setExportLoading] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportSelected, setExportSelected] = useState<Set<string>>(new Set());
  const [exportSellerId, setExportSellerId] = useState("");
  const [exportLocation, setExportLocation] = useState("W");
  const [exportFinStatus, setExportFinStatus] = useState("UD");
  const [exporting, setExporting] = useState(false);
  const [exportResult, setExportResult] = useState<ExportSummary | null>(null);

  // Export list filters + client-side pagination (API returns ALL matches)
  const [exportMerchantId, setExportMerchantId] = useState("");
  const [exportDate, setExportDate] = useState("");
  const [exportPage, setExportPage] = useState(1);
  const [exportPageSize, setExportPageSize] = useState(50);
  // True once the export list has been fetched at least once — background
  // re-fetches only kick in after the first load (or once filters are set).
  const [exportLoadedOnce, setExportLoadedOnce] = useState(false);
  // Cancels the in-flight export-list fetch so rapid filter changes don't
  // let a stale response overwrite a newer one.
  const exportAbortRef = useRef<AbortController | null>(null);

  // Instant client-side filtering of the already-loaded rows: every keystroke
  // or dropdown change narrows the visible list immediately, while a
  // debounced background re-fetch keeps the underlying data in sync.
  const filteredExportOrders = useMemo(() => {
    let rows = exportRows;
    if (exportMerchantId) {
      rows = rows.filter((row) => row.merchantId === exportMerchantId);
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(exportDate)) {
      const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Beirut" });
      rows = rows.filter(
        (row) => fmt.format(new Date(row.createdAt)) === exportDate,
      );
    }
    const tokens = parseOrderSearchTokens(exportQuery);
    if (tokens.length > 0) {
      rows = rows.filter((row) =>
        matchesOrderSearchTokens(
          tokens,
          row.orderId,
          row.customerName,
          row.customerPhone,
        ),
      );
    }
    return rows;
  }, [exportRows, exportMerchantId, exportDate, exportQuery]);

  // Derived pagination values over the client-side filtered export list.
  const exportTotalPages = Math.max(
    1,
    Math.ceil(filteredExportOrders.length / exportPageSize),
  );
  // Clamp so the view stays valid when a re-fetch shrinks the list.
  const exportCurrentPage = Math.min(Math.max(exportPage, 1), exportTotalPages);
  const exportStartIndex = (exportCurrentPage - 1) * exportPageSize;
  const paginatedExportOrders = filteredExportOrders.slice(
    exportStartIndex,
    exportStartIndex + exportPageSize,
  );

  const searchSellers = async () => {
    setSearching(true);
    setSearchError(null);
    try {
      const res = await fetch(
        `/api/admin/libanex/sellers?q=${encodeURIComponent(query)}`,
      );
      const data = await res.json();
      if (!res.ok) {
        setSearchError(data.error || "Seller lookup failed.");
        setSellers([]);
      } else {
        setSellers(data.sellers ?? []);
      }
    } catch (error) {
      setSearchError(String(error));
    } finally {
      setSearching(false);
    }
  };

  const openOrderPicker = async (seller: SellerRow) => {
    setPreviewSeller(seller);
    setPreviewRows([]);
    setPreviewError(null);
    setImportResult(null);
    setSelected(new Set());
    setPreviewDate("");
    setPreviewQuery("");
    setPreviewLoading(true);
    try {
      const res = await fetch(
        `/api/admin/libanex/orders?sellerId=${encodeURIComponent(seller.sellerId)}`,
      );
      const data = await res.json();
      if (!res.ok) {
        setPreviewError(data.error || "Order lookup failed.");
      } else {
        const rows: OrderRow[] = data.orders ?? [];
        setPreviewRows(rows);
        // Nothing is selected automatically — orders are only imported if the
        // admin explicitly checks them (or uses "Select all" on purpose).
        setSelected(new Set());
        setImportMerchantId("");
        loadMerchantOptions();
      }
    } catch (error) {
      setPreviewError(String(error));
    } finally {
      setPreviewLoading(false);
    }
  };

  const loadMerchantOptions = async () => {
    if (merchantOptions.length > 0) return; // load once per page visit
    try {
      const res = await fetch("/api/admin/merchants/list");
      if (res.ok) {
        setMerchantOptions((await res.json()) as MerchantOption[]);
      }
    } catch {
      // Dropdown stays empty; imports without a seller still work.
    }
  };

  // The export "Jett seller" filter needs the merchant list too — load it on
  // mount instead of waiting for the import picker to open.
  useEffect(() => {
    loadMerchantOptions();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Changing the page size always goes back to page 1.
  useEffect(() => {
    setExportPage(1);
  }, [exportPageSize]);

  // Any filter change (seller, date, search text) goes back to page 1.
  useEffect(() => {
    setExportPage(1);
  }, [exportMerchantId, exportDate, exportQuery]);

  // Seller / date changes refresh the server list right away (the memoized
  // client-side filter already narrows the shown rows instantly).
  useEffect(() => {
    if (exportLoadedOnce || exportMerchantId || exportDate) {
      searchExportableOrders({
        merchantId: exportMerchantId,
        date: exportDate,
        search: exportQuery,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exportMerchantId, exportDate]);

  // Search text changes refresh the server list with a 350ms debounce so we
  // don't hammer the API on every keystroke.
  useEffect(() => {
    if (exportLoadedOnce || exportQuery.trim().length > 0) {
      const t = setTimeout(() => {
        searchExportableOrders({
          merchantId: exportMerchantId,
          date: exportDate,
          search: exportQuery,
        });
      }, 350);
      return () => clearTimeout(t);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exportQuery]);

  // Rows currently visible in the picker after the date and search filters.
  const filteredPreviewRows = useMemo(() => {
    let rows = previewRows;
    if (previewDate) {
      // Libanex date_rcvd is "YYYY-MM-DD HH:MM:SS" (server local time), so only
      // the leading date part matters for the filter.
      rows = rows.filter((r) =>
        (r.date_rcvd ?? "").trim().startsWith(previewDate),
      );
    }
    const tokens = parseOrderSearchTokens(previewQuery);
    if (tokens.length > 0) {
      rows = rows.filter((r) =>
        matchesOrderSearchTokens(tokens, r.order_id, r.customer, r.tel_number),
      );
    }
    return rows;
  }, [previewRows, previewDate, previewQuery]);

  // Keep the selection honest: when a filter hides a previously selected row,
  // drop it so "Import selected" can never import a row the admin cannot see.
  const prunePreviewSelection = (date: string, searchQuery: string) => {
    const tokens = parseOrderSearchTokens(searchQuery);
    if (!date && tokens.length === 0) return;
    setSelected((prev) => {
      if (prev.size === 0) return prev;
      const next = new Set<string>();
      for (const id of prev) {
        const row = previewRows.find((r) => r.order_id === id);
        if (!row) continue;
        if (date && !(row.date_rcvd ?? "").trim().startsWith(date)) continue;
        if (
          tokens.length > 0 &&
          !matchesOrderSearchTokens(
            tokens,
            row.order_id,
            row.customer,
            row.tel_number,
          )
        ) {
          continue;
        }
        next.add(id);
      }
      return next.size === prev.size ? prev : next;
    });
  };

  const handlePreviewDateChange = (date: string) => {
    setPreviewDate(date);
    prunePreviewSelection(date, previewQuery);
  };

  const handlePreviewQueryChange = (value: string) => {
    setPreviewQuery(value);
    prunePreviewSelection(previewDate, value);
  };

  const toggleRow = (orderId: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(orderId)) next.delete(orderId);
      else next.add(orderId);
      return next;
    });
  };

  const toggleAll = () => {
    const selectable = filteredPreviewRows.filter((r) => !r.alreadyLinked);
    if (selectable.every((r) => selected.has(r.order_id))) {
      setSelected(new Set());
    } else {
      setSelected(new Set(selectable.map((r) => r.order_id)));
    }
  };

  const importSelected = async () => {
    if (!previewSeller) return;
    const orderIds = Array.from(selected);
    if (orderIds.length === 0) {
      alert("Select at least one order to import.");
      return;
    }
    const chosenMerchant = merchantOptions.find((m) => m.id === importMerchantId);
    if (
      !confirm(
        `Import ${orderIds.length} selected order(s) from seller ${previewSeller.sellerId}` +
          (chosenMerchant
            ? ` and assign the new ones to seller #${chosenMerchant.numericId} — ${chosenMerchant.name}`
            : "") +
          `? Orders already on this site will be linked, not duplicated.`,
      )
    )
      return;
    setImportingSelected(true);
    setImportResult(null);
    try {
      const res = await fetch("/api/admin/libanex/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sellerId: previewSeller.sellerId,
          orderIds,
          merchantId: importMerchantId || undefined,
        }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setImportResult(data.summary);
        await openOrderPicker(previewSeller); // refresh picker flags
        await searchSellers(); // refresh linked counts
      } else {
        alert(data.error || "Import failed.");
      }
    } catch (error) {
      alert(String(error));
    } finally {
      setImportingSelected(false);
    }
  };

  const searchExportableOrders = async (overrides?: {
    search?: string;
    merchantId?: string;
    date?: string;
  }) => {
    // Explicit overrides avoid stale React-state closures when this runs from
    // the debounced/immediate effects below.
    const search = overrides?.search ?? exportQuery;
    const merchantId = overrides?.merchantId ?? exportMerchantId;
    const date = overrides?.date ?? exportDate;
    // Cancel any in-flight request so a stale response can't overwrite the
    // results of a newer filter change.
    exportAbortRef.current?.abort();
    const controller = new AbortController();
    exportAbortRef.current = controller;
    setExportLoading(true);
    setExportError(null);
    try {
      const params = new URLSearchParams();
      if (search.trim()) params.set("search", search.trim());
      if (merchantId) params.set("merchantId", merchantId);
      if (date) params.set("date", date);
      const res = await fetch(
        `/api/admin/libanex/pwa-orders?${params.toString()}`,
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      const data = await res.json();
      if (!res.ok) {
        setExportError(data.error || "Order lookup failed.");
        setExportRows([]);
        setExportSelected(new Set());
      } else {
        const rows: PwaOrderRow[] = data.orders ?? [];
        setExportRows(rows);
        // Nothing is selected automatically — use the header checkbox for the
        // current page, or "Select all N orders" for every match.
        setExportSelected(new Set());
        setExportLoadedOnce(true);
        setExportPage(1);
      }
    } catch (error) {
      if ((error as { name?: string })?.name === "AbortError") return;
      setExportError(String(error));
    } finally {
      if (exportAbortRef.current === controller) {
        setExportLoading(false);
        exportAbortRef.current = null;
      }
    }
  };

  const toggleExportRow = (id: string) => {
    setExportSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // Header checkbox: toggle selection for the orders on the CURRENT page.
  const toggleExportPage = () => {
    const pageIds = paginatedExportOrders.map((r) => r.id);
    setExportSelected((prev) => {
      const next = new Set(prev);
      const allSelected = pageIds.every((id) => next.has(id));
      for (const id of pageIds) {
        if (allSelected) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  };

  // One click selects every matching order across all pages.
  const selectAllExportOrders = () => {
    setExportSelected(new Set(filteredExportOrders.map((r) => r.id)));
  };

  const exportSelectedOrders = async () => {
    const orderIds = Array.from(exportSelected);
    if (!exportSellerId.trim()) {
      alert("Enter the Libanex seller ID to export the orders under.");
      return;
    }
    if (orderIds.length === 0) {
      alert("Select at least one order to export.");
      return;
    }
    if (
      !confirm(
        `Export ${orderIds.length} order(s) to Libanex under seller ${exportSellerId.trim()} with initial status ${exportLocation}/${exportFinStatus}? They will be assigned to driver D999 (Libanex) and their status will follow Libanex from now on.`,
      )
    )
      return;
    setExporting(true);
    setExportResult(null);
    try {
      const res = await fetch("/api/admin/libanex/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderIds,
          sellerId: exportSellerId.trim(),
          location: exportLocation,
          finStatus: exportFinStatus,
        }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setExportResult(data.summary);
        await searchExportableOrders(); // refresh list (exported orders disappear)
      } else {
        alert(data.error || "Export failed.");
      }
    } catch (error) {
      alert(String(error));
    } finally {
      setExporting(false);
    }
  };

  const handleSyncNow = async () => {
    setSyncing(true);
    setSyncError(null);
    setSyncResults(null);
    try {
      const res = await fetch("/api/admin/libanex/sync", { method: "POST" });
      const data = await res.json();
      if (res.ok && data.success) {
        setSyncResults(data.results ?? []);
      } else {
        setSyncError(data.error || "Sync failed.");
      }
    } catch (error) {
      setSyncError(String(error));
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="p-6 max-w-4xl mx-auto text-gray-100">
      <h1 className="text-2xl font-bold mb-2">Libanex Sync</h1>
      <p className="text-gray-400 mb-6 text-sm">
        Import orders from Libanex by seller, then keep their status and history
        updated automatically every 30 minutes. Imported orders are assigned to
        driver <span className="font-mono">D999 (Libanex)</span>; if you
        reassign an order to another driver, the sync will not touch its driver
        again.
      </p>

      {/* ── Seller picker / import ── */}
      <div className="bg-slate-900 border border-gray-800 rounded-xl p-6 mb-8">
        <h2 className="text-lg font-semibold mb-4">Import a seller's orders</h2>
        <div className="flex gap-2 mb-4">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && searchSellers()}
            placeholder="Search seller by name, phone or id…"
            className="flex-1 bg-slate-800 border border-gray-700 rounded-lg px-3 py-2 text-gray-100"
          />
          <button
            onClick={searchSellers}
            disabled={searching}
            className="bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded-lg px-4 py-2"
          >
            {searching ? "Searching…" : "Search"}
          </button>
        </div>
        {searchError && (
          <p className="text-red-400 text-sm mb-3">{searchError}</p>
        )}

        {sellers.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-gray-400 border-b border-gray-700">
                  <th className="py-2 pr-4">Seller ID</th>
                  <th className="py-2 pr-4">Business</th>
                  <th className="py-2 pr-4">Phone</th>
                  <th className="py-2 pr-4">Already linked</th>
                  <th className="py-2"></th>
                </tr>
              </thead>
              <tbody>
                {sellers.map((s) => (
                  <tr key={s.sellerId} className="border-b border-gray-800">
                    <td className="py-2 pr-4 font-mono">{s.sellerId}</td>
                    <td className="py-2 pr-4">{s.businessName || "—"}</td>
                    <td className="py-2 pr-4">{s.telNumber || "—"}</td>
                    <td className="py-2 pr-4">{s.linkedOrders}</td>
                    <td className="py-2 text-right">
                      <button
                        onClick={() => openOrderPicker(s)}
                        className="bg-emerald-600 hover:bg-emerald-500 rounded-lg px-3 py-1.5"
                      >
                        Select orders…
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {sellers.length === 0 && !searching && !searchError && (
          <p className="text-gray-500 text-sm">
            Search for a Libanex seller to see the Import button.
          </p>
        )}

        {/* ── Order picker for the chosen seller ── */}
        {previewSeller && (
          <div className="mt-6 bg-slate-800 border border-gray-700 rounded-lg p-4">
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-semibold">
                Orders for seller{" "}
                <span className="font-mono">{previewSeller.sellerId}</span>
                {previewSeller.businessName && (
                  <span className="text-gray-400 font-normal">
                    {" "}
                    — {previewSeller.businessName}
                  </span>
                )}
              </h3>
              <button
                onClick={() => setPreviewSeller(null)}
                className="text-gray-400 hover:text-white text-sm"
              >
                Close
              </button>
            </div>

            {previewLoading && <p className="text-gray-400 text-sm">Loading orders…</p>}
            {previewError && <p className="text-red-400 text-sm">{previewError}</p>}

            {!previewLoading && !previewError && (
              <>
                <div className="flex gap-2 mb-3">
                  <input
                    value={previewQuery}
                    onChange={(e) => handlePreviewQueryChange(e.target.value)}
                    placeholder="Search order IDs (comma-separated), customer, or phone..."
                    className="flex-1 bg-slate-700 border border-gray-600 rounded-lg px-3 py-1.5 text-sm text-gray-100"
                  />
                  {previewQuery && (
                    <button
                      onClick={() => handlePreviewQueryChange("")}
                      className="bg-slate-700 hover:bg-slate-600 border border-gray-600 rounded-lg px-3 py-1.5 text-sm text-gray-300"
                    >
                      Clear
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mb-3">
                  <div className="flex items-center gap-2 flex-wrap">
                    <button
                      onClick={toggleAll}
                      className="whitespace-nowrap bg-slate-700 hover:bg-slate-600 rounded-lg px-3 py-1.5 text-sm"
                    >
                      Select / deselect all
                    </button>
                    <label className="flex items-center gap-2 text-sm text-gray-400 whitespace-nowrap">
                      Received date:
                      <input
                        type="date"
                        value={previewDate}
                        onChange={(e) => handlePreviewDateChange(e.target.value)}
                        className="bg-slate-700 border border-gray-600 rounded-lg px-2 py-1.5 text-sm"
                      />
                      {previewDate && (
                        <button
                          onClick={() => handlePreviewDateChange("")}
                          className="text-gray-400 hover:text-white text-xs underline"
                        >
                          clear
                        </button>
                      )}
                    </label>
                  </div>
                  <span className="text-sm text-gray-400 whitespace-nowrap">
                    {selected.size} of{" "}
                    {filteredPreviewRows.filter((r) => !r.alreadyLinked).length}{" "}
                    importable order(s) selected
                  </span>
                  <div className="flex items-center gap-3 ml-auto">
                    <label className="flex items-center gap-2 text-sm text-gray-400 whitespace-nowrap">
                      Assign to seller:
                      <select
                        value={importMerchantId}
                        onChange={(e) => setImportMerchantId(e.target.value)}
                        className="bg-slate-700 border border-gray-600 rounded-lg px-2 py-1.5 text-sm max-w-[220px]"
                      >
                        <option value="">— No seller —</option>
                        {merchantOptions.map((m) => (
                          <option key={m.id} value={m.id}>
                            #{m.numericId} — {m.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button
                      onClick={importSelected}
                      disabled={importingSelected || selected.size === 0}
                      className="whitespace-nowrap bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 rounded-lg px-4 py-1.5"
                    >
                      {importingSelected
                        ? "Importing…"
                        : `Import selected (${selected.size})`}
                    </button>
                  </div>
                </div>

                {previewRows.length === 0 && (
                  <p className="text-gray-500 text-sm">
                    This seller has no orders on Libanex.
                  </p>
                )}
                {previewRows.length > 0 && filteredPreviewRows.length === 0 && (
                  <p className="text-gray-500 text-sm">
                    {previewDate && !previewQuery.trim()
                      ? `No orders received on ${previewDate}. `
                      : "No orders match your search. "}
                    <button
                      onClick={() => {
                        handlePreviewDateChange("");
                        handlePreviewQueryChange("");
                      }}
                      className="text-indigo-400 hover:text-indigo-300 underline"
                    >
                      Clear filters
                    </button>{" "}
                    to see all {previewRows.length} order(s).
                  </p>
                )}
                {filteredPreviewRows.length > 0 && (
                  <div className="overflow-x-auto max-h-[420px] overflow-y-auto">
                    <table className="w-full text-sm">
                      <thead className="sticky top-0 bg-slate-800">
                        <tr className="text-left text-gray-400 border-b border-gray-700">
                          <th className="py-2 pr-3"></th>
                          <th className="py-2 pr-4">Order</th>
                          <th className="py-2 pr-4">Date</th>
                          <th className="py-2 pr-4">Customer</th>
                          <th className="py-2 pr-4">Phone</th>
                          <th className="py-2 pr-4">USD</th>
                          <th className="py-2 pr-4">Status</th>
                          <th className="py-2">Local</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredPreviewRows.map((r) => (
                          <tr
                            key={r.order_id}
                            className="border-b border-gray-700/60"
                          >
                            <td className="py-1.5 pr-3">
                              <input
                                type="checkbox"
                                disabled={r.alreadyLinked}
                                checked={selected.has(r.order_id)}
                                onChange={() => toggleRow(r.order_id)}
                              />
                            </td>
                            <td className="py-1.5 pr-4 font-mono">
                              {r.order_id}
                            </td>
                            <td className="py-1.5 pr-4 whitespace-nowrap text-gray-400">
                              {r.date_rcvd || "—"}
                            </td>
                            <td className="py-1.5 pr-4">{r.customer || "—"}</td>
                            <td className="py-1.5 pr-4">{r.tel_number || "—"}</td>
                            <td className="py-1.5 pr-4">{r.amount ?? "—"}</td>
                            <td className="py-1.5 pr-4 font-mono text-gray-400">
                              {r.location ?? "—"}/{r.fin_status ?? "—"}
                            </td>
                            <td className="py-1.5">
                              {r.alreadyLinked ? (
                                <span className="text-emerald-400">imported</span>
                              ) : r.existsInPwa ? (
                                <span className="text-amber-400">
                                  already on this site (will link)
                                </span>
                              ) : (
                                <span className="text-gray-500">new</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {importResult && (
          <div className="mt-4 bg-slate-800 border border-gray-700 rounded-lg p-4 text-sm">
            <p className="font-semibold text-emerald-400 mb-1">
              Import finished for seller {importResult.sellerId}
            </p>
            <p>
              Fetched {importResult.fetched} · Created {importResult.created} ·
              Linked existing {importResult.adopted} · Skipped (already
              imported) {importResult.skipped}
            </p>
            {importResult.warnings.length > 0 && (
              <details className="mt-2">
                <summary className="cursor-pointer text-amber-400">
                  {importResult.warnings.length} warning(s)
                </summary>
                <ul className="mt-1 list-disc list-inside text-gray-400">
                  {importResult.warnings.slice(0, 50).map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}
      </div>

      {/* ── Export to Libanex ── */}
      <PermissionGuard requires="MANAGE_ORDERS">
        <div className="bg-slate-900 border border-gray-800 rounded-xl p-6 mb-8">
          <h2 className="text-lg font-semibold mb-2">Export orders to Libanex</h2>
          <p className="text-gray-400 text-sm mb-4">
            Hand orders over to Libanex: they are created on Libanex under the
            seller ID you choose, assigned to driver{" "}
            <span className="font-mono">D999 (Libanex)</span> here, and from
            then on their status follows Libanex automatically (the same 30-minute
            sync keeps both sides in lockstep). Orders that already came from
            Libanex are never listed here.
          </p>

          <div className="flex flex-wrap gap-2 mb-4">
            <input
              value={exportSellerId}
              onChange={(e) => setExportSellerId(e.target.value)}
              placeholder="Libanex seller ID (e.g. 1176)"
              className="bg-slate-800 border border-gray-700 rounded-lg px-3 py-2 text-gray-100 w-56"
            />
            <select
              value={exportLocation}
              onChange={(e) => setExportLocation(e.target.value)}
              className="bg-slate-800 border border-gray-700 rounded-lg px-3 py-2 text-gray-100"
              title="Initial Libanex location"
            >
              {LX_LOCATIONS.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.label}
                </option>
              ))}
            </select>
            <select
              value={exportFinStatus}
              onChange={(e) => setExportFinStatus(e.target.value)}
              className="bg-slate-800 border border-gray-700 rounded-lg px-3 py-2 text-gray-100"
              title="Initial Libanex fin status"
            >
              {LX_FIN_CODES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap gap-2 mb-2">
            <select
              value={exportMerchantId}
              onChange={(e) => setExportMerchantId(e.target.value)}
              className="bg-slate-800 border border-gray-700 rounded-lg px-3 py-2 text-gray-100"
              title="Filter by Jett seller (merchant)"
            >
              <option value="">All sellers</option>
              {merchantOptions.map((m) => (
                <option key={m.id} value={m.id}>
                  #{m.numericId} — {m.name}
                </option>
              ))}
            </select>
            <div className="flex items-center gap-1">
              <input
                type="date"
                value={exportDate}
                onChange={(e) => setExportDate(e.target.value)}
                className="bg-slate-800 border border-gray-700 rounded-lg px-3 py-2 text-gray-100"
                title="Filter by date entered (Beirut time)"
              />
              {exportDate && (
                <button
                  onClick={() => setExportDate("")}
                  className="text-gray-400 hover:text-white px-1"
                  title="Clear date filter"
                >
                  ✕
                </button>
              )}
            </div>
          </div>

          <div className="flex gap-2 mb-4">
            <input
              value={exportQuery}
              onChange={(e) => setExportQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && searchExportableOrders()}
              placeholder="Search order IDs (comma-separated), customer, or phone..."
              className="flex-1 bg-slate-800 border border-gray-700 rounded-lg px-3 py-2 text-gray-100"
            />
            <button
              onClick={() => searchExportableOrders()}
              disabled={exportLoading}
              className="bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded-lg px-4 py-2"
            >
              {exportLoading ? "Searching…" : "List exportable orders"}
            </button>
          </div>
          {exportError && <p className="text-red-400 text-sm mb-3">{exportError}</p>}

          {exportRows.length > 0 && (
            <>
              <div className="flex flex-wrap items-center gap-3 mb-3">
                <button
                  onClick={toggleExportPage}
                  className="bg-slate-700 hover:bg-slate-600 rounded-lg px-3 py-1.5 text-sm"
                >
                  Select / deselect page
                </button>
                {filteredExportOrders.length > paginatedExportOrders.length && (
                  <button
                    onClick={selectAllExportOrders}
                    className="bg-slate-700 hover:bg-slate-600 rounded-lg px-3 py-1.5 text-sm"
                  >
                    Select all {filteredExportOrders.length} orders
                  </button>
                )}
                <span className="text-sm text-gray-400">
                  {exportSelected.size} of {filteredExportOrders.length} order(s) selected
                </span>
                <button
                  onClick={exportSelectedOrders}
                  disabled={exporting || exportSelected.size === 0}
                  className="ml-auto bg-orange-600 hover:bg-orange-500 disabled:opacity-50 rounded-lg px-4 py-1.5"
                >
                  {exporting ? "Exporting…" : `Export selected (${exportSelected.size})`}
                </button>
              </div>

              <div className="overflow-x-auto max-h-[420px] overflow-y-auto">
                <table className="w-full text-sm">
                  <thead className="sticky top-0 bg-slate-900">
                    <tr className="text-left text-gray-400 border-b border-gray-700">
                      <th className="py-2 pr-3">
                        <input
                          type="checkbox"
                          title="Select / deselect this page"
                          checked={
                            paginatedExportOrders.length > 0 &&
                            paginatedExportOrders.every((r) =>
                              exportSelected.has(r.id),
                            )
                          }
                          onChange={toggleExportPage}
                        />
                      </th>
                      <th className="py-2 pr-4">Order</th>
                      <th className="py-2 pr-4">Seller</th>
                      <th className="py-2 pr-4">Date Entered</th>
                      <th className="py-2 pr-4">Customer</th>
                      <th className="py-2 pr-4">Phone</th>
                      <th className="py-2 pr-4">USD</th>
                      <th className="py-2 pr-4">Zone</th>
                      <th className="py-2">Current status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {paginatedExportOrders.map((r) => (
                      <tr key={r.id} className="border-b border-gray-700/60">
                        <td className="py-1.5 pr-3">
                          <input
                            type="checkbox"
                            checked={exportSelected.has(r.id)}
                            onChange={() => toggleExportRow(r.id)}
                          />
                        </td>
                        <td className="py-1.5 pr-4 font-mono">{r.orderId}</td>
                        <td className="py-1.5 pr-4">{r.merchantName || "—"}</td>
                        <td className="py-1.5 pr-4 whitespace-nowrap text-gray-400">
                          {new Date(r.createdAt).toLocaleDateString()}
                        </td>
                        <td className="py-1.5 pr-4">{r.customerName || "—"}</td>
                        <td className="py-1.5 pr-4">{r.customerPhone || "—"}</td>
                        <td className="py-1.5 pr-4">{r.amountUsd}</td>
                        <td className="py-1.5 pr-4">{r.zoneName || "—"}</td>
                        <td className="py-1.5 font-mono text-gray-400">
                          {r.location}/{r.financialStatus}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-wrap items-center gap-3 mt-3 text-sm">
                <span className="text-gray-400">
                  Showing {exportStartIndex + 1}–
                  {exportStartIndex + paginatedExportOrders.length} of{" "}
                  {filteredExportOrders.length} orders
                </span>
                <label className="flex items-center gap-2 text-gray-400">
                  Page size
                  <select
                    value={exportPageSize}
                    onChange={(e) => setExportPageSize(Number(e.target.value))}
                    className="bg-slate-800 border border-gray-700 rounded-lg px-2 py-1"
                  >
                    {[50, 100, 150, 200, 500].map((size) => (
                      <option key={size} value={size}>
                        {size}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="flex items-center gap-2 ml-auto">
                  <button
                    onClick={() => setExportPage(exportCurrentPage - 1)}
                    disabled={exportCurrentPage <= 1}
                    className="bg-slate-700 hover:bg-slate-600 disabled:opacity-50 rounded-lg px-3 py-1"
                  >
                    Prev
                  </button>
                  <span className="text-gray-400">
                    Page {exportCurrentPage} of {exportTotalPages}
                  </span>
                  <button
                    onClick={() => setExportPage(exportCurrentPage + 1)}
                    disabled={exportCurrentPage >= exportTotalPages}
                    className="bg-slate-700 hover:bg-slate-600 disabled:opacity-50 rounded-lg px-3 py-1"
                  >
                    Next
                  </button>
                </div>
              </div>
            </>
          )}

          {exportResult && (
            <div className="mt-4 bg-slate-800 border border-gray-700 rounded-lg p-4 text-sm">
              <p className="font-semibold text-emerald-400 mb-1">
                Export finished for seller {exportResult.sellerId}
              </p>
              <p>
                Requested {exportResult.requested} · Exported {exportResult.exported}{" "}
                · Skipped {exportResult.skipped}
              </p>
              {exportResult.warnings.length > 0 && (
                <details className="mt-2">
                  <summary className="cursor-pointer text-amber-400">
                    {exportResult.warnings.length} warning(s)
                  </summary>
                  <ul className="mt-1 list-disc list-inside text-gray-400">
                    {exportResult.warnings.slice(0, 50).map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          )}
        </div>
      </PermissionGuard>

      {/* ── Manual sync trigger ── */}
      <PermissionGuard requires="MANAGE_ORDERS">
        <div className="bg-slate-900 border border-gray-800 rounded-xl p-6">
          <h2 className="text-lg font-semibold mb-2">Sync now</h2>
          <p className="text-gray-400 text-sm mb-4">
            The server syncs automatically every 30 minutes. Use this button to
            pull Libanex history and status changes immediately.
          </p>
          <button
            onClick={handleSyncNow}
            disabled={syncing}
            className="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 rounded-lg px-4 py-2"
          >
            {syncing ? "Syncing…" : "Run sync now"}
          </button>
          {syncError && (
            <p className="text-red-400 text-sm mt-3">{syncError}</p>
          )}
          {syncResults && (
            <div className="mt-4 space-y-2 text-sm">
              {syncResults.length === 0 && (
                <p className="text-gray-500">
                  Nothing to sync — no Libanex orders are linked yet.
                </p>
              )}
              {syncResults.map((r) => (
                <div
                  key={r.sellerId}
                  className="bg-slate-800 border border-gray-700 rounded-lg p-3"
                >
                  <p>
                    Seller <span className="font-mono">{r.sellerId}</span>:{" "}
                    {r.historyRows} history event(s), {r.ordersUpdated} order(s)
                    updated
                    {r.ordersDriverProtected > 0 &&
                      ` (${r.ordersDriverProtected} kept your manual driver)`}
                  </p>
                  {r.warnings.length > 0 && (
                    <details className="mt-1">
                      <summary className="cursor-pointer text-amber-400">
                        {r.warnings.length} warning(s)
                      </summary>
                      <ul className="mt-1 list-disc list-inside text-gray-400">
                        {r.warnings.slice(0, 50).map((w, i) => (
                          <li key={i}>{w}</li>
                        ))}
                      </ul>
                    </details>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </PermissionGuard>
    </div>
  );
}
