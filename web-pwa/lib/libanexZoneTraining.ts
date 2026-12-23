import { createHash } from "node:crypto";
import prisma from "@/lib/prisma";
import { normalizeAddress } from "@/lib/addressNormalizer";
import {
  ConcurrencyConflictError,
  withConcurrencyRetries,
} from "@/lib/concurrency";
import { libanexGet, type LibanexOrder } from "@/lib/libanexSync";
import {
  aggregateZoneTrainingVotes,
  toZoneTrainingPreview,
  type BuiltZoneTrainingAggregation,
  type ZoneTrainingPreview,
} from "@/lib/zoneTraining";

const SELLER_PAGE_SIZE = 100;
const ORDER_PAGE_SIZE = 500;
const DEFAULT_ORDER_LIMIT = 10_000;
const MAX_ORDER_LIMIT = 50_000;
const MAX_TOTAL_ORDERS = 100_000;
const MAX_SELLERS = 100;
const FALLBACK_ZONE = "99";

export class ZoneTrainingInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZoneTrainingInputError";
  }
}

const JUNK_LOCALITIES = new Set([
  "placeholder",
  "test",
  "tests",
  "n a",
  "na",
  "none",
  "null",
  "unknown",
  "غير",
  "غير محدد",
  "مجهول",
  "awbs",
  "awb",
  "jett",
  "jett delivery",
  "pickup",
  "branch",
  "office",
  "warehouse",
  "store",
]);

export interface LibanexZoneTrainingSeller {
  sellerId: string;
  businessName: string;
}

interface BuiltZoneTrainingPreview
  extends Omit<ZoneTrainingPreview, "proposals" | "conflicts" | "belowThreshold"> {
  proposals: BuiltZoneTrainingAggregation["proposals"];
  conflicts: BuiltZoneTrainingAggregation["conflicts"];
  belowThreshold: BuiltZoneTrainingAggregation["belowThreshold"];
  sellerIds: string[];
  orderLimit: number;
}

export interface ZoneTrainingApplyResult {
  success: true;
  created: number;
  updated: number;
  unchanged: number;
  skipped: string[];
  warnings: string[];
}

function cleanText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (
    typeof value === "number" ||
    typeof value === "bigint" ||
    typeof value === "boolean"
  ) {
    return String(value).trim();
  }
  return "";
}

function reviewScopeFor(sellerIds: string[], orderLimit: number): string {
  return JSON.stringify([sellerIds, orderLimit]);
}

interface ReviewedMappingState {
  id: string;
  rawAddress: string;
  zoneId: string;
  occurrenceCount: number;
  isVerified: boolean;
  updatedAt: Date;
}

function mappingMatchesProposal(
  current: ReviewedMappingState | undefined,
  proposal: BuiltZoneTrainingAggregation["proposals"][number],
): boolean {
  if (proposal.action === "create") return current === undefined;
  if (!current) return false;
  return (
    current.id === proposal.existingMappingId &&
    current.rawAddress === proposal.existingRawAddress &&
    current.zoneId === proposal.existingZoneId &&
    current.occurrenceCount === proposal.existingOccurrenceCount &&
    current.isVerified === proposal.existingIsVerified &&
    current.updatedAt.getTime() === proposal.existingUpdatedAt
  );
}

function isSafeLocality(value: string): boolean {
  const normalized = normalizeAddress(value);
  if (normalized.length < 3 || JUNK_LOCALITIES.has(normalized)) return false;
  if (/\d/.test(normalized)) return false;
  if (normalized.split(" ").length > 4 || normalized.length > 40) return false;

  const compact = normalized.replace(/\s/g, "");
  return compact.length > 0 && new Set(compact).size > 1;
}

/**
 * Prefer Libanex's explicit city. If it is missing, use only a short,
 * locality-like address value. Full street addresses and phone-like values
 * are excluded rather than being shown in the administrator review dialog.
 */
export function localityFromLibanexOrder(
  order: Pick<LibanexOrder, "address" | "city">,
): string {
  const city = cleanText(order.city);
  if (city && isSafeLocality(city)) return city;

  const address = cleanText(order.address);
  return isSafeLocality(address) ? address : "";
}

