import type { Account, Household, UsStateCode } from "@/lib/domain/types";
import type { Comparison, ProjectionRow, ScenarioTotals } from "@/lib/engine/types";
import {
  CREDITOR_PROTECTION,
  type Shield,
} from "@/lib/config/creditorProtection";
import { US_STATE_CODES } from "@/lib/config/stateTax";

/**
 * State move analysis: what the plan's taxes and creditor protection look
 * like if the household moved from its residence state to another one. Taxes
 * come from two Retirement runs (`calculate` with each state, in
 * `lib/calculate.ts`); this module compares them and scores how much of
 * today's assets each state's creditor rules protect.
 */

/** Where a dollar sits, for creditor protection. */
export type AssetCategory =
  | "erisaPlan"
  | "governmentPlan"
  | "ira"
  | "roth"
  | "annuity"
  | "taxable"
  | "homestead"
  | "investmentProperty"
  | "business"
  | "lifeCashValue";

export const ASSET_CATEGORY_LABELS: Record<AssetCategory, string> = {
  erisaPlan: "Employer plan (401(k), 403(b), TSP)",
  governmentPlan: "Governmental plan (457(b), DROP)",
  ira: "IRA",
  roth: "Roth IRA",
  annuity: "Annuity",
  taxable: "Brokerage, savings, CDs",
  homestead: "Home equity",
  investmentProperty: "Investment property equity",
  business: "Business equity",
  lifeCashValue: "Life insurance cash value",
};

/** One asset the household holds today, valued at what was entered. */
export interface ProtectableAsset {
  id: string;
  label: string;
  category: AssetCategory;
  value: number;
}

/**
 * ERISA (and the TSP under its own federal statute) protects employer plans in
 * every state; every state's public retirement statutes protect governmental
 * plans and pensions. A 403(b) is treated as ERISA (most are).
 */
const FEDERAL_FULL: Shield = { level: "full", note: "federal law, every state" };
const GOVERNMENT_FULL: Shield = { level: "full", note: "public retirement statutes" };
const UNPROTECTED: Shield = { level: "none" };

function accountCategory(account: Account): AssetCategory {
  if (account.kind === "rothTaxFree") return "roth";
  if (account.kind === "annuity") return "annuity";
  if (account.kind !== "retirementTaxable") return "taxable";
  const type = account.retirementType;
  if (type === "457b" || type === "drop") return "governmentPlan";
  if (type === "401k" || type === "403b" || type === "tsp") return "erisaPlan";
  return "ira";
}

/** Today's assets, grouped for creditor protection. Zero values are left out. */
export function protectableAssets(household: Household): ProtectableAsset[] {
  const assets: ProtectableAsset[] = [];
  for (const account of household.accounts) {
    if (!(account.balance > 0)) continue;
    assets.push({
      id: account.id,
      label: account.label,
      category: accountCategory(account),
      value: account.balance,
    });
  }
  for (const property of household.realEstate) {
    const owed = property.loans
      ? property.loans.reduce((sum, loan) => sum + Math.max(0, loan.balance), 0)
      : Math.max(0, property.mortgageBalance ?? 0);
    const equity = property.marketValue - owed;
    if (!(equity > 0)) continue;
    assets.push({
      id: property.id,
      label: property.label,
      category: property.use === "homestead" ? "homestead" : "investmentProperty",
      value: equity,
    });
  }
  for (const business of household.businesses ?? []) {
    if (!(business.value > 0)) continue;
    assets.push({ id: business.id, label: business.label, category: "business", value: business.value });
  }
  for (const policy of household.insurance ?? []) {
    if (policy.kind !== "life") continue;
    if (!((policy.cashValue ?? 0) > 0)) continue;
    assets.push({
      id: policy.id,
      label: policy.label,
      category: "lifeCashValue",
      value: policy.cashValue ?? 0,
    });
  }
  return assets;
}

/** The rule that protects a kind of asset in a state. */
export function shieldFor(category: AssetCategory, state: UsStateCode): Shield {
  const rules = CREDITOR_PROTECTION[state];
  if (category === "erisaPlan") return FEDERAL_FULL;
  if (category === "governmentPlan") return GOVERNMENT_FULL;
  if (category === "ira" || category === "roth") return rules.ira;
  if (category === "annuity") return rules.annuity;
  if (category === "homestead") return rules.homestead;
  if (category === "lifeCashValue") return rules.lifeCashValue;
  return UNPROTECTED;
}

/**
 * Dollars of `value` a creditor could reach under `shield`. Limited protection
 * (only for support, small amounts, the right beneficiary) counts as exposed:
 * it's the safe way to read it.
 */
export function exposedAmount(value: number, shield: Shield): number {
  if (value <= 0) return 0;
  if (shield.level === "full") return 0;
  if (shield.level === "capped") return Math.max(0, value - (shield.cap ?? 0));
  return value;
}

