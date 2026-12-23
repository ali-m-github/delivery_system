"use client";

// ─── Cash Payouts ─────────────────────────────────────────────────────────────
// Read-only list of paid cash payout batches (CashPayoutBatch rows).
// Access is gated by the CASH_PAYOUTS_VIEW permission:
// - Sidebar link visibility: components/Sidebar.tsx (permission: "CASH_PAYOUTS_VIEW")
// - Direct URL access: components/RouteGuard.tsx (ROUTE_PERMISSIONS → /403)
// - Unauthenticated hits: middleware.ts matcher redirects to /login
// - API: GET /api/cash-payouts re-checks requireServerPermission server-side
// ADMINS always have access; other employees only when an admin assigns the
// permission via a Permission Group or per-user Custom Permissions.
// Creating/voiding payouts stays in the per-merchant cash-payout workspace
// (MANAGE_FINANCE) — this page never mutates anything.

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import PermissionGuard from "@/components/PermissionGuard";

// ─── Types ────────────────────────────────────────────────────────────────────

interface MerchantOption {
  id: string;
  numericId: number;
  name: string;
}

interface CashPayoutBatch {
  id: number;
  merchantId: string;
  batchReference: string;
  grossAdvance: number;
  deductedReturns: number;
  netPaid: number;
  profit: number;
  createdAt: string;
  updatedAt: string;
  orderCount: number;
  returnCount: number;
  merchant: {
    id: string;
    merchantId: number;
    sellerNumber: number;
    merchantName: string;
  };
}

interface ApiResponse {
  data: CashPayoutBatch[];
  meta: { total: number; skip: number; take: number };
}

const PAGE_SIZE = 20;

// ─── Formatting helpers ───────────────────────────────────────────────────────

