/**
 * Order money validation — single source of truth.
 *
 * Why this module exists
 * ----------------------
 * An order's `amountUsd` / `amountLbp` is the value the driver settles at the
 * customer's door, and `collectedUsd` / `collectedLbp` is what was actually
 * settled. Both pairs may now be NEGATIVE, which represents money paid OUT
 * instead of collected (refunding a customer and taking the parcel back, or
 * collecting parcels for a merchant while paying their supplier on their
 * behalf).
 *
 * The negative is intentional and every ledger consumer already handles it:
 *   · driver payout  → netUsd = totalUsd − commissionUsd
 *                      (−24 − 1.50 → the driver owes 25.50 LESS; he fronted the
 *                      24 from his own cash and still earns his per-parcel rate)
 *   · merchant stmt  → netUsd = totalUsd − shippingUsd
 *                      (−24 − 4 → the merchant is debited 24 PLUS his zone rate)
 * Commission is a flat per-parcel rate and never reads `amountUsd`, so a signed
 * order value can neither inflate nor invert anyone's commission.
 *
 * What stays protected
 * --------------------
 *   · DRIVER and MERCHANT actors may NEVER write a negative. A merchant must not
 *     be able to credit themselves, and the driver bulk/scan paths must not mint
 *     credits — only staff with ORDERS_FINANCIAL (ADMIN bypasses) may.
 *   · `extraShipping` remains a non-negative surcharge.
 *   · The two currencies of a pair must not carry opposite signs, so a −24 USD
 *     row can never silently pair with a +50,000 LBP row.
 *   · Every negative save requires a reason, which is written to the order
 *     history so the entry is explainable months later.
 */

import type { AuthenticatedUser } from "@/lib/server-permissions";
import { hasPermission } from "@/lib/permissions";

/** Money fields that may legitimately be negative for staff. */
export const SIGNED_MONEY_FIELDS = [
  "amountUsd",
  "amountLbp",
  "collectedUsd",
  "collectedLbp",
] as const;

/** Money fields that must always stay non-negative. */
export const UNSIGNED_MONEY_FIELDS = ["extraShipping"] as const;

export type SignedMoneyField = (typeof SIGNED_MONEY_FIELDS)[number];
export type MoneyField =
  | SignedMoneyField
  | (typeof UNSIGNED_MONEY_FIELDS)[number];

export const ALL_MONEY_FIELDS: readonly MoneyField[] = [
  ...SIGNED_MONEY_FIELDS,
  ...UNSIGNED_MONEY_FIELDS,
];

/**
 * Preset reasons offered by the UI dropdown. The server accepts any of these
 * verbatim, or any free-text reason of at least MIN_REASON_LENGTH characters
 * (so an import/CSV path or a future UI option is not silently rejected).
 */
export const MONEY_REASON_PRESETS = [
  "Refund to customer",
  "Paid on behalf of merchant",
  "Customer overpaid — returning balance",
  "Correction",
] as const;

export const MIN_MONEY_REASON_LENGTH = 3;
export const MAX_MONEY_REASON_LENGTH = 300;

/**
 * Parse a value coming from JSON / a form / a spreadsheet into a finite number.
 * Returns `null` for anything that is not a usable number (empty string,
 * `null`, `undefined`, `NaN`, `Infinity`).
 */
export function parseFiniteNumber(value: unknown): number | null {
  let num: number;
  if (typeof value === "number") {
    num = value;
  } else if (typeof value === "string" && value.trim() !== "") {
    num = parseFloat(value);
  } else {
    return null;
  }
  return Number.isFinite(num) ? num : null;
}

/** True when a reason string is usable (after trimming). */
export function isValidMoneyReason(reason: unknown): boolean {
  if (typeof reason !== "string") return false;
  const trimmed = reason.trim();
  return (
    trimmed.length >= MIN_MONEY_REASON_LENGTH &&
    trimmed.length <= MAX_MONEY_REASON_LENGTH
  );
}

export type OrderMoneyValidationInput = {
  /** Raw incoming body/row values, keyed by field name. */
  values: Record<string, unknown>;
  /**
   * Whether this actor may store negative money. Compute it as
   * `allowedFields === STAFF_UPDATABLE_FIELDS` in the order routes (the
   * staff/ADMIN path), or `role !== "DRIVER" && role !== "MERCHANT"` where no
   * whitelist is in play.
   */
  allowSigned: boolean;
  /**
   * When true, a negative value additionally requires the ORDERS_FINANCIAL
   * permission (ADMIN bypasses inside `hasPermission`). Used by the create
   * path, which is gated on ORDERS_CREATE rather than a field whitelist.
   */
  requireFinancialForSigned?: boolean;
  /**
   * Narrow exception for a DRIVER delivering an order the office already
   * marked as a payout. The driver settles from his own cash, so he must be
   * able to record a NEGATIVE `collectedUsd`/`collectedLbp`; without this he
   * could never deliver such an order.
   *
   * Pass the order's own declared amounts. Per currency, a negative is then
   * accepted only for a `collected*` field, only when that currency's declared
   * amount is itself negative, and only up to its magnitude — so a driver can
   * neither mint a credit, enlarge one, nor write a negative against a normal
   * positive order. No reason is demanded on this path: the office reason is
   * already stored on the order, and the driver flow has its own price
   * adjustment note for any difference.
   */
  allowSignedCollectedWithin?: {
    amountUsd?: number | null;
    amountLbp?: number | null;
  } | null;
  actor?: AuthenticatedUser;
  /** Raw `moneyReason` supplied by the caller (trimmed when accepted). */
  moneyReason?: unknown;
};

