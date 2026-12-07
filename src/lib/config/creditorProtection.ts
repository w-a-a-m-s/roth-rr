import type { UsStateCode } from "@/lib/domain/types";

/**
 * State creditor protection (asset protection) rules, for the State move
 * analysis. A general guide, not legal advice: these are the headline rules
 * outside bankruptcy, rounded, and they skip most conditions (how long the
 * asset was held, who the beneficiary is, fraudulent transfer, child support,
 * tax and federal claims). Amounts are for one person; several states double
 * them for a married couple or raise them for older owners (see `note`).
 *
 * Federal law sits on top of every state and is in `FEDERAL_PROTECTION`:
 * ERISA plans (401(k), most 403(b)), the TSP and Social Security are
 * protected everywhere. Governmental plans (457(b), DROP, state pensions)
 * are protected by every state's public retirement statutes.
 *
 * Ships as a committed constant (docs/external-data.md, "creditor-protection").
 * `external-data:check` fails once `CREDITOR_PROTECTION_REVIEWED_AT` is older
 * than a year.
 */

/** Date of the last review of the table below (YYYY-MM-DD). */
export const CREDITOR_PROTECTION_REVIEWED_AT = "2026-12-07";

/**
 * full: protected whatever the amount. capped: protected up to `cap`.
 * limited: only in narrow cases (what's needed for support, small amounts,
 * the right beneficiary), so the analysis counts it as exposed. none: not
 * protected.
 */
export type ShieldLevel = "full" | "capped" | "limited" | "none";

export interface Shield {
  level: ShieldLevel;
  /** Dollars protected, for `capped`. */
  cap?: number;
  note?: string;
}

/** How much of a paycheck a creditor can't garnish. */
export type WageShield = "full" | "high" | "federal";

export interface StateCreditorProtection {
  /** Equity in your home. */
  homestead: Shield;
  /** Traditional and Roth IRAs (outside bankruptcy). */
  ira: Shield;
  /** True when a state statute also protects an inherited IRA. */
  inheritedIra: boolean;
  /** Annuities (cash value and payments). */
  annuity: Shield;
  /** Cash value of a permanent life insurance policy. */
  lifeCashValue: Shield;
  wages: WageShield;
  /** A condition on the wage rule, when it has one. */
  wagesNote?: string;
  /** Married couples can hold property as tenants by the entirety. */
  tenancyByEntirety: boolean;
}

const FULL: Shield = { level: "full" };
const NONE: Shield = { level: "none" };
const cap = (amount: number, note?: string): Shield => ({ level: "capped", cap: amount, note });
const limited = (note: string): Shield => ({ level: "limited", note });
const unlimited = (note: string): Shield => ({ level: "full", note });

const SUPPORT = "only what's needed for support";
const FAMILY = "when a spouse or dependent is the beneficiary";

