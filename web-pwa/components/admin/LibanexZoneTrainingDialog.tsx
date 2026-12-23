"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { MIN_ZONE_TRAINING_VOTES } from "@/lib/zoneTraining";
import type { ZoneTrainingPreview } from "@/lib/zoneTraining";

interface SellerOption {
  sellerId: string;
  businessName: string;
}

interface ApplyResult {
  success: boolean;
  created: number;
  updated: number;
  unchanged: number;
  skipped: string[];
  warnings: string[];
  error?: string;
}

interface Props {
  onClose: () => void;
  onApplied: () => void;
}

const ORDER_LIMIT_OPTIONS = [1_000, 5_000, 10_000, 25_000, 50_000];

function errorMessage(data: unknown, fallback: string): string {
  if (data && typeof data === "object" && "error" in data) {
    return String(data.error);
  }
  return fallback;
}

export default function LibanexZoneTrainingDialog({
  onClose,
  onApplied,
}: Props) {
  const [sellerQuery, setSellerQuery] = useState("");
  const [sellers, setSellers] = useState<SellerOption[]>([]);
  const [sellerTotal, setSellerTotal] = useState(0);
  const [selectedSellerIds, setSelectedSellerIds] = useState<string[]>([]);
  const [orderLimit, setOrderLimit] = useState(10_000);
  const [preview, setPreview] = useState<ZoneTrainingPreview | null>(null);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [allowVerifiedOverwrite, setAllowVerifiedOverwrite] = useState(false);
  const [searching, setSearching] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState("");
  const [applyResult, setApplyResult] = useState<ApplyResult | null>(null);
  const [searchLoaded, setSearchLoaded] = useState(false);
  const searchRequestRef = useRef(0);
  const previewRequestRef = useRef(0);

  const loadSellers = useCallback(async (query: string) => {
    const requestId = ++searchRequestRef.current;
    setSearching(true);
    setError("");
    try {
      const response = await fetch("/api/admin/zones/libanex-training", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sellerQuery: query }),
      });
      const data = await response.json();
      if (requestId !== searchRequestRef.current) return;
      if (!response.ok) throw new Error(errorMessage(data, "Seller search failed"));
      if (data.mode !== "sellers") throw new Error("Unexpected seller response");
      setSellers(data.sellers);
      setSellerTotal(data.total);
      setSearchLoaded(true);
    } catch (caught) {
      if (requestId === searchRequestRef.current) {
        setError(caught instanceof Error ? caught.message : "Seller search failed");
      }
    } finally {
      if (requestId === searchRequestRef.current) setSearching(false);
    }
  }, []);

  useEffect(() => {
    const searchRequests = searchRequestRef;
    const timer = setTimeout(() => void loadSellers(sellerQuery), 300);
    return () => {
      clearTimeout(timer);
      searchRequests.current++;
    };
  }, [loadSellers, sellerQuery]);

  const resetReview = () => {
    previewRequestRef.current++;
    setPreview(null);
    setSelectedKeys(new Set());
    setApplyResult(null);
    setAllowVerifiedOverwrite(false);
  };

  const isSelectable = (proposal: ZoneTrainingPreview["proposals"][number]) =>
    proposal.action === "create" ||
    proposal.action === "update" ||
    proposal.action === "unchanged" ||
    (proposal.action === "protected" && allowVerifiedOverwrite);

  const toggleSeller = (sellerId: string) => {
    resetReview();
    setSelectedSellerIds((current) =>
      current.includes(sellerId)
        ? current.filter((id) => id !== sellerId)
        : [...current, sellerId],
    );
  };

  const runPreview = async () => {
    if (selectedSellerIds.length === 0 || previewLoading || applying) return;
    const requestId = ++previewRequestRef.current;
    const sellerIds = [...selectedSellerIds];
    const requestedOrderLimit = orderLimit;
    setPreviewLoading(true);
    setError("");
    setPreview(null);
    setSelectedKeys(new Set());
    setApplyResult(null);
    setAllowVerifiedOverwrite(false);
    try {
      const response = await fetch("/api/admin/zones/libanex-training", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sellerIds,
          orderLimit: requestedOrderLimit,
        }),
      });
      const data = await response.json();
      if (requestId !== previewRequestRef.current) return;
      if (!response.ok) throw new Error(errorMessage(data, "Preview failed"));
      if (data.mode !== "preview") throw new Error("Unexpected preview response");
      setPreview(data.preview);
      setSelectedKeys(
        new Set(
          data.preview.proposals
            .filter(
              (proposal: ZoneTrainingPreview["proposals"][number]) =>
                proposal.action === "create" || proposal.action === "update",
            )
            .map((proposal: ZoneTrainingPreview["proposals"][number]) => proposal.key),
        ),
      );
    } catch (caught) {
      if (requestId === previewRequestRef.current) {
        setError(caught instanceof Error ? caught.message : "Preview failed");
      }
    } finally {
      if (requestId === previewRequestRef.current) setPreviewLoading(false);
    }
  };

  const toggleProposal = (key: string) => {
    const proposal = preview?.proposals.find((item) => item.key === key);
    if (!proposal || !isSelectable(proposal) || applying) return;
    setSelectedKeys((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
    setApplyResult(null);
  };

  const selectActionable = (actionable: boolean) => {
    if (!preview || applying) return;
    setSelectedKeys(
      new Set(
        actionable
          ? preview.proposals.filter(isSelectable).map((proposal) => proposal.key)
          : [],
      ),
    );
    setApplyResult(null);
  };

  const applyReviewed = async () => {
    if (
      selectedKeys.size === 0 ||
      !preview ||
      applying ||
      previewLoading ||
      (preview.proposals.some(
        (proposal) =>
          proposal.action === "protected" &&
          selectedKeys.has(proposal.key) &&
          !allowVerifiedOverwrite,
      ))
    ) {
      return;
    }
    setApplying(true);
    setError("");
    setApplyResult(null);
    try {
      const response = await fetch(
        "/api/admin/zones/libanex-training/apply",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sellerIds: selectedSellerIds,
            proposalKeys: [...selectedKeys],
            orderLimit,
            allowVerifiedOverwrite,
          }),
        },
      );
      const data = await response.json();
      if (!response.ok) throw new Error(errorMessage(data, "Apply failed"));
      setApplyResult(data);
      setSelectedKeys(new Set());
      setAllowVerifiedOverwrite(false);
      if (data.created > 0 || data.updated > 0) onApplied();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Apply failed");
    } finally {
      setApplying(false);
    }
  };

  const selectableCount =
    preview?.proposals.filter(isSelectable).length ?? 0;
  const protectedCount =
    preview?.proposals.filter((proposal) => proposal.action === "protected")
      .length ?? 0;
  const hasUnconfirmedProtectedSelection =
    preview?.proposals.some(
      (proposal) =>
        proposal.action === "protected" &&
        selectedKeys.has(proposal.key) &&
        !allowVerifiedOverwrite,
    ) ?? false;

  const changeVerifiedOverwrite = (allow: boolean) => {
    setAllowVerifiedOverwrite(allow);
    if (!allow) {
      setSelectedKeys((current) =>
        new Set(
          [...current].filter(
            (key) =>
              preview?.proposals.find((proposal) => proposal.key === key)
                ?.action !== "protected",
          ),
        ),
      );
    }
    setApplyResult(null);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="libanex-zone-training-title"
        className="relative z-10 w-full max-w-5xl max-h-[92vh] overflow-y-auto rounded-2xl border border-cyan-500/20 bg-gray-900/95 p-6 shadow-[0_0_30px_rgba(6,182,212,0.15)]"
      >
        <div className="mb-5 flex items-start justify-between gap-4">
          <div>
            <h3 id="libanex-zone-training-title" className="text-lg font-semibold text-gray-100">
              Libanex Zone Training — Review First
            </h3>
            <p className="mt-1 text-sm text-gray-400">
              Reads orders without importing them. A locality needs at least {MIN_ZONE_TRAINING_VOTES} votes for one zone and a strict majority. Nothing is saved until you apply reviewed proposals.
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="text-gray-500 hover:text-gray-300">
            ✕
          </button>
        </div>

        <div className="grid gap-4 md:grid-cols-[1fr_180px]">
          <div>
            <label htmlFor="lx-zone-seller-search" className="mb-1.5 block text-xs font-medium text-gray-400">
              Find Libanex sellers
            </label>
            <input
              id="lx-zone-seller-search"
              value={sellerQuery}
              onChange={(event) => setSellerQuery(event.target.value)}
              placeholder="Business name, phone, or seller ID"
              disabled={applying}
              className="w-full rounded-lg border border-white/10 bg-white/5 px-4 py-2.5 text-sm text-gray-100 focus:border-cyan-500/50 focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="lx-zone-order-limit" className="mb-1.5 block text-xs font-medium text-gray-400">
              Order cap per seller
            </label>
            <select
              id="lx-zone-order-limit"
              value={orderLimit}
              onChange={(event) => {
                resetReview();
                setOrderLimit(Number(event.target.value));
              }}
              disabled={applying || previewLoading}
              className="w-full rounded-lg border border-white/10 bg-gray-800 px-3 py-2.5 text-sm text-gray-100"
            >
              {ORDER_LIMIT_OPTIONS.map((limit) => (
                <option key={limit} value={limit}>{limit.toLocaleString()}</option>
              ))}
            </select>
          </div>
        </div>

        <div className="mt-3 max-h-48 overflow-y-auto rounded-xl border border-white/10">
          {searching && sellers.length === 0 ? (
            <p className="p-4 text-sm text-gray-400">Loading sellers…</p>
          ) : sellers.length === 0 && searchLoaded ? (
            <p className="p-4 text-sm text-gray-400">No sellers found.</p>
          ) : (
            sellers.map((seller) => {
              const checked = selectedSellerIds.includes(seller.sellerId);
              return (
                <label key={seller.sellerId} className="flex cursor-pointer items-center gap-3 border-b border-white/5 px-4 py-2.5 last:border-0 hover:bg-white/5">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleSeller(seller.sellerId)}
                    disabled={applying || previewLoading}
                    className="h-4 w-4 accent-cyan-500"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm text-gray-200">{seller.businessName || "Unnamed seller"}</span>
                    <span className="block font-mono text-xs text-gray-500">Seller {seller.sellerId}</span>
                  </span>
                </label>
              );
            })
          )}
        </div>
        <p className="mt-2 text-xs text-gray-500">
          {selectedSellerIds.length} selected · {sellerTotal.toLocaleString()} sellers in this search (first 100 loaded).
        </p>

        <div className="mt-5 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={runPreview}
            disabled={searching || previewLoading || applying || selectedSellerIds.length === 0}
            className="rounded-lg bg-cyan-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-cyan-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {previewLoading
              ? "Reading orders…"
              : searching
                ? "Searching sellers…"
                : "Read & Preview Votes"}
          </button>
          <button type="button" onClick={onClose} className="rounded-lg border border-white/10 bg-white/5 px-4 py-2.5 text-sm text-gray-400 hover:bg-white/10">
            Close
          </button>
        </div>

        {error && <p className="mt-4 rounded-lg border border-red-500/30 bg-red-500/5 p-3 text-sm text-red-300">{error}</p>}

        {preview && (
          <div className="mt-6 space-y-5">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {[
                ["Orders read", preview.stats.ordersFetched],
                ["Localities", preview.stats.addressCount],
                ["Selectable", selectableCount],
                ["Conflicts", preview.conflicts.length],
              ].map(([label, value]) => (
                <div key={label} className="rounded-lg bg-white/5 p-3 text-center">
                  <div className="text-xl font-bold text-gray-100">{Number(value).toLocaleString()}</div>
                  <div className="mt-1 text-xs text-gray-500">{label}</div>
                </div>
              ))}
            </div>

            {preview.stats.orderLimitReached && (
              <p className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-sm text-amber-300">
                The order cap was reached. Use fewer sellers or a larger cap and preview again before applying.
              </p>
            )}
            {preview.warnings.map((warning) => (
              <p key={warning} className="text-xs text-amber-300/80">{warning}</p>
            ))}

            <div>
              <div className="mb-2 flex items-center justify-between gap-3">
                <h4 className="text-sm font-semibold text-gray-200">Review proposals</h4>
                <button type="button" onClick={() => selectActionable(true)} disabled={selectableCount === 0 || applying} className="text-xs text-cyan-400 hover:text-cyan-300 disabled:opacity-50">
                  Select all allowed
                </button>
              </div>
              <p className="mb-2 text-xs text-gray-500">Only filtered locality labels and aggregate counts are shown. Raw street addresses, customer names, and phone numbers are excluded.</p>
              <div className="max-h-80 space-y-2 overflow-y-auto pr-1">
                {preview.proposals.map((proposal) => {
                  const selected = selectedKeys.has(proposal.key);
                  const selectable = isSelectable(proposal);
                  return (
                    <label key={proposal.key} className={`flex items-start gap-3 rounded-lg border p-3 ${selected ? "border-cyan-500/40 bg-cyan-500/5" : "border-white/10 bg-white/[0.03]"} ${!selectable ? "opacity-70" : ""}`}>
                      <input type="checkbox" checked={selected} disabled={!selectable || applying} onChange={() => toggleProposal(proposal.key)} className="mt-1 h-4 w-4 accent-cyan-500" />
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium text-gray-200">{proposal.address}</span>
                          <span className="rounded bg-cyan-500/10 px-2 py-1 text-xs text-cyan-300">Zone {proposal.zoneName} · {proposal.votes}/{proposal.totalVotes} votes</span>
                        </span>
                        <span className="mt-1 block text-xs text-gray-500">
                          {proposal.action === "create" && "New verified mapping after apply"}
                          {proposal.action === "update" && `Update${proposal.existingZoneName ? ` from Zone ${proposal.existingZoneName}` : ""} and verify mapping`}
                          {proposal.action === "unchanged" && "Already verified with this zone"}
                          {proposal.action === "protected" && `Protected verified mapping${proposal.existingZoneName ? ` in Zone ${proposal.existingZoneName}` : ""}`}
                        </span>
                        {proposal.voteBreakdown.length > 1 && (
                          <span className="mt-1 block text-xs text-gray-500">Votes: {proposal.voteBreakdown.map((vote) => `${vote.zoneName}: ${vote.votes}`).join(" · ")}</span>
                        )}
                      </span>
                    </label>
                  );
                })}
                {preview.proposals.length === 0 && <p className="rounded-lg bg-white/5 p-4 text-sm text-gray-400">No locality reached the three-vote strict-majority rule.</p>}
              </div>
            </div>

            {preview.conflicts.length > 0 && (
              <details className="rounded-lg border border-amber-500/20 bg-amber-500/5 p-3">
                <summary className="cursor-pointer text-sm font-medium text-amber-300">Conflicts — {preview.conflicts.length} (never auto-applied)</summary>
                <div className="mt-3 max-h-56 space-y-2 overflow-y-auto">
                  {preview.conflicts.map((conflict) => (
                    <div key={conflict.key} className="rounded bg-black/20 p-2 text-xs text-gray-400">
                      <span className="text-gray-200">{conflict.address}</span> — {conflict.reason}
                      <span className="mt-1 block">{conflict.voteBreakdown.map((vote) => `${vote.zoneName}: ${vote.votes}`).join(" · ")}</span>
                    </div>
                  ))}
                </div>
              </details>
            )}

            {protectedCount > 0 && (
              <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-sm text-amber-200">
                <input type="checkbox" checked={allowVerifiedOverwrite} onChange={(event) => changeVerifiedOverwrite(event.target.checked)} disabled={applying} className="mt-1 h-4 w-4 accent-amber-500" />
                <span>Allow overwriting {protectedCount} existing verified mapping(s). This is risky and requires explicit confirmation.</span>
              </label>
            )}

            <div className="flex flex-wrap items-center gap-3 border-t border-white/10 pt-4">
              <button type="button" onClick={applyReviewed} disabled={applying || previewLoading || selectedKeys.size === 0 || hasUnconfirmedProtectedSelection} className="rounded-lg bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50">
                {applying ? "Rechecking & Applying…" : `Apply ${selectedKeys.size} Reviewed Proposal(s)`}
              </button>
              <button type="button" onClick={() => selectActionable(false)} disabled={applying} className="text-xs text-gray-500 hover:text-gray-300 disabled:opacity-50">Clear selection</button>
              <span className="text-xs text-gray-500">Apply recomputes votes and skips anything that changed.</span>
            </div>

            {applyResult && (
              <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-4 text-sm text-emerald-300">
                <p className="font-semibold">Apply finished</p>
                <p className="mt-1">Created {applyResult.created} · Updated {applyResult.updated} · Unchanged {applyResult.unchanged} · Skipped {applyResult.skipped.length}</p>
                {applyResult.warnings.map((warning) => <p key={warning} className="mt-1 text-xs text-amber-300">{warning}</p>)}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
