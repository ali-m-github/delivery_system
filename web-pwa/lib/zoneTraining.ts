export const MIN_ZONE_TRAINING_VOTES = 3;

export interface ZoneTrainingZone {
  id: string;
  name: string;
}

export interface ExistingZoneTrainingMapping {
  id: string;
  rawAddress: string;
  normalizedAddress: string;
  zoneId: string;
  occurrenceCount: number;
  isVerified: boolean;
  /** Milliseconds since epoch; keeps this pure module independent of Prisma. */
  updatedAt: number;
}

export interface ZoneTrainingVoteRow {
  /** Filtered locality used for the stored rawAddress value. */
  address: string;
  /** Optional shortened locality label shown only in the review UI. */
  displayAddress?: string;
  /** Normalized locality used only as the internal grouping/mapping key. */
  normalizedAddress: string;
  /** The existing local zone name. */
  zoneName: string;
}

export interface ZoneTrainingVote {
  zoneId: string;
  zoneName: string;
  votes: number;
}

export type ZoneTrainingAction =
  | "create"
  | "update"
  | "unchanged"
  | "protected";

export interface ZoneTrainingProposal {
  /** Compact key bound to the exact reviewed votes and mapping state. */
  key: string;
  /** Filtered city/locality label, never a full street address. */
  address: string;
  zoneId: string;
  zoneName: string;
  votes: number;
  totalVotes: number;
  voteBreakdown: ZoneTrainingVote[];
  action: ZoneTrainingAction;
  existingMappingId?: string;
  existingZoneId?: string;
  existingZoneName?: string;
  existingIsVerified?: boolean;
  existingOccurrenceCount?: number;
}

export interface ZoneTrainingConflict {
  key: string;
  /** Filtered city/locality label, never a full street address. */
  address: string;
  totalVotes: number;
  voteBreakdown: ZoneTrainingVote[];
  reason: string;
}

export interface ZoneTrainingBelowThreshold {
  key: string;
  /** Filtered city/locality label, never a full street address. */
  address: string;
  totalVotes: number;
}

/** Browser-safe preview shape. Normalized addresses are deliberately excluded. */
export interface ZoneTrainingPreview {
  proposals: ZoneTrainingProposal[];
  conflicts: ZoneTrainingConflict[];
  belowThreshold: ZoneTrainingBelowThreshold[];
  stats: {
    addressCount: number;
    validVotes: number;
    sellersScanned: number;
    ordersFetched: number;
    orderLimitReached: boolean;
  };
  warnings: string[];
}

export interface ZoneTrainingAggregation {
  proposals: ZoneTrainingProposal[];
  conflicts: ZoneTrainingConflict[];
  belowThreshold: ZoneTrainingBelowThreshold[];
  stats: {
    addressCount: number;
    validVotes: number;
  };
}

/** Internal aggregation result retains normalized addresses for server-side writes. */
export interface BuiltZoneTrainingAggregation {
  proposals: Array<
    ZoneTrainingProposal & {
      normalizedAddress: string;
      storageAddress: string;
      /** Server-only reviewed state; explicitly omitted from preview DTOs. */
      existingRawAddress?: string;
      existingUpdatedAt?: number;
    }
  >;
  conflicts: Array<ZoneTrainingConflict & { normalizedAddress: string }>;
  belowThreshold: Array<
    ZoneTrainingBelowThreshold & { normalizedAddress: string }
  >;
  stats: ZoneTrainingAggregation["stats"];
}

/**
 * Build the only preview shape that may cross the server/browser boundary.
 * Internal normalized/storage addresses and reviewed mapping timestamps are
 * deliberately omitted rather than relying on callers to remember a subset.
 */
export function toZoneTrainingPreview(
  preview: BuiltZoneTrainingAggregation & {
    stats: ZoneTrainingPreview["stats"];
    warnings: string[];
  },
): ZoneTrainingPreview {
  return {
    proposals: preview.proposals.map((proposal) => ({
      key: proposal.key,
      address: proposal.address,
      zoneId: proposal.zoneId,
      zoneName: proposal.zoneName,
      votes: proposal.votes,
      totalVotes: proposal.totalVotes,
      voteBreakdown: proposal.voteBreakdown,
      action: proposal.action,
      existingMappingId: proposal.existingMappingId,
      existingZoneId: proposal.existingZoneId,
      existingZoneName: proposal.existingZoneName,
      existingIsVerified: proposal.existingIsVerified,
      existingOccurrenceCount: proposal.existingOccurrenceCount,
    })),
    conflicts: preview.conflicts.map((conflict) => ({
      key: conflict.key,
      address: conflict.address,
      totalVotes: conflict.totalVotes,
      voteBreakdown: conflict.voteBreakdown,
      reason: conflict.reason,
    })),
    belowThreshold: preview.belowThreshold.map((row) => ({
      key: row.key,
      address: row.address,
      totalVotes: row.totalVotes,
    })),
    stats: preview.stats,
    warnings: preview.warnings,
  };
}