export const CREDITOR_PROTECTION: Record<UsStateCode, StateCreditorProtection> = {
  AL: { homestead: cap(18_425), ira: FULL, inheritedIra: false, annuity: limited("payments up to $250 a month"), lifeCashValue: unlimited(FAMILY), wages: "federal", tenancyByEntirety: false },
  AK: { homestead: cap(72_900), ira: FULL, inheritedIra: true, annuity: limited("payments up to a monthly limit"), lifeCashValue: cap(500_000), wages: "federal", tenancyByEntirety: true },
  AZ: { homestead: cap(400_000, "indexed for inflation"), ira: FULL, inheritedIra: true, annuity: unlimited("owned 2+ years, family beneficiary"), lifeCashValue: unlimited("owned 2+ years, family beneficiary"), wages: "high", tenancyByEntirety: false },
  AR: { homestead: unlimited("no dollar limit on up to 1 acre in town or 160 acres rural"), ira: FULL, inheritedIra: false, annuity: FULL, lifeCashValue: FULL, wages: "high", tenancyByEntirety: true },
  CA: { homestead: cap(361_000, "county median, up to about $722,000"), ira: limited(SUPPORT), inheritedIra: false, annuity: limited(SUPPORT), lifeCashValue: cap(16_000), wages: "high", tenancyByEntirety: false },
  CO: { homestead: cap(250_000, "$350,000 at 60+ or disabled"), ira: FULL, inheritedIra: false, annuity: limited("payments only"), lifeCashValue: cap(250_000), wages: "high", tenancyByEntirety: false },
  CT: { homestead: cap(250_000), ira: FULL, inheritedIra: false, annuity: limited("payments only"), lifeCashValue: cap(4_000), wages: "federal", tenancyByEntirety: false },
  DE: { homestead: cap(125_000), ira: FULL, inheritedIra: false, annuity: limited("payments up to $350 a month"), lifeCashValue: FULL, wages: "high", tenancyByEntirety: true },
  FL: { homestead: unlimited("no dollar limit on up to 1/2 acre in town or 160 acres rural"), ira: FULL, inheritedIra: true, annuity: FULL, lifeCashValue: FULL, wages: "full", wagesNote: "head of family only", tenancyByEntirety: true },
  GA: { homestead: cap(21_500, "$43,000 married"), ira: FULL, inheritedIra: false, annuity: limited(SUPPORT), lifeCashValue: cap(2_000), wages: "federal", tenancyByEntirety: false },
  HI: { homestead: cap(20_000, "$30,000 head of family or 65+"), ira: FULL, inheritedIra: false, annuity: unlimited(FAMILY), lifeCashValue: unlimited(FAMILY), wages: "high", tenancyByEntirety: true },
  ID: { homestead: cap(175_000), ira: FULL, inheritedIra: true, annuity: limited("payments up to $1,250 a month"), lifeCashValue: FULL, wages: "federal", tenancyByEntirety: false },
  IL: { homestead: cap(15_000, "$30,000 married"), ira: FULL, inheritedIra: false, annuity: unlimited(FAMILY), lifeCashValue: unlimited(FAMILY), wages: "high", tenancyByEntirety: true },
  IN: { homestead: cap(22_750), ira: FULL, inheritedIra: false, annuity: limited("some contracts only"), lifeCashValue: unlimited(FAMILY), wages: "federal", tenancyByEntirety: true },
  IA: { homestead: unlimited("no dollar limit on up to 1/2 acre in town or 40 acres rural"), ira: FULL, inheritedIra: false, annuity: limited(SUPPORT), lifeCashValue: unlimited(FAMILY), wages: "federal", tenancyByEntirety: false },
  KS: { homestead: unlimited("no dollar limit on up to 1 acre in town or 160 acres rural"), ira: FULL, inheritedIra: false, annuity: limited("some contracts only"), lifeCashValue: unlimited("owned 1+ year"), wages: "federal", tenancyByEntirety: false },
  KY: { homestead: cap(5_000), ira: FULL, inheritedIra: false, annuity: limited("payments up to $350 a month"), lifeCashValue: FULL, wages: "federal", tenancyByEntirety: true },
  LA: { homestead: cap(35_000), ira: FULL, inheritedIra: false, annuity: FULL, lifeCashValue: FULL, wages: "federal", tenancyByEntirety: false },
  ME: { homestead: cap(80_000, "$160,000 at 60+ or disabled"), ira: limited(SUPPORT), inheritedIra: false, annuity: limited(SUPPORT), lifeCashValue: cap(4_000), wages: "federal", tenancyByEntirety: false },
  MD: { homestead: cap(25_150), ira: FULL, inheritedIra: false, annuity: unlimited(FAMILY), lifeCashValue: unlimited(FAMILY), wages: "high", tenancyByEntirety: true },
  MA: { homestead: cap(500_000, "when declared; $125,000 automatic"), ira: FULL, inheritedIra: false, annuity: limited("some contracts only"), lifeCashValue: FULL, wages: "high", tenancyByEntirety: true },
  MI: { homestead: cap(46_125, "about $69,000 at 65+ or disabled"), ira: FULL, inheritedIra: false, annuity: limited("some contracts only"), lifeCashValue: FULL, wages: "federal", tenancyByEntirety: true },
  MN: { homestead: cap(480_000, "indexed every two years"), ira: cap(95_000, "more if needed for support"), inheritedIra: false, annuity: cap(95_000, "shared with the IRA limit"), lifeCashValue: cap(12_000), wages: "high", tenancyByEntirety: false },
  MS: { homestead: cap(75_000), ira: FULL, inheritedIra: false, annuity: FULL, lifeCashValue: FULL, wages: "federal", tenancyByEntirety: true },
  MO: { homestead: cap(15_000), ira: FULL, inheritedIra: true, annuity: limited(SUPPORT), lifeCashValue: cap(150_000, "policy owned 1+ year"), wages: "high", tenancyByEntirety: true },
  MT: { homestead: cap(350_000), ira: FULL, inheritedIra: false, annuity: limited(SUPPORT), lifeCashValue: limited(FAMILY), wages: "federal", tenancyByEntirety: false },
  NE: { homestead: cap(120_000), ira: FULL, inheritedIra: false, annuity: cap(100_000), lifeCashValue: cap(100_000), wages: "high", tenancyByEntirety: false },
  NV: { homestead: cap(605_000), ira: cap(500_000), inheritedIra: false, annuity: cap(350_000), lifeCashValue: FULL, wages: "high", tenancyByEntirety: false },
  NH: { homestead: cap(120_000), ira: FULL, inheritedIra: false, annuity: limited("some contracts only"), lifeCashValue: FULL, wages: "high", tenancyByEntirety: false },
  NJ: { homestead: NONE, ira: FULL, inheritedIra: false, annuity: limited("payments up to $500 a month"), lifeCashValue: FULL, wages: "high", tenancyByEntirety: true },
  NM: { homestead: cap(60_000), ira: FULL, inheritedIra: false, annuity: FULL, lifeCashValue: FULL, wages: "federal", tenancyByEntirety: false },
  NY: { homestead: cap(108_000, "by county, up to about $217,000"), ira: FULL, inheritedIra: false, annuity: limited(SUPPORT), lifeCashValue: unlimited(FAMILY), wages: "high", tenancyByEntirety: true },
  NC: { homestead: cap(35_000, "$60,000 at 65+ with a deceased co-owner"), ira: FULL, inheritedIra: true, annuity: limited("some contracts only"), lifeCashValue: unlimited(FAMILY), wages: "full", tenancyByEntirety: true },
  ND: { homestead: cap(150_000), ira: cap(100_000, "$200,000 across all plans, more if needed"), inheritedIra: false, annuity: cap(100_000), lifeCashValue: cap(100_000), wages: "federal", tenancyByEntirety: false },
  OH: { homestead: cap(161_375, "indexed every three years"), ira: FULL, inheritedIra: true, annuity: unlimited(FAMILY), lifeCashValue: unlimited(FAMILY), wages: "federal", tenancyByEntirety: false },
  OK: { homestead: unlimited("no dollar limit on up to 1 acre in town or 160 acres rural"), ira: FULL, inheritedIra: false, annuity: FULL, lifeCashValue: FULL, wages: "high", tenancyByEntirety: true },
  OR: { homestead: cap(40_000, "$50,000 married"), ira: FULL, inheritedIra: false, annuity: limited("payments up to $500 a month"), lifeCashValue: FULL, wages: "high", tenancyByEntirety: true },
  PA: { homestead: NONE, ira: FULL, inheritedIra: false, annuity: limited("payments up to $100 a month"), lifeCashValue: unlimited(FAMILY), wages: "full", tenancyByEntirety: true },
  RI: { homestead: cap(500_000), ira: FULL, inheritedIra: false, annuity: limited("some contracts only"), lifeCashValue: FULL, wages: "high", tenancyByEntirety: true },
  SC: { homestead: cap(73_250, "indexed"), ira: FULL, inheritedIra: false, annuity: limited("some contracts only"), lifeCashValue: limited(FAMILY), wages: "full", tenancyByEntirety: false },
  SD: { homestead: unlimited("no dollar limit on up to 1 acre in town; sale proceeds capped"), ira: cap(1_000_000), inheritedIra: false, annuity: cap(250_000), lifeCashValue: cap(20_000), wages: "high", tenancyByEntirety: false },
  TN: { homestead: cap(35_000, "$52,500 married"), ira: FULL, inheritedIra: false, annuity: FULL, lifeCashValue: FULL, wages: "federal", tenancyByEntirety: true },
  TX: { homestead: unlimited("no dollar limit on up to 10 acres in town or 100 acres rural"), ira: FULL, inheritedIra: true, annuity: FULL, lifeCashValue: FULL, wages: "full", tenancyByEntirety: false },
  UT: { homestead: cap(42_700, "about double for a married couple"), ira: FULL, inheritedIra: false, annuity: limited("some contracts only"), lifeCashValue: unlimited("owned 1+ year, family beneficiary"), wages: "high", tenancyByEntirety: false },
  VT: { homestead: cap(125_000), ira: FULL, inheritedIra: false, annuity: limited("payments up to $350 a month"), lifeCashValue: FULL, wages: "high", tenancyByEntirety: true },
  VA: { homestead: cap(25_000, "more for 65+ and dependents"), ira: FULL, inheritedIra: false, annuity: limited("some contracts only"), lifeCashValue: FULL, wages: "high", tenancyByEntirety: true },
  WA: { homestead: cap(125_000, "or the county median sale price, if higher"), ira: FULL, inheritedIra: false, annuity: limited("payments up to $3,000 a month"), lifeCashValue: FULL, wages: "high", tenancyByEntirety: false },
  WV: { homestead: cap(35_000), ira: FULL, inheritedIra: false, annuity: limited(SUPPORT), lifeCashValue: cap(8_000), wages: "high", tenancyByEntirety: false },
  WI: { homestead: cap(75_000, "$150,000 married"), ira: FULL, inheritedIra: false, annuity: limited("some contracts only"), lifeCashValue: cap(150_000), wages: "high", tenancyByEntirety: false },
  WY: { homestead: cap(100_000), ira: FULL, inheritedIra: false, annuity: limited("some contracts only"), lifeCashValue: FULL, wages: "high", tenancyByEntirety: true },
  DC: { homestead: unlimited("no dollar limit on your main home"), ira: FULL, inheritedIra: false, annuity: limited("some contracts only"), lifeCashValue: FULL, wages: "high", tenancyByEntirety: true },
};

export const WAGE_SHIELD_LABELS: Record<WageShield, string> = {
  full: "Little or no wage garnishment for consumer debt",
  high: "More than the federal 75% is protected",
  federal: "Federal floor: 75% of take-home pay",
};