function previewLocalityLabel(
  order: Pick<LibanexOrder, "address" | "city">,
  locality: string,
): string {
  const city = cleanText(order.city);
  if (
    city &&
    isSafeLocality(city) &&
    normalizeAddress(city) === normalizeAddress(locality)
  ) {
    return city;
  }

  // An address fallback can be a street rather than a city. Use a stable,
  // non-reversible label instead of returning any part of that raw value.
  const fingerprint = createHash("sha256")
    .update(normalizeAddress(locality))
    .digest("hex")
    .slice(0, 12)
    .toUpperCase();
  return `Locality ${fingerprint}`;
}

function normalizeSellerId(value: unknown): string {
  if (typeof value !== "string") {
    throw new ZoneTrainingInputError("Each seller ID must be a string.");
  }
  const sellerId = value.trim();
  if (!sellerId || sellerId.length > 40) {
    throw new ZoneTrainingInputError(
      "Each seller ID must be a non-empty value of at most 40 characters.",
    );
  }
  return sellerId;
}

async function fetchSellers(
  query = "",
  tryNumericId = true,
): Promise<{ sellers: LibanexZoneTrainingSeller[]; total: number }> {
  const numericSellerId = tryNumericId && /^\d+$/.test(query) ? query : "";
  const sellers: LibanexZoneTrainingSeller[] = [];
  const seen = new Set<string>();
  let offset = 0;
  let total = 0;

  while (sellers.length < MAX_SELLERS) {
    const limit = Math.min(SELLER_PAGE_SIZE, MAX_SELLERS - sellers.length);
    const body = await libanexGet("sellers.php", {
      limit: String(limit),
      offset: String(offset),
      ...(numericSellerId
        ? { seller_id: numericSellerId }
        : query
          ? { q: query }
          : {}),
    });
    const rows = Array.isArray(body.data) ? body.data : [];
    const parsedTotal = Number(
      body.pagination?.total ?? sellers.length + rows.length,
    );
    total =
      Number.isFinite(parsedTotal) && parsedTotal >= 0
        ? parsedTotal
        : sellers.length + rows.length;

    let newRows = 0;
    for (const row of rows) {
      if (sellers.length >= MAX_SELLERS) break;
      const sellerId = cleanText(row.seller_id);
      if (!sellerId || seen.has(sellerId)) continue;
      seen.add(sellerId);
      sellers.push({
        sellerId,
        businessName: cleanText(row.business_name),
      });
      newRows++;
    }

    const returned = Number(body.pagination?.returned ?? rows.length);
    if (
      !Number.isFinite(returned) ||
      returned < limit ||
      rows.length === 0 ||
      newRows === 0
    ) {
      break;
    }
    offset += Math.max(returned, rows.length);
  }

  // Match the existing seller picker: an unknown numeric query may be a
  // business-name/phone search rather than a seller ID.
  if (numericSellerId && sellers.length === 0 && tryNumericId) {
    return fetchSellers(query, false);
  }

  return { sellers, total };
}

async function fetchOrders(
  sellerId: string,
  orderLimit: number,
): Promise<{ orders: LibanexOrder[]; limitReached: boolean }> {
  const orders: LibanexOrder[] = [];
  const seenOrderIds = new Set<string>();
  let limitReached = false;

  for (let offset = 0; offset < orderLimit; ) {
    const limit = Math.min(ORDER_PAGE_SIZE, orderLimit - offset);
    const body = await libanexGet("orders.php", {
      seller_id: sellerId,
      limit: String(limit),
      offset: String(offset),
    });
    const rows = (Array.isArray(body.data) ? body.data : []) as LibanexOrder[];
    let newRows = 0;

    for (const order of rows) {
      if (orders.length >= orderLimit) break;
      if (!order.order_id || seenOrderIds.has(order.order_id)) continue;
      seenOrderIds.add(order.order_id);
      orders.push(order);
      newRows++;
    }

    const returned = Number(body.pagination?.returned ?? rows.length);
    if (
      !Number.isFinite(returned) ||
      returned < limit ||
      rows.length === 0 ||
      newRows === 0 ||
      orders.length >= orderLimit
    ) {
      limitReached = orders.length >= orderLimit;
      break;
    }
    offset += Math.max(returned, rows.length);
  }

  return { orders, limitReached };
}

