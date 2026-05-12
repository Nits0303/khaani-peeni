/**
 * Pure billing math (paise). Used by renderer preview and server bill generation.
 * gst_rate: e.g. 500 = 5% (÷100 = percent, tax uses ÷10000 on base).
 * Percentage discount/charge values: 1000 = 10% (apply as value/10000).
 */

export type TaxCalcModeSnapshot = "ON_DISCOUNTED" | "ON_SUBTOTAL" | "ON_ORIGINAL";

export interface BillingLineInput {
  lineTotalPaise: number;
  isTaxable: boolean;
}

export interface AdditionalChargeCalcInput {
  id: number;
  chargeType: "PERCENTAGE" | "FLAT";
  /** Stored like settings: PERCENTAGE → fraction×10000; FLAT → paise */
  value: number;
  included: boolean;
}

export type PredefinedDiscountCalcInput =
  | { kind: "none" }
  | {
      kind: "predefined";
      discountType: "PERCENTAGE" | "FLAT";
      value: number;
      maxDiscountCapPaise: number | null;
    }
  | { kind: "coupon"; discountAmountPaise: number };

export interface ComputeBillingInput {
  lines: BillingLineInput[];
  taxCalcModeSnapshot: string;
  gstRate: number;
  discount: PredefinedDiscountCalcInput;
  additionalCharges: AdditionalChargeCalcInput[];
  /**
   * Sprint 24 (revision) — extra GST that must be added to the bill on top of the regular
   * GST calculated from the taxable line totals. Used for loyalty deal items that are
   * priced at ₹0 in `lines` but still attract GST on their original (non-zero) price.
   * The caller (orders-billing) resolves the gift price + tax mode and passes the final
   * paise amount through; this calc just adds it to `taxAmountPaise` and `rawTotalPaise`.
   */
  extraTaxAmountPaise?: number;
}

export interface ChargeLineBreakdown {
  id: number;
  amountPaise: number;
}

export interface ComputeBillingResult {
  subtotalPaise: number;
  /** Manual / coupon discount amount applied to this bill. */
  discountAmountPaise: number;
  discountedSubtotalPaise: number;
  taxableBasePaise: number;
  /** GST on the regular (paid) taxable lines. Excludes loyalty-deal GST. */
  taxAmountPaise: number;
  /**
   * Sprint 24 (revision) — extra GST contributed by zero-priced loyalty deal items, echoed
   * back from the input. The receipt prints this as a separate "GST on Loyalty Items" line
   * for clarity; the value is ALSO included in `taxAmountPaise`/`rawTotalPaise` so callers
   * that ignore it still see the correct grand total.
   */
  loyaltyGstAmountPaise: number;
  additionalChargesAmountPaise: number;
  chargeBreakdown: ChargeLineBreakdown[];
  rawTotalPaise: number;
  finalTotalPaise: number;
  roundOffPaise: number;
  displayGstPercent: number;
}

const normalizeTaxMode = (raw: string): TaxCalcModeSnapshot => {
  if (raw === "ON_SUBTOTAL" || raw === "ON_ORIGINAL") {
    return "ON_ORIGINAL";
  }
  return "ON_DISCOUNTED";
};

/** Standalone subtotal discount for settings previews (example order in paise). */
export const previewDiscountOnSubtotalPaise = (params: {
  discountType: "PERCENTAGE" | "FLAT";
  /** Stored: FLAT = paise, PERCENTAGE = percent×100 (e.g. 10% → 1000). */
  value: number;
  minOrderAmountPaise: number;
  maxDiscountCapPaise: number | null;
  subtotalPaise: number;
}): { discountPaise: number; finalSubtotalPaise: number; rawPercentDiscountPaise?: number } => {
  const { discountType, value, minOrderAmountPaise, maxDiscountCapPaise, subtotalPaise } = params;
  if (subtotalPaise < minOrderAmountPaise) {
    return { discountPaise: 0, finalSubtotalPaise: subtotalPaise };
  }
  if (discountType === "FLAT") {
    const discountPaise = Math.min(value, subtotalPaise);
    return { discountPaise, finalSubtotalPaise: subtotalPaise - discountPaise };
  }
  const rawPercentDiscountPaise = Math.round((subtotalPaise * value) / 10000);
  let capped = rawPercentDiscountPaise;
  if (maxDiscountCapPaise != null && maxDiscountCapPaise > 0) {
    capped = Math.min(capped, maxDiscountCapPaise);
  }
  const discountPaise = Math.min(capped, subtotalPaise);
  return { discountPaise, finalSubtotalPaise: subtotalPaise - discountPaise, rawPercentDiscountPaise };
};