export type OrderMoneyValidationResult =
  | {
      ok: true;
      /** Normalized numeric values, only for the fields that were provided. */
      values: Partial<Record<MoneyField, number>>;
      /** True when at least one provided money field is negative. */
      hasNegative: boolean;
      /** Trimmed reason, present only when `hasNegative` is true. */
      moneyReason?: string;
    }
  | { ok: false; error: string };

/**
 * Validate + normalize the money fields of an order mutation.
 *
 * Messages for every case that was already rejected before signed amounts
 * existed are kept byte-identical (`Invalid value for <field>`), so no existing
 * caller or test sees a changed response.
 */
export function validateOrderMoney(
  input: OrderMoneyValidationInput,
): OrderMoneyValidationResult {
  const {
    values: raw,
    allowSigned,
    requireFinancialForSigned,
    allowSignedCollectedWithin,
    actor,
    moneyReason,
  } = input;

  const values: Partial<Record<MoneyField, number>> = {};

  // 1. Parse + finite check for every provided money field.
  for (const field of ALL_MONEY_FIELDS) {
    if (raw[field] === undefined) continue;
    const parsed = parseFiniteNumber(raw[field]);
    if (parsed === null) {
      return { ok: false, error: `Invalid value for ${field}` };
    }
    values[field] = parsed;
  }

  // 2. Non-negative fields.
  for (const field of UNSIGNED_MONEY_FIELDS) {
    const value = values[field];
    if (value !== undefined && value < 0) {
      return { ok: false, error: `Invalid value for ${field}` };
    }
  }

  const negatives = SIGNED_MONEY_FIELDS.filter(
    (field) => (values[field] ?? 0) < 0,
  );
  const hasNegative = negatives.length > 0;

  // 3. Signed values are a staff/ADMIN capability, with one narrow exception:
  // a driver may settle an order the office already declared to be a payout.
  let driverSettledPayout = false;
  if (hasNegative && !allowSigned) {
    const bounded = allowSignedCollectedWithin;
    const collectedOnly = negatives.every((field) =>
      field === "collectedUsd" || field === "collectedLbp",
    );
    if (bounded && collectedOnly) {
      const problems: string[] = [];
      // Per currency, the order itself must ALREADY be a payout (declared
      // negative) — otherwise a driver could type −10 on a +10 order and wipe
      // out what he owes. The recorded magnitude may then not exceed it.
      if ((values.collectedUsd ?? 0) < 0) {
        const declared = bounded.amountUsd ?? 0;
        if (declared >= 0) problems.push("collectedUsd");
        else if (Math.abs(values.collectedUsd as number) > Math.abs(declared)) {
          problems.push("collectedUsd");
        }
      }
      if ((values.collectedLbp ?? 0) < 0) {
        const declared = bounded.amountLbp ?? 0;
        if (declared >= 0) problems.push("collectedLbp");
        else if (Math.abs(values.collectedLbp as number) > Math.abs(declared)) {
          problems.push("collectedLbp");
        }
      }
      if (problems.length === 0) {
        driverSettledPayout = true;
      } else {
        return {
          ok: false,
          error: `A negative collected amount is only allowed for an order whose price is itself negative (${problems.join(
            ", ",
          )})`,
        };
      }
    }
    if (!driverSettledPayout) {
      return {
        ok: false,
        error: `Negative amounts (${negatives.join(", ")}) are only allowed for office staff`,
      };
    }
  }
  if (hasNegative && requireFinancialForSigned && actor) {
    if (!hasPermission(actor, "ORDERS_FINANCIAL")) {
      return {
        ok: false,
        error:
          "Negative amounts require the ORDERS_FINANCIAL permission",
      };
    }
  }

  // 4. The two currencies of a pair must not disagree on sign.
  const signConflict: string[] = [];
  if (
    Math.sign(values.amountUsd ?? 0) * Math.sign(values.amountLbp ?? 0) < 0
  ) {
    signConflict.push("amountUsd/amountLbp");
  }
  if (
    Math.sign(values.collectedUsd ?? 0) *
      Math.sign(values.collectedLbp ?? 0) <
    0
  ) {
    signConflict.push("collectedUsd/collectedLbp");
  }
  if (signConflict.length > 0) {
    return {
      ok: false,
      error: `USD and LBP amounts must not have opposite signs (${signConflict.join(", ")})`,
    };
  }

  // 5. A negative save must carry a reason (except a driver settling a payout
  // order the office already justified — see allowSignedCollectedWithin).
  if (!hasNegative || driverSettledPayout) {
    return { ok: true, values, hasNegative: false };
  }
  if (!isValidMoneyReason(moneyReason)) {
    return {
      ok: false,
      error:
        "A reason is required when saving a negative amount (e.g. \"Refund to customer\")",
    };
  }
  return {
    ok: true,
    values,
    hasNegative: true,
    moneyReason: (moneyReason as string).trim(),
  };
}

/**
 * Display helper shared by the money surfaces: a signed amount is a payout, not
 * a price. Keeps wording consistent between the order list, tracking pages and
 * the driver scanner.
 */
export function isPayoutAmount(value: number | null | undefined): boolean {
  return (value ?? 0) < 0;
}