function validateOrderLimit(value: unknown): number {
  if (value === undefined) return DEFAULT_ORDER_LIMIT;
  if (typeof value !== "number" && typeof value !== "string") {
    throw new ZoneTrainingInputError(
      `orderLimit must be an integer from 1 to ${MAX_ORDER_LIMIT}.`,
    );
  }
  const limit = Number(value);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_ORDER_LIMIT) {
    throw new ZoneTrainingInputError(
      `orderLimit must be an integer from 1 to ${MAX_ORDER_LIMIT}.`,
    );
  }
  return limit;
}

function validateSellerIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new ZoneTrainingInputError("Select at least one Libanex seller.");
  }
  if (value.length > MAX_SELLERS) {
    throw new ZoneTrainingInputError(
      `A run can use at most ${MAX_SELLERS} sellers.`,
    );
  }
  const sellerIds = [...new Set(value.map(normalizeSellerId))].sort();
  if (sellerIds.length > MAX_SELLERS) {
    throw new ZoneTrainingInputError(
      `A run can use at most ${MAX_SELLERS} unique sellers.`,
    );
  }
  return sellerIds;
}

function validateProposalKeys(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new ZoneTrainingInputError(
      "Select at least one reviewed proposal to apply.",
    );
  }
  if (value.length > 5_000) {
    throw new ZoneTrainingInputError(
      "A single apply run can contain at most 5,000 proposals.",
    );
  }
  if (value.some((key) => typeof key !== "string")) {
    throw new ZoneTrainingInputError("Proposal keys must be strings.");
  }
  const proposalKeys = [...new Set(value.map((key) => key.trim()))];
  if (proposalKeys.some((key) => !key || key.length > 100)) {
    throw new ZoneTrainingInputError(
      "One or more proposal keys are invalid. Run the preview again.",
    );
  }
  return proposalKeys;
}

function toPreview(
  preview: BuiltZoneTrainingPreview,
): ZoneTrainingPreview {
  return toZoneTrainingPreview(preview);
}

async function buildPreview(
  sellerIds: string[],
  orderLimit: number,
): Promise<BuiltZoneTrainingPreview> {
  const totalOrderCap = Math.min(
    MAX_TOTAL_ORDERS,
    orderLimit * sellerIds.length,
  );
  const [zones, existingMappingRows] = await Promise.all([
    prisma.zone.findMany({ select: { id: true, name: true } }),
    prisma.zoneMapping.findMany({
      select: {
        id: true,
        rawAddress: true,
        normalizedAddress: true,
        zoneId: true,
        occurrenceCount: true,
        isVerified: true,
        updatedAt: true,
      },
    }),
  ]);
  const existingMappings = existingMappingRows.map((mapping) => ({
    id: mapping.id,
    rawAddress: mapping.rawAddress,
    normalizedAddress: mapping.normalizedAddress,
    zoneId: mapping.zoneId,
    occurrenceCount: mapping.occurrenceCount,
    isVerified: mapping.isVerified,
    updatedAt: mapping.updatedAt.getTime(),
  }));
  const zonesByName = new Map(
    zones.map((zone) => [zone.name.trim().toLocaleLowerCase(), zone] as const),
  );
  const fallbackZoneId = zones.find(
    (zone) => zone.name.trim() === FALLBACK_ZONE,
  )?.id;
  const warnings: string[] = [];
  const rows: {
    address: string;
    displayAddress: string;
    normalizedAddress: string;
    zoneName: string;
  }[] = [];
  let ordersFetched = 0;
  let sellersScanned = 0;
  let orderLimitReached = false;
  let skippedUnknownZones = 0;
  let skippedInvalidLocalities = 0;

  for (const sellerId of sellerIds) {
    const remaining = totalOrderCap - ordersFetched;
    if (remaining <= 0) {
      orderLimitReached = true;
      break;
    }

    const sellerLimit = Math.min(orderLimit, remaining);
    const result = await fetchOrders(sellerId, sellerLimit);
    sellersScanned++;
    ordersFetched += result.orders.length;
    orderLimitReached = orderLimitReached || result.limitReached;

    for (const order of result.orders) {
      const address = localityFromLibanexOrder(order);
      const rawZone = cleanText(order.zone);
      const zone = zonesByName.get(rawZone.toLocaleLowerCase());

      if (
        !rawZone ||
        rawZone === FALLBACK_ZONE ||
        (fallbackZoneId !== undefined && zone?.id === fallbackZoneId)
      ) {
        continue;
      }
      if (!address) {
        skippedInvalidLocalities++;
        continue;
      }
      if (!zone) {
        skippedUnknownZones++;
        continue;
      }

      rows.push({
        address,
        displayAddress: previewLocalityLabel(order, address),
        normalizedAddress: normalizeAddress(address),
        zoneName: zone.name,
      });
    }
  }

  if (orderLimitReached) {
    warnings.push(
      `The order cap was reached. This preview is incomplete; increase the per-seller limit in smaller seller batches for complete coverage.`,
    );
  }
  if (skippedUnknownZones > 0) {
    warnings.push(
      `${skippedUnknownZones} order(s) had a zone that does not exactly match a current PWA zone and were excluded.`,
    );
  }
  if (skippedInvalidLocalities > 0) {
    warnings.push(
      `${skippedInvalidLocalities} order(s) had no safe locality label and were excluded.`,
    );
  }

  const aggregation = aggregateZoneTrainingVotes(
    rows,
    zones,
    existingMappings,
    reviewScopeFor(sellerIds, orderLimit),
  );
  return {
    ...aggregation,
    stats: {
      ...aggregation.stats,
      sellersScanned,
      ordersFetched,
      orderLimitReached,
    },
    warnings,
    sellerIds,
    orderLimit,
  };
}