export const lineTotalFromParts = (
  priceSnapshotPaise: number,
  quantity: number,
  modifiers: { price_snapshot: number; quantity: number }[]
): number => {
  let unit = priceSnapshotPaise;
  for (const m of modifiers) {
    unit += m.price_snapshot * m.quantity;
  }
  return unit * quantity;
};

export const computeBilling = (input: ComputeBillingInput): ComputeBillingResult => {
  const subtotalPaise = input.lines.reduce((s, l) => s + l.lineTotalPaise, 0);
  const taxableLinesSum = input.lines.filter((l) => l.isTaxable).reduce((s, l) => s + l.lineTotalPaise, 0);

  // Regular (coupon / predefined) discount on the raw subtotal.
  let discountAmountPaise = 0;
  if (input.discount.kind === "coupon") {
    discountAmountPaise = Math.min(input.discount.discountAmountPaise, subtotalPaise);
  } else if (input.discount.kind === "predefined") {
    const d = input.discount;
    if (d.discountType === "PERCENTAGE") {
      let amt = Math.round((subtotalPaise * d.value) / 10000);
      if (d.maxDiscountCapPaise != null && d.maxDiscountCapPaise > 0) {
        amt = Math.min(amt, d.maxDiscountCapPaise);
      }
      discountAmountPaise = Math.min(amt, subtotalPaise);
    } else {
      discountAmountPaise = Math.min(d.value, subtotalPaise);
    }
  }

  const discountedSubtotalPaise = Math.max(0, subtotalPaise - discountAmountPaise);

  const taxMode = normalizeTaxMode(input.taxCalcModeSnapshot);
  let taxableBasePaise = 0;
  if (subtotalPaise <= 0) {
    taxableBasePaise = 0;
  } else if (taxMode === "ON_DISCOUNTED") {
    taxableBasePaise = Math.round((taxableLinesSum * discountedSubtotalPaise) / subtotalPaise);
  } else {
    taxableBasePaise = taxableLinesSum;
  }

  const regularTaxAmountPaise = Math.round((taxableBasePaise * input.gstRate) / 10000);
  // Sprint 24 (revision) — caller passes already-resolved loyalty GST so this calc stays
  // pure. Default 0 keeps existing call-sites unchanged.
  const loyaltyGstAmountPaise = Math.max(0, Math.floor(input.extraTaxAmountPaise ?? 0));
  const taxAmountPaise = regularTaxAmountPaise + loyaltyGstAmountPaise;

  const chargeBreakdown: ChargeLineBreakdown[] = [];
  let additionalChargesAmountPaise = 0;
  for (const ch of input.additionalCharges) {
    if (!ch.included) {
      continue;
    }
    let amt = 0;
    if (ch.chargeType === "PERCENTAGE") {
      amt = Math.round((discountedSubtotalPaise * ch.value) / 10000);
    } else {
      amt = ch.value;
    }
    chargeBreakdown.push({ id: ch.id, amountPaise: amt });
    additionalChargesAmountPaise += amt;
  }

  const rawTotalPaise = discountedSubtotalPaise + taxAmountPaise + additionalChargesAmountPaise;
  const finalTotalPaise = Math.ceil(rawTotalPaise / 100) * 100;
  const roundOffPaise = finalTotalPaise - rawTotalPaise;

  return {
    subtotalPaise,
    discountAmountPaise,
    discountedSubtotalPaise,
    taxableBasePaise,
    taxAmountPaise,
    loyaltyGstAmountPaise,
    additionalChargesAmountPaise,
    chargeBreakdown,
    rawTotalPaise,
    finalTotalPaise,
    roundOffPaise,
    displayGstPercent: input.gstRate / 100,
  };
};