export interface ProtectedAssetRow {
  asset: ProtectableAsset;
  shield: Shield;
  protected: number;
  exposed: number;
}

export interface StateProtection {
  state: UsStateCode;
  rows: ProtectedAssetRow[];
  total: number;
  protected: number;
  exposed: number;
  /** Share of today's assets protected, 0 to 1 (1 with no assets). */
  protectedShare: number;
}

/**
 * How much of the household's assets a state protects. Caps that apply per
 * category (homestead, the IRA cap) are shared across the assets in it, in
 * the order they're listed.
 */
export function protectionFor(household: Household, state: UsStateCode): StateProtection {
  const assets = protectableAssets(household);
  const capLeft = new Map<AssetCategory, number>();
  const rows: ProtectedAssetRow[] = assets.map((asset) => {
    const shield = shieldFor(asset.category, state);
    if (shield.level !== "capped") {
      const exposed = exposedAmount(asset.value, shield);
      return { asset, shield, exposed, protected: asset.value - exposed };
    }
    // Roth and traditional IRAs share one IRA limit.
    const key: AssetCategory = asset.category === "roth" ? "ira" : asset.category;
    const left = capLeft.get(key) ?? shield.cap ?? 0;
    const covered = Math.min(left, asset.value);
    capLeft.set(key, left - covered);
    return { asset, shield, protected: covered, exposed: asset.value - covered };
  });
  const total = rows.reduce((sum, r) => sum + r.asset.value, 0);
  const exposed = rows.reduce((sum, r) => sum + r.exposed, 0);
  return {
    state,
    rows,
    total,
    exposed,
    protected: total - exposed,
    protectedShare: total > 0 ? (total - exposed) / total : 1,
  };
}

/** One year of state income tax, in each state. */
export interface StateTaxYear {
  calendarYear: number;
  from: number;
  to: number;
  /** to minus from: negative means the move saves tax that year. */
  difference: number;
}

export function stateTaxByYear(fromRows: ProjectionRow[], toRows: ProjectionRow[]): StateTaxYear[] {
  return fromRows.map((row, i) => {
    const to = toRows[i]?.stateAnnualTax ?? 0;
    return {
      calendarYear: row.calendarYear,
      from: row.stateAnnualTax,
      to,
      difference: to - row.stateAnnualTax,
    };
  });
}

/** The headline numbers for one scenario in each state; differences are to minus from. */
export interface StateMoveMetric {
  key: "stateTaxesTotal" | "taxesTotal" | "afterTaxAssetsAtRmd" | "inheritanceFinal";
  from: number;
  to: number;
  difference: number;
}

const METRIC_KEYS: StateMoveMetric["key"][] = [
  "stateTaxesTotal",
  "taxesTotal",
  "afterTaxAssetsAtRmd",
  "inheritanceFinal",
];

export function stateMoveMetrics(from: ScenarioTotals, to: ScenarioTotals): StateMoveMetric[] {
  return METRIC_KEYS.map((key) => ({
    key,
    from: from[key],
    to: to[key],
    difference: to[key] - from[key],
  }));
}

export interface StateMoveResult {
  fromState: UsStateCode;
  toState: UsStateCode;
  taxes: {
    baseline: StateMoveMetric[];
    roth: StateMoveMetric[];
  };
  byYear: {
    baseline: StateTaxYear[];
    roth: StateTaxYear[];
  };
  protection: {
    from: StateProtection;
    to: StateProtection;
  };
}

/** Compares the plan run in its own state (`from`) with the same plan moved (`to`). */
export function compareStateMove(
  household: Household,
  toState: UsStateCode,
  from: Comparison,
  to: Comparison,
): StateMoveResult {
  const fromState = household.residenceState ?? "FL";
  return {
    fromState,
    toState,
    taxes: {
      baseline: stateMoveMetrics(from.baseline.totals, to.baseline.totals),
      roth: stateMoveMetrics(from.roth.totals, to.roth.totals),
    },
    byYear: {
      baseline: stateTaxByYear(from.baseline.rows, to.baseline.rows),
      roth: stateTaxByYear(from.roth.rows, to.roth.rows),
    },
    protection: {
      from: protectionFor(household, fromState),
      to: protectionFor(household, toState),
    },
  };
}

/**
 * Destination the tab opens on: the saved one, or Texas (Florida when the
 * plan is already in Texas), a common no-income-tax move with strong
 * creditor protection.
 */
export function stateMoveDestination(household: Household): UsStateCode {
  const fromState = household.residenceState ?? "FL";
  const saved = household.stateMove?.toState;
  if (saved && (US_STATE_CODES as readonly string[]).includes(saved) && saved !== fromState) {
    return saved;
  }
  return fromState === "TX" ? "FL" : "TX";
}