export async function previewLibanexZoneTraining(input: {
  sellerIds?: unknown;
  sellerQuery?: unknown;
  orderLimit?: unknown;
}): Promise<
  | { mode: "sellers"; sellers: LibanexZoneTrainingSeller[]; total: number }
  | { mode: "preview"; preview: ZoneTrainingPreview }
> {
  if (input.sellerIds === undefined) {
    const query = cleanText(input.sellerQuery).slice(0, 100);
    const result = await fetchSellers(query);
    return { mode: "sellers", ...result };
  }

  const sellerIds = validateSellerIds(input.sellerIds);
  const orderLimit = validateOrderLimit(input.orderLimit);
  const preview = await buildPreview(sellerIds, orderLimit);
  return { mode: "preview", preview: toPreview(preview) };
}

export async function applyLibanexZoneTraining(input: {
  sellerIds: unknown;
  proposalKeys: unknown;
  allowVerifiedOverwrite: unknown;
  orderLimit?: unknown;
}): Promise<ZoneTrainingApplyResult> {
  const sellerIds = validateSellerIds(input.sellerIds);
  const proposalKeys = validateProposalKeys(input.proposalKeys);
  const orderLimit = validateOrderLimit(input.orderLimit);
  if (typeof input.allowVerifiedOverwrite !== "boolean") {
    throw new ZoneTrainingInputError(
      "allowVerifiedOverwrite must be explicitly true or false.",
    );
  }

  // Recompute from current Libanex data using the same bounded scope as the
  // preview. Browser-supplied zones, addresses and vote counts are never used.
  const preview = await buildPreview(sellerIds, orderLimit);
  const reviewed = new Set(proposalKeys);
  const selected = preview.proposals.filter((proposal) =>
    reviewed.has(proposal.key),
  );
  const missing = proposalKeys.filter(
    (key) => !preview.proposals.some((proposal) => proposal.key === key),
  );
  const warnings = [...preview.warnings];

  if (missing.length > 0) {
    warnings.push(
      `${missing.length} reviewed proposal(s) changed or are outside the current fetch scope. They were not written; run a new preview.`,
    );
  }

  const protectedKeys = selected
    .filter(
      (proposal) =>
        proposal.action === "protected" && !input.allowVerifiedOverwrite,
    )
    .map((proposal) => proposal.key);
  const protectedKeySet = new Set(protectedKeys);
  const applicable = selected.filter(
    (proposal) =>
      proposal.action === "create" ||
      proposal.action === "update" ||
      // Unchanged rows are revalidated in the transaction but never written.
      proposal.action === "unchanged" ||
      (input.allowVerifiedOverwrite && proposal.action === "protected"),
  );
  const missingKeys = new Set(missing);
  const skipped = new Set<string>([
    ...missing,
    ...protectedKeys,
  ]);
  let created = 0;
  let updated = 0;
  let unchanged = 0;

  if (applicable.length > 0) {
    const result = await withConcurrencyRetries(async () =>
      prisma.$transaction(async (tx) => {
        const currentZones = await tx.zone.findMany({
          select: { id: true },
        });
        const validZoneIds = new Set(currentZones.map((zone) => zone.id));
        const currentMappings = await tx.zoneMapping.findMany({
          where: {
            normalizedAddress: {
              in: applicable.map((proposal) => proposal.normalizedAddress),
            },
          },
          select: {
            id: true,
            rawAddress: true,
            normalizedAddress: true,
            zoneId: true,
            occurrenceCount: true,
            isVerified: true,
            updatedAt: true,
          },
        });
        const mappingsByAddress = new Map(
          currentMappings.map(
            (mapping) => [mapping.normalizedAddress, mapping] as const,
          ),
        );
        const run = {
          created: 0,
          updated: 0,
          unchanged: 0,
          skipped: [] as string[],
        };

        for (const proposal of applicable) {
          if (!validZoneIds.has(proposal.zoneId)) {
            run.skipped.push(proposal.key);
            continue;
          }

          const current = mappingsByAddress.get(proposal.normalizedAddress);
          if (!mappingMatchesProposal(current, proposal)) {
            run.skipped.push(proposal.key);
            continue;
          }

          if (proposal.action === "unchanged") {
            if (current?.isVerified && current.zoneId === proposal.zoneId) {
              run.unchanged++;
            } else {
              run.skipped.push(proposal.key);
            }
            continue;
          }

          if (current?.isVerified && !input.allowVerifiedOverwrite) {
            run.skipped.push(proposal.key);
            continue;
          }

          if (current) {
            // Compare-and-swap: if another request changed the mapping after
            // this transaction read it, retry rather than overwriting it.
            const changed = await tx.zoneMapping.updateMany({
              where: {
                id: current.id,
                rawAddress: current.rawAddress,
                zoneId: current.zoneId,
                occurrenceCount: current.occurrenceCount,
                isVerified: current.isVerified,
                updatedAt: current.updatedAt,
              },
              data: {
                rawAddress: proposal.storageAddress,
                zoneId: proposal.zoneId,
                occurrenceCount: {
                  increment: proposal.votes,
                },
                // Reviewed proposals become verified so the existing matcher
                // can use them. Verified overwrite is a separate explicit choice.
                isVerified: true,
              },
            });
            if (changed.count !== 1) {
              throw new ConcurrencyConflictError(
                "Zone mapping changed during Libanex training apply.",
              );
            }
            run.updated++;
          } else {
            await tx.zoneMapping.create({
              data: {
                rawAddress: proposal.storageAddress,
                normalizedAddress: proposal.normalizedAddress,
                zoneId: proposal.zoneId,
                occurrenceCount: proposal.votes,
                isVerified: true,
              },
            });
            run.created++;
          }
        }

        return run;
      }),
    );
    created = result.created;
    updated = result.updated;
    unchanged += result.unchanged;
    for (const key of result.skipped) skipped.add(key);
  }

  if (protectedKeys.length > 0) {
    warnings.push(
      `${protectedKeys.length} verified mapping(s) were protected. Enable explicit verified overwrite to include them.`,
    );
  }
  const staleKeys = [...skipped].filter(
    (key) => !missingKeys.has(key) && !protectedKeySet.has(key),
  );
  if (staleKeys.length > 0) {
    warnings.push(
      `${staleKeys.length} mapping(s) changed or became invalid during apply and were skipped. Run a new preview to review them.`,
    );
  }

  return {
    success: true,
    created,
    updated,
    unchanged,
    skipped: [...skipped],
    warnings,
  };
}
