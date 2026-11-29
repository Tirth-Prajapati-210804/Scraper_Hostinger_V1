/**
 * How much work a route group's configuration actually queues.
 *
 * The form lets you type a four-airport origin list and a 365-day window
 * without ever multiplying them out, so the cost of a group is invisible until
 * the runs table shows it an hour later. These helpers derive that number for
 * the summary panel.
 *
 * Round trip and multi-city do NOT share a formula, and the difference is not
 * cosmetic -- see `multiCityVariantsPerDate`.
 */

/** Codes in one comma-joined leg field ("ASJ,SES" -> 2). Blank counts as 1. */
function codeCount(field: string): number {
  const codes = field.split(",").map((part) => part.trim()).filter(Boolean);
  return Math.max(1, codes.length);
}

/** Inclusive day count between two ISO dates, or null if unusable. */
export function inclusiveDays(startDate: string, endDate: string): number | null {
  if (!startDate || !endDate) return null;
  const start = new Date(`${startDate}T00:00:00`);
  const end = new Date(`${endDate}T00:00:00`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) {
    return null;
  }
  return Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1;
}

/** Scrape.do credits consumed per KAYAK poll search (start=10 + poll_1=10). */
export const CREDITS_PER_SEARCH = 20;

/** Round trip: combined KAYAK URL searches all origins x all destinations in 1 search per date. */
export function roundTripRoutes(originCount: number, destinationCount: number): number {
  return originCount > 0 && destinationCount > 0 ? 1 : 0;
}

/**
 * Multi-city combinations per date.
 *
 * Mirrors `_validate_multi_city_legs` in backend/app/schemas/route_group.py
 * EXACTLY, because exceeding the cap is a save-time rejection and the number we
 * show must be the number the backend computes. Two traps worth stating:
 *
 *  - it seeds with the outbound DESTINATION count, and the group's origins do
 *    not enter the product at all;
 *  - each extra leg contributes its origin count AND its destination count.
 *
 * Every combination is a separate paid Kayak render; only the cheapest is kept.
 */
export function multiCityVariantsPerDate(
  destinationCount: number,
  legs: Array<{ origin: string; destination: string }>,
): number {
  let variants = Math.max(1, destinationCount);
  for (const leg of legs) {
    variants *= codeCount(leg.origin);
    variants *= codeCount(leg.destination);
  }
  return variants;
}

/** Backend's hard cap on multi-city combinations per date. */
export const MAX_CHAIN_VARIANTS = 40;

export interface RunScope {
  /** Searches queued per travel date. */
  perDate: number;
  /** Travel dates in the window, or null when the range is unusable. */
  dates: number | null;
  /** perDate x dates, or null when dates is null. */
  total: number | null;
  /** Estimated Scrape.do credits (total x 20), or null when dates is null. */
  estimatedCredits: number | null;
  /** True when the backend will REJECT the save, not merely warn. */
  exceedsCap: boolean;
}

export function computeRunScope(input: {
  tripType: "roundtrip" | "multicity";
  originCount: number;
  destinationCount: number;
  legs: Array<{ origin: string; destination: string }>;
  startDate: string;
  endDate: string;
}): RunScope {
  const dates = inclusiveDays(input.startDate, input.endDate);
  const mcVariants = multiCityVariantsPerDate(input.destinationCount, input.legs);
  const perDate =
    input.tripType === "multicity"
      ? Math.max(1, input.originCount) * mcVariants
      : roundTripRoutes(input.originCount, input.destinationCount);
  const total = dates === null ? null : perDate * dates;

  return {
    perDate,
    dates,
    total,
    estimatedCredits: total === null ? null : total * CREDITS_PER_SEARCH,
    // Backend caps multi-city variants per origin at 40.
    exceedsCap: input.tripType === "multicity" && mcVariants > MAX_CHAIN_VARIANTS,
  };
}
