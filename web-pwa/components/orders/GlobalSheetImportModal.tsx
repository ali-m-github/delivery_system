"use client";

import { useState, useEffect, FormEvent } from "react";

// ─── Types ────────────────────────────────────────────────────────────────────

interface ColumnMapping {
  orderId: number;
  customerName: number;
  phone: number;
  address: number;
  amountUsd: number;
  packages: number;
  notes: number;
  status: number;
}

// -1 means the optional column is disabled (empty input maps to -1 too).
const DISABLED_COL = -1;

type ResultView = "summary" | "imported" | "skipped";

interface MerchantConfig {
  startRow?: number;
  colMapping?: Partial<Record<keyof ColumnMapping, number | null>>;
}

interface Merchant {
  id: string;
  merchantId: number;
  merchantName: string;
  contactName?: string | null;
  sheetImportConfig?: MerchantConfig | string | null;
}

interface ImportedOrderRow {
  rowNumber: number;
  orderId: string;
  customerName: string;
  customerPhone: string;
  amountUsd: number;
  notes: string | null;
  hasExchange: boolean;
  isFragile: boolean;
}

interface SkippedOrderRow {
  rowNumber: number;
  orderId?: string;
  customerName?: string;
  customerPhone?: string;
  reason: string;
}

interface ImportResult {
  totalRowsParsed: number;
  successfullyInserted: number;
  skippedDuplicates: number;
  importedOrders?: ImportedOrderRow[];
  skippedOrders?: SkippedOrderRow[];
}

interface GlobalSheetImportModalProps {
  onSuccess: () => void;
  onClose: () => void;
}

// ─── Constants ────────────────────────────────────────────────────────────────

const DEFAULT_COL_MAPPING: ColumnMapping = {
  orderId: 0,
  customerName: 1,
  phone: 2,
  address: 3,
  amountUsd: 4,
  packages: 5,
  notes: DISABLED_COL,
  status: DISABLED_COL,
};

const DEFAULT_START_ROW = 1;

// Optional columns can be disabled (empty or -1); required columns must be >= 0.
const OPTIONAL_FIELDS: (keyof ColumnMapping)[] = [
  "orderId",
  "packages",
  "notes",
  "status",
];

const isOptionalField = (key: keyof ColumnMapping) =>
  OPTIONAL_FIELDS.includes(key);

const COLUMN_FIELDS: {
  key: keyof ColumnMapping;
  label: string;
  disabledPlaceholder?: string;
}[] = [
  {
    key: "orderId",
    label: "Tracking Number",
    disabledPlaceholder: "Disabled (auto)",
  },
  { key: "customerName", label: "Customer Name" },
  { key: "phone", label: "Phone Number" },
  { key: "address", label: "Delivery Address" },
  { key: "amountUsd", label: "Order Amount ($)" },
  {
    key: "packages",
    label: "Package Count",
    disabledPlaceholder: "Disabled (1)",
  },
  { key: "notes", label: "Note", disabledPlaceholder: "Disabled" },
  {
    key: "status",
    label: "Status (بدل / قابل للكسر)",
    disabledPlaceholder: "Disabled",
  },
];

// ─── Helpers ──────────────────────────────────────────────────────────────────

function parseConfig(
  config: MerchantConfig | string | null | undefined,
): MerchantConfig | null {
  if (!config) return null;
  if (typeof config === "string") {
    try {
      return JSON.parse(config) as MerchantConfig;
    } catch {
      return null;
    }
  }
  return config as MerchantConfig;
}

function mergeConfig(config: MerchantConfig | null): {
  startRow: number;
  colMapping: ColumnMapping;
} {
  if (!config) {
    return {
      startRow: DEFAULT_START_ROW,
      colMapping: { ...DEFAULT_COL_MAPPING },
    };
  }

  const mergedMapping: ColumnMapping = { ...DEFAULT_COL_MAPPING };
  if (config.colMapping) {
    for (const key of Object.keys(
      DEFAULT_COL_MAPPING,
    ) as (keyof ColumnMapping)[]) {
      const val = config.colMapping[key];
      if (typeof val === "number" && !isNaN(val)) {
        // Normalize disabled sentinels (-1, null, undefined) to the disabled
        // value for optional columns.
        mergedMapping[key] = val;
      } else if (isOptionalField(key)) {
        mergedMapping[key] = DISABLED_COL;
      }
    }
  }
  // Defensive: optional fields never stay null/undefined in state.
  for (const key of OPTIONAL_FIELDS) {
    if (typeof mergedMapping[key] !== "number" || isNaN(mergedMapping[key])) {
      mergedMapping[key] = DISABLED_COL;
    }
  }

  const startRow =
    typeof config.startRow === "number" && !isNaN(config.startRow)
      ? config.startRow
      : DEFAULT_START_ROW;

  return { startRow, colMapping: mergedMapping };
}

