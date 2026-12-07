import type { FilingStatus } from "@/lib/domain/types";
import { forFiling } from "@/lib/config/filingStatus";
import type {
  ExclusionTier,
  StateRetirementExclusion,
} from "@/lib/config/stateRetirementExclusions";

/** One person's retirement income for the year, for a state exclusion. */
export interface RetirementIncomeByPerson {
  age: number;
  pension: number;
  /** Tax-deferred draws, RMDs and conversions. */
  distributions: number;
  socialSecurity: number;
}

/** The limit a person's age reaches: the last tier at or below it. Null is no limit. */
function tierLimit(tiers: ExclusionTier[] | undefined, age: number): number | null {
  if (!tiers || !Number.isFinite(age)) return 0;
  let limit: number | null = 0;
  for (const tier of tiers) {
    if (age >= tier.minAge) limit = tier.amount;
  }
  return limit;
}

const upTo = (amount: number, limit: number | null) =>
  Math.max(0, limit == null ? amount : Math.min(amount, limit));

/**
 * Dollars of pension and distribution income a state leaves out of its
 * taxable income this year. Pension and distribution limits apply first;
 * a combined limit covers what's left of both. `agi` is federal AGI, for
 * the phase-outs.
 */
export function stateRetirementExclusion(
  rule: StateRetirementExclusion | undefined,
  people: RetirementIncomeByPerson[],
  agi: number,
  fs: FilingStatus,
): number {
  if (!rule) return 0;
  let total = 0;
  for (const person of people) {
    const pension = Math.max(0, person.pension);
    const distributions = Math.max(0, person.distributions);
    if (pension + distributions <= 0) continue;
    const less = (limit: number | null) =>
      limit == null || !rule.reducedBySocialSecurity
        ? limit
        : Math.max(0, limit - Math.max(0, person.socialSecurity));
    const pensionPart = upTo(pension, less(tierLimit(rule.pension, person.age)));
    const distributionPart = upTo(distributions, tierLimit(rule.distributions, person.age));
    const rest = pension + distributions - pensionPart - distributionPart;
    const combinedPart = upTo(rest, less(tierLimit(rule.combined, person.age)));
    total += pensionPart + distributionPart + combinedPart;
  }
  const cap = rule.householdCap ? forFilingOptional(rule.householdCap, fs) : undefined;
  if (cap != null) total = Math.min(total, cap);
  if (!rule.phaseOut) return total;
  const start = forFiling(rule.phaseOut.start, fs, "state retirement phase-out start");
  const width = forFiling(rule.phaseOut.width, fs, "state retirement phase-out width");
  if (agi <= start) return total;
  const share = Math.max(0, 1 - (agi - start) / Math.max(1, width));
  return total * share;
}

function forFilingOptional(
  table: StateRetirementExclusion["householdCap"],
  fs: FilingStatus,
): number | undefined {
  if (!table) return undefined;
  const base = fs === "mfj" ? "mfj" : "single";
  return table[fs as keyof typeof table] ?? table[base];
}