interface MutableAddressVotes {
  normalizedAddress: string;
  rawForms: Map<string, number>;
  displayForms: Map<string, number>;
  zoneVotes: Map<string, ZoneTrainingVote>;
  totalVotes: number;
}

function compareVotes(a: ZoneTrainingVote, b: ZoneTrainingVote): number {
  return b.votes - a.votes || a.zoneName.localeCompare(b.zoneName);
}

function mostFrequentRawForm(rawForms: Map<string, number>): string {
  return [...rawForms.entries()].sort(
    ([aAddress, aCount], [bAddress, bCount]) =>
      bCount - aCount ||
      aAddress.length - bAddress.length ||
      aAddress.localeCompare(bAddress),
  )[0]?.[0] ?? "";
}

function makeVoteBreakdown(
  zoneVotes: Map<string, ZoneTrainingVote>,
): ZoneTrainingVote[] {
  return [...zoneVotes.values()].sort(compareVotes);
}

/**
 * Create a compact review token. Two independent 32-bit hashes make accidental
 * collisions very unlikely; apply still recomputes and validates the complete
 * proposal, so this is a review identifier rather than a security control.
 */
function makeReviewKey(value: string): string {
  let first = 2166136261;
  let second = 324508639;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    first = Math.imul(first ^ code, 16777619) >>> 0;
    second = Math.imul(second ^ code, 2246822519) >>> 0;
    second = (second ^ (code << 3)) >>> 0;
  }
  return `zt_${first.toString(36)}_${second.toString(36)}_${value.length.toString(36)}`;
}

/**
 * Aggregate already-filtered Libanex rows into reviewable zone mappings.
 *
 * A proposal is automatic only when its winning zone has at least three votes
 * and a strict majority of all valid votes for that normalized address. Mixed
 * or tied addresses are returned as conflicts rather than being guessed.
 */