// ─── Component ────────────────────────────────────────────────────────────────

export default function GlobalSheetImportModal({
  onSuccess,
  onClose,
}: GlobalSheetImportModalProps) {
  // ── Data ──
  const [merchants, setMerchants] = useState<Merchant[]>([]);
  const [merchantsLoading, setMerchantsLoading] = useState(true);
  const [selectedMerchantId, setSelectedMerchantId] = useState<string>("");

  // ── Form State ──
  const [url, setUrl] = useState("");
  const [startRow, setStartRow] = useState(DEFAULT_START_ROW);
  const [receivedDate, setReceivedDate] = useState(
    new Date().toISOString().split("T")[0],
  );
  const [colMapping, setColMapping] = useState<ColumnMapping>({
    ...DEFAULT_COL_MAPPING,
  });
  const [saveTemplate, setSaveTemplate] = useState(true);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [resultView, setResultView] = useState<ResultView>("summary");

  // ── Derived ──
  const selectedMerchant =
    merchants.find((m) => m.id === selectedMerchantId) ?? null;
  const parsedConfig = parseConfig(selectedMerchant?.sheetImportConfig);
  const hasSavedConfig = !!parsedConfig;

  // ── Fetch merchants on mount ──
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/admin/merchants");
        if (!res.ok) throw new Error("Failed to fetch merchants");
        const data: Merchant[] = await res.json();
        if (!cancelled) setMerchants(data);
      } catch (err: any) {
        if (!cancelled) setError(err.message || "Could not load merchants");
      } finally {
        if (!cancelled) setMerchantsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // ── Sync local state when selected merchant config changes ──
  useEffect(() => {
    if (!selectedMerchant) return;
    const cfg = parseConfig(selectedMerchant.sheetImportConfig);
    if (!cfg) return;
    const merged = mergeConfig(cfg);
    setStartRow(merged.startRow);
    setColMapping({ ...merged.colMapping });
    setResultView("summary");
  }, [selectedMerchant?.sheetImportConfig]);

  // ── When merchant changes, load saved config ──
  const handleMerchantChange = (merchantId: string) => {
    setSelectedMerchantId(merchantId);
    setError(null);
    setResult(null);

    const merchant = merchants.find((m) => m.id === merchantId);
    const cfg = parseConfig(merchant?.sheetImportConfig);
    const merged = mergeConfig(cfg);

    setStartRow(merged.startRow);
    setColMapping({ ...merged.colMapping });
    setSaveTemplate(!cfg); // default to true if no saved config, false if loading one
    setResultView("summary");
  };

  // ── Reset to system defaults ──
  const handleResetDefaults = () => {
    setStartRow(DEFAULT_START_ROW);
    setColMapping({ ...DEFAULT_COL_MAPPING });
    setSaveTemplate(true);
    setError(null);
    setResult(null);
    setResultView("summary");
  };

  // ── Column mapping change ──
  // Optional fields accept an empty input (→ disabled) or -1; required
  // fields never fall below 0.
  const handleMappingChange = (key: keyof ColumnMapping, value: string) => {
    setColMapping((prev) => {
      if (isOptionalField(key)) {
        const trimmed = value.trim();
        const parsed = trimmed === "" ? DISABLED_COL : parseInt(trimmed, 10);
        return {
          ...prev,
          [key]: isNaN(parsed) ? DISABLED_COL : parsed,
        };
      }
      const parsed = parseInt(value, 10);
      return {
        ...prev,
        [key]: isNaN(parsed) ? 0 : Math.max(0, parsed),
      };
    });
  };

  // One-click disable toggle for optional columns
  const handleDisableField = (key: keyof ColumnMapping) => {
    setColMapping((prev) => ({ ...prev, [key]: DISABLED_COL }));
  };

  const isFieldDisabled = (key: keyof ColumnMapping) =>
    isOptionalField(key) && colMapping[key] < 0;

  // Payload mapping: disabled optional columns are sent as null so the
  // backend skips them; saved templates keep the same shape.
  const buildPayloadMapping = (): Record<string, number | null> => {
    const payload: Record<string, number | null> = {};
    for (const key of Object.keys(colMapping) as (keyof ColumnMapping)[]) {
      payload[key] = isFieldDisabled(key) ? null : colMapping[key];
    }
    return payload;
  };

  // ── Submit ──
  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setResult(null);

    if (!selectedMerchantId) {
      setError("Please select a seller/merchant first.");
      return;
    }

    if (!selectedMerchant) {
      setError("Selected merchant not found.");
      return;
    }

    setIsLoading(true);
    setResultView("summary");

    try {
      const payloadMapping = buildPayloadMapping();

      // POST import-sheet — use the numeric merchantId for broad compatibility
      const importRes = await fetch("/api/admin/orders/import-sheet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url,
          merchantId: selectedMerchant.merchantId,
          startRow: Number(startRow),
          colMapping: payloadMapping,
          receivedDate: receivedDate || undefined,
        }),
      });

      if (!importRes.ok) {
        const err = await importRes.json();
        throw new Error(
          err.error || `HTTP ${importRes.status}: ${importRes.statusText}`,
        );
      }

      const data: ImportResult = await importRes.json();
      setResult(data);

      // Optionally save / overwrite the layout template for this seller
      if (saveTemplate) {
        try {
          const patchRes = await fetch(
            `/api/admin/merchants/${selectedMerchantId}`,
            {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                sheetImportConfig: {
                  startRow: Number(startRow),
                  colMapping: payloadMapping,
                },
              }),
            },
          );

          if (!patchRes.ok) {
            console.warn("Template save failed, but import succeeded.");
          }
        } catch (err) {
          console.error("Failed to save sheet config template:", err);
        }
      }
  
      // Show the interactive Import Summary; the parent refresh happens when
      // the user clicks OK / Close.
    } catch (err: any) {
      setError(err.message || "Failed to import orders");
    } finally {
      setIsLoading(false);
    }
  };
  
  // Close from the result views: always notify the parent so the orders list
  // refreshes, then close the modal.
  const handleCloseResult = () => {
    onSuccess();
    onClose();
  };

  // ── Render ──
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm">
      <div className="bg-[#121824] border border-white/10 rounded-xl w-full max-w-2xl max-h-[90vh] overflow-y-auto m-4">
        {/* ── Header ── */}
        <div className="flex items-center justify-between p-5 border-b border-white/10">
          <h2 className="text-xl font-bold text-white">
            Import Orders from Google Sheets
          </h2>
          <button
            onClick={result ? handleCloseResult : onClose}
            className="text-gray-400 hover:text-white transition-colors text-2xl leading-none"
          >
            ×
          </button>
        </div>

        {/* ── Interactive Import Summary (replaces the form after import) ── */}
        {result ? (
          <div className="p-5 space-y-5">
            {resultView === "summary" && (
              <>
                <p className="text-green-400 font-semibold text-sm">
                  Import Complete
                </p>
                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => setResultView("imported")}
                    className="bg-green-500/10 border border-green-500/20 hover:border-green-400/60 rounded-lg p-4 text-left cursor-pointer transition-colors"
                  >
                    <p className="text-gray-500 text-[10px] uppercase tracking-wider">
                      Imported Orders
                    </p>
                    <p className="text-green-400 font-mono font-bold text-2xl">
                      {result.importedOrders?.length ??
                        result.successfullyInserted}
                    </p>
                    <p className="text-[10px] text-gray-500 mt-1">
                      Click to view imported orders →
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => setResultView("skipped")}
                    className="bg-yellow-500/10 border border-yellow-500/20 hover:border-yellow-400/60 rounded-lg p-4 text-left cursor-pointer transition-colors"
                  >
                    <p className="text-gray-500 text-[10px] uppercase tracking-wider">
                      Skipped Orders
                    </p>
                    <p className="text-yellow-400 font-mono font-bold text-2xl">
                      {result.skippedOrders?.length ?? result.skippedDuplicates}
                    </p>
                    <p className="text-[10px] text-gray-500 mt-1">
                      Click to view skipped orders →
                    </p>
                  </button>
                </div>
                <div className="flex justify-end gap-3 pt-2">
                  <button
                    type="button"
                    onClick={handleCloseResult}
                    className="bg-cyan-500 hover:bg-cyan-400 text-[#0B0F17] font-bold px-5 py-2 rounded-lg transition-all shadow-[0_0_15px_rgba(6,182,212,0.3)] text-sm"
                  >
                    OK
                  </button>
                </div>
              </>
            )}

            {resultView === "imported" && (
              <>
                <button
                  type="button"
                  onClick={() => setResultView("summary")}
                  className="text-sm text-cyan-400 hover:text-cyan-300 transition-colors"
                >
                  ← Back to Summary
                </button>
                <div className="max-h-72 overflow-y-auto border border-white/10 rounded-lg">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-white/5 text-gray-400 sticky top-0">
                      <tr>
                        <th className="px-2 py-2">Row #</th>
                        <th className="px-2 py-2">Order ID</th>
                        <th className="px-2 py-2">Customer</th>
                        <th className="px-2 py-2">Phone</th>
                        <th className="px-2 py-2">Amount ($)</th>
                        <th className="px-2 py-2">Note</th>
                        <th className="px-2 py-2">Flags</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/5">
                      {(result.importedOrders ?? []).map((o) => (
                        <tr key={`${o.rowNumber}-${o.orderId}`}>
                          <td className="px-2 py-1.5 text-gray-400 font-mono">
                            {o.rowNumber}
                          </td>
                          <td className="px-2 py-1.5 text-white font-mono">
                            {o.orderId}
                          </td>
                          <td className="px-2 py-1.5 text-gray-300">
                            {o.customerName}
                          </td>
                          <td className="px-2 py-1.5 text-gray-300 font-mono">
                            {o.customerPhone}
                          </td>
                          <td className="px-2 py-1.5 text-green-400 font-mono">
                            {o.amountUsd}
                          </td>
                          <td className="px-2 py-1.5 text-gray-400">
                            {o.notes || "—"}
                          </td>
                          <td className="px-2 py-1.5">
                            <div className="flex flex-wrap gap-1">
                              {o.hasExchange && (
                                <span className="bg-orange-500/15 text-orange-400 border border-orange-500/30 rounded px-1.5 py-0.5 text-[10px]">
                                  Exchange
                                </span>
                              )}
                              {o.isFragile && (
                                <span className="bg-red-500/15 text-red-400 border border-red-500/30 rounded px-1.5 py-0.5 text-[10px]">
                                  Fragile
                                </span>
                              )}
                              {!o.hasExchange && !o.isFragile && (
                                <span className="text-gray-600">—</span>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                      {(result.importedOrders ?? []).length === 0 && (
                        <tr>
                          <td
                            colSpan={7}
                            className="px-2 py-3 text-center text-gray-500"
                          >
                            No orders were imported.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
                <div className="flex justify-between gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => setResultView("summary")}
                    className="px-4 py-2 text-sm font-medium text-gray-400 hover:text-white bg-white/5 hover:bg-white/10 rounded-lg transition-colors"
                  >
                    ← Back to Summary
                  </button>
                  <button
                    type="button"
                    onClick={handleCloseResult}
                    className="bg-cyan-500 hover:bg-cyan-400 text-[#0B0F17] font-bold px-5 py-2 rounded-lg transition-all shadow-[0_0_15px_rgba(6,182,212,0.3)] text-sm"
                  >
                    OK / Close
                  </button>
                </div>
              </>
            )}

            {resultView === "skipped" && (
              <>
                <button
                  type="button"
                  onClick={() => setResultView("summary")}
                  className="text-sm text-cyan-400 hover:text-cyan-300 transition-colors"
                >
                  ← Back to Summary
                </button>
                <div className="max-h-72 overflow-y-auto border border-white/10 rounded-lg">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-white/5 text-gray-400 sticky top-0">
                      <tr>
                        <th className="px-2 py-2">Row #</th>
                        <th className="px-2 py-2">Order ID</th>
                        <th className="px-2 py-2">Customer</th>
                        <th className="px-2 py-2">Skip Reason</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/5">
                      {(result.skippedOrders ?? []).map((o, i) => (
                        <tr key={`${o.rowNumber}-${i}`}>
                          <td className="px-2 py-1.5 text-gray-400 font-mono">
                            {o.rowNumber}
                          </td>
                          <td className="px-2 py-1.5 text-white font-mono">
                            {o.orderId || "—"}
                          </td>
                          <td className="px-2 py-1.5 text-gray-300">
                            {o.customerName || "—"}
                          </td>
                          <td className="px-2 py-1.5 text-yellow-400">
                            {o.reason}
                          </td>
                        </tr>
                      ))}
                      {(result.skippedOrders ?? []).length === 0 && (
                        <tr>
                          <td
                            colSpan={4}
                            className="px-2 py-3 text-center text-gray-500"
                          >
                            No rows were skipped.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
                <div className="flex justify-between gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => setResultView("summary")}
                    className="px-4 py-2 text-sm font-medium text-gray-400 hover:text-white bg-white/5 hover:bg-white/10 rounded-lg transition-colors"
                  >
                    ← Back to Summary
                  </button>
                  <button
                    type="button"
                    onClick={handleCloseResult}
                    className="bg-cyan-500 hover:bg-cyan-400 text-[#0B0F17] font-bold px-5 py-2 rounded-lg transition-all shadow-[0_0_15px_rgba(6,182,212,0.3)] text-sm"
                  >
                    OK / Close
                  </button>
                </div>
              </>
            )}
          </div>
        ) : (
        <form onSubmit={handleSubmit} className="p-5 space-y-5">
          {/* ── Seller Selector ── */}
          <div>
            <label className="block text-sm font-medium text-gray-300 mb-1.5">
              Select Seller / Merchant <span className="text-red-400">*</span>
            </label>
            {merchantsLoading ? (
              <div className="flex items-center gap-2 text-sm text-gray-500 py-2">
                <svg
                  className="animate-spin h-4 w-4 text-cyan-400"
                  viewBox="0 0 24 24"
                  fill="none"
                >
                  <circle
                    className="opacity-25"
                    cx="12"
                    cy="12"
                    r="10"
                    stroke="currentColor"
                    strokeWidth="4"
                  />
                  <path
                    className="opacity-75"
                    fill="currentColor"
                    d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"
                  />
                </svg>
                Loading sellers...
              </div>
            ) : (
              <select
                value={selectedMerchantId}
                onChange={(e) => handleMerchantChange(e.target.value)}
                className="w-full bg-[#0B0F17] border border-gray-700 rounded-lg p-2.5 text-white focus:border-cyan-500 focus:ring-1 focus:ring-cyan-500/30 outline-none transition-colors text-sm"
              >
                <option value="" disabled>
                  -- Select a seller --
                </option>
                {merchants
                  .sort((a, b) => a.merchantName.localeCompare(b.merchantName))
                  .map((m) => (
                    <option key={m.id} value={m.id}>
                      #{m.merchantId} — {m.merchantName}
                    </option>
                  ))}
              </select>
            )}
          </div>

          {/* ── Saved Template Badge ── */}
          {hasSavedConfig && selectedMerchantId && (
            <div className="bg-cyan-500/10 border border-cyan-500/20 rounded-lg px-4 py-2.5 flex items-center gap-2">
              <span className="text-lg">⚡</span>
              <span className="text-cyan-400 text-sm font-semibold">
                Loaded Saved Layout for {selectedMerchant?.merchantName}
              </span>
            </div>
          )}

          {/* ── Google Sheets URL ── */}
          <div>
            <label className="block text-sm font-medium text-gray-300 mb-1.5">
              Google Sheets URL
            </label>
            <input
              type="text"
              required
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://docs.google.com/spreadsheets/d/..."
              className="w-full bg-[#0B0F17] border border-gray-700 rounded-lg p-2.5 text-white placeholder-gray-600 focus:border-cyan-500 focus:ring-1 focus:ring-cyan-500/30 outline-none transition-colors text-sm"
            />
            <p className="text-[10px] text-gray-600 mt-1">
              Use the link-shared URL from your Google Spreadsheet.
            </p>
          </div>

          {/* ── Start Row ── */}
          <div>
            <label className="block text-sm font-medium text-gray-300 mb-1.5">
              Start Row (0-indexed)
            </label>
            <input
              type="number"
              min={0}
              value={startRow}
              onChange={(e) => setStartRow(parseInt(e.target.value, 10) ?? 1)}
              className="w-full bg-[#0B0F17] border border-gray-700 rounded-lg p-2.5 text-white focus:border-cyan-500 focus:ring-1 focus:ring-cyan-500/30 outline-none transition-colors text-sm"
            />
            <p className="text-[10px] text-gray-600 mt-1">
              Row index where order data begins (0 = first row).
            </p>
          </div>

          {/* ── Date Received ── */}
          <div>
            <label className="block text-sm font-medium text-gray-300 mb-1.5">
              Date Received (Optional)
            </label>
            <input
              type="date"
              value={receivedDate}
              onChange={(e) => setReceivedDate(e.target.value)}
              className="w-full bg-[#0B0F17] border border-gray-700 rounded-lg p-2.5 text-white focus:border-cyan-500 focus:ring-1 focus:ring-cyan-500/30 outline-none transition-colors text-sm"
            />
            <p className="text-[10px] text-gray-600 mt-1">
              Leave as today's date or pick a custom date for when orders were
              received.
            </p>
          </div>

          {/* ── Column Mapping ── */}
          <div>
            <label className="block text-sm font-medium text-gray-300 mb-3">
              Column Mapping (0-indexed)
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {COLUMN_FIELDS.map(({ key, label, disabledPlaceholder }) => {
                const optional = isOptionalField(key);
                const disabled = optional && isFieldDisabled(key);
                return (
                  <div key={key}>
                    <div className="flex items-center justify-between mb-1">
                      <label className="block text-[10px] text-gray-500 uppercase tracking-wider">
                        {label}
                      </label>
                      {optional && !disabled && (
                        <button
                          type="button"
                          onClick={() => handleDisableField(key)}
                          className="text-[10px] text-gray-500 hover:text-red-400 transition-colors"
                          title="Disable this column"
                        >
                          Disable ×
                        </button>
                      )}
                    </div>
                    <input
                      type="number"
                      min={optional ? undefined : 0}
                      value={disabled ? "" : colMapping[key]}
                      onChange={(e) => handleMappingChange(key, e.target.value)}
                      placeholder={
                        disabled
                          ? disabledPlaceholder || "Disabled"
                          : optional
                            ? "Optional (empty = disabled)"
                            : undefined
                      }
                      className={`w-full bg-[#0B0F17] border rounded-lg p-2 focus:ring-1 focus:ring-cyan-500/30 outline-none transition-colors text-sm ${
                        disabled
                          ? "border-gray-800 text-gray-600"
                          : "border-gray-700 text-white focus:border-cyan-500"
                      }`}
                    />
                    {disabled && (
                      <p className="text-[10px] text-gray-600 mt-0.5">
                        {disabledPlaceholder || "Disabled"} — this column will
                        not be read.
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* ── Error ── */}
          {error && (
            <div className="bg-red-500/10 border border-red-500/20 rounded-lg p-3 text-red-400 text-sm">
              {error}
            </div>
          )}

          {/* ── Save Template Toggle + Reset ── */}
          <div className="flex items-center justify-between pt-1">
            <label className="flex items-center gap-2 cursor-pointer group">
              <input
                type="checkbox"
                checked={saveTemplate}
                onChange={(e) => setSaveTemplate(e.target.checked)}
                className="rounded border-gray-600 bg-[#0B0F17] text-cyan-500 focus:ring-cyan-500/50 cursor-pointer w-4 h-4"
              />
              <span className="text-xs text-gray-400 group-hover:text-gray-300 transition-colors">
                Save/update these layout parameters as default template for this
                seller
              </span>
            </label>
            <button
              type="button"
              onClick={handleResetDefaults}
              className="text-xs text-gray-500 hover:text-orange-400 transition-colors px-2 py-1 hover:bg-orange-500/10 rounded"
            >
              Reset to System Defaults
            </button>
          </div>

          {/* ── Actions ── */}
          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isLoading}
              className="px-4 py-2 text-sm font-medium text-gray-400 hover:text-white bg-white/5 hover:bg-white/10 rounded-lg transition-colors disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isLoading || !selectedMerchantId}
              className="bg-cyan-500 hover:bg-cyan-400 text-[#0B0F17] font-bold px-5 py-2 rounded-lg transition-all shadow-[0_0_15px_rgba(6,182,212,0.3)] disabled:opacity-50 disabled:cursor-not-allowed text-sm"
            >
              {isLoading ? "Importing..." : "Import Orders"}
            </button>
          </div>
        </form>
        )}
      </div>
    </div>
  );
}