const fmtUsd = (n: number) =>
  `$${Number(n ?? 0).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

function beirutDateTime(iso: string): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("en-US", {
    timeZone: "Asia/Beirut",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

// ─── Default Export (permission-gated) ────────────────────────────────────────

export default function CashPayoutsPage() {
  return (
    <PermissionGuard requires="CASH_PAYOUTS_VIEW">
      <CashPayoutsContent />
    </PermissionGuard>
  );
}

// ─── Page Content ─────────────────────────────────────────────────────────────

function CashPayoutsContent() {
  const [batches, setBatches] = useState<CashPayoutBatch[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // ── Seller options (for the seller filter dropdown) ──
  const [sellers, setSellers] = useState<MerchantOption[]>([]);
  const [sellersLoaded, setSellersLoaded] = useState(false);

  // ── Filter state ──
  const [sellerId, setSellerId] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [page, setPage] = useState(1);

  // Debounce the search box so typing does not fire a request per keystroke.
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  // Any filter change restarts from page 1.
  useEffect(() => {
    setPage(1);
  }, [sellerId, fromDate, toDate, debouncedSearch]);

  // ── Load the seller list once (used only to populate the dropdown) ──
  // Use the Cash Payouts endpoint so employees without MANAGE_MERCHANTS can
  // still populate this filter. The API requires CASH_PAYOUTS_VIEW.
  useEffect(() => {
    fetch("/api/cash-payouts?sellers=true")
      .then((res) => (res.ok ? res.json() : []))
      .then((data: MerchantOption[]) => {
        if (Array.isArray(data)) setSellers(data);
      })
      .catch(() => {
        // Dropdown stays empty; payouts still load. The server-side search
        // can still find batches by seller name/number.
      })
      .finally(() => setSellersLoaded(true));
  }, []);

  // ── Fetch paid payouts with the current filters ──
  const fetchData = useCallback(async () => {
    const params = new URLSearchParams();
    if (sellerId) params.set("seller", sellerId);
    if (fromDate) params.set("from", fromDate);
    if (toDate) params.set("to", toDate);
    if (debouncedSearch) params.set("search", debouncedSearch);
    params.set("skip", String((page - 1) * PAGE_SIZE));
    params.set("take", String(PAGE_SIZE));
    params.set("meta", "true");

    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/cash-payouts?${params.toString()}`);
      if (res.status === 403) {
        setError(
          "You don't have permission to view cash payouts. Ask an admin to grant the “View Cash Payouts” permission.",
        );
        setBatches([]);
        setTotal(0);
        return;
      }
      if (!res.ok) throw new Error(`Request failed (${res.status})`);
      const payload: ApiResponse = await res.json();
      setBatches(Array.isArray(payload.data) ? payload.data : []);
      setTotal(payload.meta?.total ?? 0);
    } catch {
      setError("Failed to load cash payouts. Please try again.");
      setBatches([]);
      setTotal(0);
    } finally {
      setLoading(false);
    }
  }, [sellerId, fromDate, toDate, debouncedSearch, page]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const hasFilters = !!(sellerId || fromDate || toDate || search);

  const clearFilters = () => {
    setSellerId("");
    setFromDate("");
    setToDate("");
    setSearch("");
  };

  const inputClass =
    "w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder-gray-500 outline-none focus:border-cyan-500/50 focus:ring-1 focus:ring-cyan-500/30";

  return (
    <div className="min-h-screen bg-[#0B0F17] text-gray-100">
      <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
        {/* ── Header ── */}
        <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-white">
              Cash Payouts
            </h1>
            <p className="mt-1 text-sm text-gray-400">
              Paid cash payout batches, newest first. Read-only — create or
              void payouts from the seller cash-payout workspace.
            </p>
          </div>
          {total > 0 && (
            <div className="rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-gray-300">
              {total.toLocaleString("en-US")}{" "}
              {total === 1 ? "payout" : "payouts"}
            </div>
          )}
        </div>

        {/* ── Filters ── */}
        <div className="mb-6 rounded-xl border border-white/10 bg-[#111826] p-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label
                htmlFor="cash-payout-seller"
                className="mb-1.5 block text-xs font-medium uppercase tracking-wide text-gray-400"
              >
                Seller
              </label>
              <select
                id="cash-payout-seller"
                value={sellerId}
                onChange={(e) => setSellerId(e.target.value)}
                className={inputClass}
                disabled={!sellersLoaded}
              >
                <option value="" className="bg-[#111826]">
                  All sellers
                </option>
                {[...sellers]
                  .sort((a, b) => a.numericId - b.numericId)
                  .map((s) => (
                    <option key={s.id} value={s.id} className="bg-[#111826]">
                      #{s.numericId} — {s.name}
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <label
                htmlFor="cash-payout-from"
                className="mb-1.5 block text-xs font-medium uppercase tracking-wide text-gray-400"
              >
                From
              </label>
              <input
                id="cash-payout-from"
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                className={`${inputClass} [color-scheme:dark]`}
              />
            </div>
            <div>
              <label
                htmlFor="cash-payout-to"
                className="mb-1.5 block text-xs font-medium uppercase tracking-wide text-gray-400"
              >
                To
              </label>
              <input
                id="cash-payout-to"
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                className={`${inputClass} [color-scheme:dark]`}
              />
            </div>
            <div>
              <label
                htmlFor="cash-payout-search"
                className="mb-1.5 block text-xs font-medium uppercase tracking-wide text-gray-400"
              >
                Search
              </label>
              <input
                id="cash-payout-search"
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Batch reference, seller name or #"
                className={inputClass}
              />
            </div>
          </div>
          {hasFilters && (
            <button
              type="button"
              onClick={clearFilters}
              className="mt-3 rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-gray-300 transition hover:border-cyan-500/40 hover:text-cyan-300"
            >
              Clear filters
            </button>
          )}
        </div>

        {/* ── Error / loading / empty / table ── */}
        {error ? (
          <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-300">
            {error}
          </div>
        ) : loading ? (
          <div className="flex items-center justify-center py-16">
            <div className="h-10 w-10 animate-spin rounded-full border-4 border-white/20 border-t-white" />
          </div>
        ) : batches.length === 0 ? (
          <div className="rounded-xl border border-dashed border-white/10 px-4 py-12 text-center text-sm text-gray-400">
            No paid cash payouts match the current filters.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-white/10">
            <table className="min-w-full divide-y divide-white/10 text-sm">
              <thead className="bg-white/5">
                <tr>
                  <th className="px-4 py-3 text-left font-medium uppercase tracking-wide text-xs text-gray-400">
                    Batch
                  </th>
                  <th className="px-4 py-3 text-left font-medium uppercase tracking-wide text-xs text-gray-400">
                    Seller
                  </th>
                  <th className="px-4 py-3 text-left font-medium uppercase tracking-wide text-xs text-gray-400">
                    Date
                  </th>
                  <th className="px-4 py-3 text-right font-medium uppercase tracking-wide text-xs text-gray-400">
                    Gross Advance
                  </th>
                  <th className="px-4 py-3 text-right font-medium uppercase tracking-wide text-xs text-gray-400">
                    Deducted Returns
                  </th>
                  <th className="px-4 py-3 text-right font-medium uppercase tracking-wide text-xs text-gray-400">
                    Net Paid
                  </th>
                  <th className="px-4 py-3 text-right font-medium uppercase tracking-wide text-xs text-gray-400">
                    Profit
                  </th>
                  <th className="px-4 py-3 text-right font-medium uppercase tracking-wide text-xs text-gray-400">
                    Orders
                  </th>
                  <th className="px-4 py-3 text-right font-medium uppercase tracking-wide text-xs text-gray-400">
                    Invoice
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {batches.map((batch) => (
                  <tr
                    key={batch.id}
                    className="transition hover:bg-white/5"
                  >
                    <td className="px-4 py-3 font-medium text-cyan-300">
                      {batch.batchReference}
                    </td>
                    <td className="px-4 py-3 text-gray-200">
                      #{batch.merchant.merchantId} —{" "}
                      {batch.merchant.merchantName}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-gray-300">
                      {beirutDateTime(batch.createdAt)}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums text-gray-200">
                      {fmtUsd(batch.grossAdvance)}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums text-gray-300">
                      {batch.deductedReturns
                        ? `−${fmtUsd(batch.deductedReturns)}`
                        : "—"}
                    </td>
                    <td className="px-4 py-3 text-right font-semibold tabular-nums text-green-400">
                      {fmtUsd(batch.netPaid)}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums text-gray-300">
                      {fmtUsd(batch.profit)}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums text-gray-300">
                      {batch.orderCount}
                      {batch.returnCount > 0 &&
                        ` · ${batch.returnCount} ret.`}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <Link
                        href={`/print/merchants/${batch.merchant.id}/payouts/${batch.id}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`Open invoice for ${batch.batchReference}`}
                        className="inline-block rounded-lg border border-amber-500/20 bg-amber-500/10 px-3 py-1.5 text-xs font-bold text-amber-400 transition hover:border-amber-500/40 hover:bg-amber-500/20"
                      >
                        Invoice
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* ── Pagination ── */}
        {!error && !loading && totalPages > 1 && (
          <div className="mt-4 flex items-center justify-between text-sm text-gray-400">
            <span>
              Page {page} of {totalPages} · {total.toLocaleString("en-US")}{" "}
              total
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-gray-300 transition enabled:hover:border-cyan-500/40 enabled:hover:text-cyan-300 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-gray-300 transition enabled:hover:border-cyan-500/40 enabled:hover:text-cyan-300 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