export function aggregateZoneTrainingVotes(
  rows: ZoneTrainingVoteRow[],
  zones: ZoneTrainingZone[],
  existingMappings: ExistingZoneTrainingMapping[],
  reviewScope = "",
): BuiltZoneTrainingAggregation {
  const zonesByName = new Map(
    zones.map((zone) => [zone.name.toLocaleLowerCase(), zone] as const),
  );
  const zonesById = new Map(zones.map((zone) => [zone.id, zone] as const));
  const existingByAddress = new Map(
    existingMappings.map((mapping) => [mapping.normalizedAddress, mapping] as const),
  );
  const addresses = new Map<string, MutableAddressVotes>();

  for (const row of rows) {
    const zone = zonesByName.get(row.zoneName.toLocaleLowerCase());
    if (!zone || !row.normalizedAddress) continue;

    let aggregate = addresses.get(row.normalizedAddress);
    if (!aggregate) {
      aggregate = {
        normalizedAddress: row.normalizedAddress,
        rawForms: new Map(),
        displayForms: new Map(),
        zoneVotes: new Map(),
        totalVotes: 0,
      };
      addresses.set(row.normalizedAddress, aggregate);
    }

    aggregate.rawForms.set(
      row.address,
      (aggregate.rawForms.get(row.address) ?? 0) + 1,
    );
    const displayAddress = row.displayAddress ?? row.address;
    aggregate.displayForms.set(
      displayAddress,
      (aggregate.displayForms.get(displayAddress) ?? 0) + 1,
    );
    const existingVote = aggregate.zoneVotes.get(zone.id);
    aggregate.zoneVotes.set(zone.id, {
      zoneId: zone.id,
      zoneName: zone.name,
      votes: (existingVote?.votes ?? 0) + 1,
    });
    aggregate.totalVotes++;
  }

  const proposals: BuiltZoneTrainingAggregation["proposals"] = [];
  const conflicts: BuiltZoneTrainingAggregation["conflicts"] = [];
  const belowThreshold: BuiltZoneTrainingAggregation["belowThreshold"] = [];
  let validVotes = 0;

  for (const aggregate of addresses.values()) {
    validVotes += aggregate.totalVotes;
    const storageAddress = mostFrequentRawForm(aggregate.rawForms);
    const address = mostFrequentRawForm(aggregate.displayForms);
    const voteBreakdown = makeVoteBreakdown(aggregate.zoneVotes);
    const winner = voteBreakdown[0];
    const tiedForFirst =
      voteBreakdown.length > 1 && voteBreakdown[1].votes === winner.votes;
    const hasStrictMajority = winner.votes * 2 > aggregate.totalVotes;
    const key = aggregate.normalizedAddress;
    const reviewKey = makeReviewKey(
      JSON.stringify([
        reviewScope,
        key,
        winner.zoneId,
        winner.votes,
        aggregate.totalVotes,
        voteBreakdown.map((vote) => [vote.zoneId, vote.votes]),
      ]),
    );

    if (
      winner.votes < MIN_ZONE_TRAINING_VOTES ||
      tiedForFirst ||
      !hasStrictMajority
    ) {
      const isConflict =
        aggregate.totalVotes >= MIN_ZONE_TRAINING_VOTES &&
        (voteBreakdown.length > 1 || winner.votes >= MIN_ZONE_TRAINING_VOTES);

      if (isConflict) {
        conflicts.push({
          key: reviewKey,
          normalizedAddress: key,
          address,
          totalVotes: aggregate.totalVotes,
          voteBreakdown,
          reason: tiedForFirst
            ? "Two or more zones are tied for the leading vote count."
            : winner.votes < MIN_ZONE_TRAINING_VOTES
              ? "No zone has reached three votes."
              : "The leading zone does not have a strict majority.",
        });
      } else {
        belowThreshold.push({
          key: reviewKey,
          normalizedAddress: key,
          address,
          totalVotes: aggregate.totalVotes,
        });
      }
      continue;
    }

    const existing = existingByAddress.get(key);
    const existingZone = existing
      ? zonesById.get(existing.zoneId)
      : undefined;
    const proposalKey = makeReviewKey(
      JSON.stringify([
        reviewScope,
        key,
        storageAddress,
        winner.zoneId,
        winner.votes,
        aggregate.totalVotes,
        voteBreakdown.map((vote) => [vote.zoneId, vote.votes]),
        existing?.id ?? null,
        existing?.zoneId ?? null,
        existing?.isVerified ?? null,
        existing?.occurrenceCount ?? null,
        existing?.rawAddress ?? null,
        existing?.updatedAt ?? null,
      ]),
    );
    let action: ZoneTrainingAction = "create";
    if (existing) {
      if (existing.zoneId === winner.zoneId && existing.isVerified) {
        action = "unchanged";
      } else if (existing.isVerified) {
        action = "protected";
      } else {
        // An administrator-reviewed Libanex proposal can verify an existing
        // unverified mapping, even when its zone is already correct.
        action = "update";
      }
    }

    proposals.push({
      key: proposalKey,
      normalizedAddress: key,
      storageAddress,
      address,
      zoneId: winner.zoneId,
      zoneName: winner.zoneName,
      votes: winner.votes,
      totalVotes: aggregate.totalVotes,
      voteBreakdown,
      action,
      ...(existing
        ? {
            existingMappingId: existing.id,
            existingZoneId: existing.zoneId,
            existingZoneName: existingZone?.name,
            existingIsVerified: existing.isVerified,
            existingOccurrenceCount: existing.occurrenceCount,
            existingRawAddress: existing.rawAddress,
            existingUpdatedAt: existing.updatedAt,
          }
        : {}),
    });
  }

  const byVotes = (
    a: { key: string; votes?: number; totalVotes: number; address: string },
    b: { key: string; votes?: number; totalVotes: number; address: string },
  ) =>
    (b.votes ?? b.totalVotes) - (a.votes ?? a.totalVotes) ||
    a.address.localeCompare(b.address) ||
    a.key.localeCompare(b.key);

  proposals.sort(byVotes);
  conflicts.sort(byVotes);
  belowThreshold.sort(byVotes);

  return {
    proposals,
    conflicts,
    belowThreshold,
    stats: { addressCount: addresses.size, validVotes },
  };
}
