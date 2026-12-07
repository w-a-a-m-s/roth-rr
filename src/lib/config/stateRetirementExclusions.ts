import type { UsStateCode } from "@/lib/domain/types";
import type { FilingTable } from "@/lib/config/filingStatus";

/**
 * State retirement income exclusions: the part of pensions and retirement
 * account distributions (scheduled draws, RMDs and conversions) a state
 * leaves out of its taxable income. Headline rules only, per person, rounded.
 * Conditions the model can't see are left out: whose government paid the
 * pension (most states that exempt their own or federal pensions don't
 * exempt another state's, so those aren't listed), employer plan vs IRA
 * (Maryland's covers 401(k) and 457(b) draws, not IRAs; listed as pensions
 * only), and credits instead of exclusions (Ohio, Utah, Oregon).
 *
 * Ships as a committed constant, not in the Mongo `state-income-tax`
 * dataset (docs/external-data.md, "state-retirement-exclusions").
 * `external-data:check` fails once `STATE_RETIREMENT_EXCLUSIONS_REVIEWED_AT`
 * is more than a year old.
 */

export const STATE_RETIREMENT_EXCLUSIONS_REVIEWED_AT = "2026-12-07";

/** From `minAge` on (age that calendar year), up to `amount` a person; null is all of it. */
export interface ExclusionTier {
  minAge: number;
  amount: number | null;
}

export interface StateRetirementExclusion {
  /** Pension income only (income kind `pension`). */
  pension?: ExclusionTier[];
  /** Tax-deferred account distributions only: draws, RMDs, conversions. */
  distributions?: ExclusionTier[];
  /** One limit across what's left of both, after the two above. */
  combined?: ExclusionTier[];
  /** The pension and combined limits shrink by the person's Social Security. */
  reducedBySocialSecurity?: boolean;
  /** Most a married couple can exclude together. */
  householdCap?: Partial<FilingTable<number>>;
  /**
   * The exclusion phases out from `start` of federal AGI and is gone `width`
   * dollars later (a width of 1 is a hard income limit).
   */
  phaseOut?: { start: FilingTable<number>; width: FilingTable<number> };
  note: string;
}

const ALL: ExclusionTier[] = [{ minAge: 0, amount: null }];
const from = (minAge: number, amount: number | null): ExclusionTier[] => [{ minAge, amount }];

export const STATE_RETIREMENT_EXCLUSIONS: Partial<Record<UsStateCode, StateRetirementExclusion>> = {
  AL: { pension: ALL, distributions: from(65, 6_000), note: "Defined benefit pensions are exempt; $6,000 of other retirement income at 65+." },
  AR: { combined: from(0, 6_000), note: "$6,000 of retirement income a person." },
  CO: { combined: [{ minAge: 55, amount: 20_000 }, { minAge: 65, amount: 24_000 }], note: "$20,000 a person at 55 to 64, $24,000 at 65+." },
  CT: {
    pension: ALL,
    distributions: ALL,
    phaseOut: { start: { single: 75_000, mfj: 100_000 }, width: { single: 25_000, mfj: 50_000 } },
    note: "Pensions and IRA distributions are exempt under an income limit ($75,000 single, $100,000 joint), phasing out above it.",
  },
  DE: { combined: [{ minAge: 0, amount: 2_000 }, { minAge: 60, amount: 12_500 }], note: "$12,500 a person at 60+, $2,000 under 60." },
  GA: { combined: [{ minAge: 62, amount: 35_000 }, { minAge: 65, amount: 65_000 }], note: "$35,000 a person at 62 to 64, $65,000 at 65+." },
  HI: { pension: ALL, note: "Employer-funded pensions are exempt; IRA and 401(k) distributions are taxed." },
  IL: { pension: ALL, distributions: ALL, note: "Pensions, IRA distributions and conversions are exempt." },
  IA: { pension: from(55, null), distributions: from(55, null), note: "All retirement income is exempt at 55+." },
  KY: { combined: from(0, 31_110), note: "$31,110 of retirement income a person." },
  LA: { combined: from(65, 6_000), note: "$6,000 of retirement income a person at 65+." },
  ME: { combined: from(0, 35_000), reducedBySocialSecurity: true, note: "$35,000 a person, less Social Security received." },
  MD: { pension: from(65, 41_200), reducedBySocialSecurity: true, note: "About $41,200 of employer plan income at 65+, less Social Security. IRAs don't qualify." },
  MI: { combined: from(0, 65_000), note: "About $65,000 of retirement income a person once the 2026 phase-in is complete." },
  MS: { pension: ALL, distributions: ALL, note: "Pensions and retirement distributions are exempt." },
  MO: { pension: from(0, 40_000), note: "Public pensions up to about the top Social Security benefit; private pensions $6,000 with income limits (not modeled)." },
  MT: { combined: from(65, 5_660), note: "$5,660 senior subtraction a person at 65+." },
  NJ: {
    combined: from(62, 100_000),
    householdCap: { mfj: 150_000 },
    phaseOut: { start: { single: 100_000, mfj: 100_000 }, width: { single: 50_000, mfj: 50_000 } },
    note: "$100,000 single, $150,000 joint at 62+, phasing out from $100,000 to $150,000 of income.",
  },
  NY: { combined: from(60, 20_000), note: "$20,000 of pension and IRA income a person at 59 1/2+ (New York and federal pensions fully exempt)." },
  OK: { combined: from(0, 10_000), note: "$10,000 of retirement income a person." },
  PA: { pension: ALL, distributions: from(60, null), note: "Pensions and retirement distributions after retirement age are exempt." },
  RI: {
    combined: from(67, 50_000),
    phaseOut: { start: { single: 107_000, mfj: 133_750 }, width: { single: 1, mfj: 1 } },
    note: "$50,000 a person at full Social Security age, under an income limit.",
  },
  SC: { combined: [{ minAge: 0, amount: 3_000 }, { minAge: 65, amount: 15_000 }], note: "$3,000 a person under 65, $15,000 at 65+." },
  VA: {
    combined: from(65, 12_000),
    phaseOut: { start: { single: 50_000, mfj: 75_000 }, width: { single: 12_000, mfj: 24_000 } },
    note: "$12,000 age deduction a person at 65+, cut dollar for dollar above $50,000 single, $75,000 joint.",
  },
  WV: { combined: from(65, 8_000), note: "$8,000 a person at 65+." },
};
