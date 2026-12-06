import type {
  Account,
  AccountKind,
  Business,
  DepositFrequency,
  DisabilityCoverage,
  DisabilityWaitingDays,
  Expense,
  ExpenseGrowthFrom,
  FilingStatus,
  GrowthStart,
  Household,
  OneTimeDepreciation,
  IncomeGrowthFrom,
  IncomeKind,
  IncomeSource,
  PensionPayout,
  Person,
  RealEstate,
  RetirementAccountType,
  ReturnSource,
} from "@/lib/domain/types";
import { uid } from "@/lib/id";
import {
  DEFAULT_LAND_SHARE,
  DEFAULT_PURCHASE_MONTH,
  LEFTOVER_ACCOUNT_ID,
  LEFTOVER_INVESTMENT_LABEL,
  isLeftoverInvested,
} from "@/lib/config/defaults";

/** How often a deposit pays into an account. */
export const DEPOSIT_FREQUENCIES: DepositFrequency[] = [
  "monthly",
  "yearly",
  "oneTime",
];

/**
 * Account-withdrawal income kinds and the account kinds each can draw from.
 * These income streams reduce the balance of a chosen account (selected via
 * `IncomeSource.drawsFromAccountId`) instead of appearing out of nowhere.
 */
export const AFTER_TAX_ACCOUNT_KINDS: AccountKind[] = [
  "investment",
  "annuity",
  "cd",
  "savings",
  "dppMlp",
];

/**
 * After-tax accounts grouped by type, in `AFTER_TAX_ACCOUNT_KINDS` order
 * (brokerage, annuity, CD, savings, DPP / MLP), each type in entry order.
 * Other kinds are dropped.
 */
export function afterTaxAccountsByKind<T extends Pick<Account, "kind">>(
  accounts: T[],
): T[] {
  return AFTER_TAX_ACCOUNT_KINDS.flatMap((kind) =>
    accounts.filter((acc) => acc.kind === kind),
  );
}

/** After-tax kinds that carry a cost basis the user enters. */
export const COST_BASIS_ACCOUNT_KINDS: AccountKind[] = [
  "investment",
  "annuity",
  "dppMlp",
];

export function hasCostBasis(kind: AccountKind): boolean {
  return COST_BASIS_ACCOUNT_KINDS.includes(kind);
}

/**
 * DPP / MLP distributions are mostly return of capital: they cut basis
 * tax-free until it's gone, and only then are taxed as gains. Every other
 * after-tax account splits each withdrawal pro rata between basis and gain.
 */
export function returnsBasisFirst(kind: AccountKind): boolean {
  return kind === "dppMlp";
}

export const RETIREMENT_ACCOUNT_TYPES: RetirementAccountType[] = [
  "401k",
  "403b",
  "457b",
  "ira",
  "tsp",
  "drop",
];

export const RETIREMENT_ACCOUNT_TYPE_LABELS: Record<
  RetirementAccountType,
  string
> = {
  "401k": "401(k)",
  "403b": "403(b)",
  "457b": "457(b)",
  ira: "IRA",
  tsp: "TSP",
  drop: "DROP",
};

export const DEFAULT_RETIREMENT_ACCOUNT_TYPE: RetirementAccountType = "drop";

export function isRetirementAccountType(
  value: unknown,
): value is RetirementAccountType {
  return (
    typeof value === "string" &&
    (RETIREMENT_ACCOUNT_TYPES as string[]).includes(value)
  );
}

export function isDropRetirementAccount(
  account: Pick<Account, "kind" | "retirementType">,
): boolean {
  return account.kind === "retirementTaxable" && account.retirementType === "drop";
}

/**
 * A sick-leave payout account, recognized by its label: "Sick Days", or
 * "Bencor" (the plan administrator it is often named after).
 */
function isSickDaysAccount(account: Pick<Account, "label">): boolean {
  return /\b(sick|bencor)\b/i.test(account.label ?? "");
}

/**
 * Accounts in the order the results list them: DROP first, sick-leave
 * accounts last, everything else in plan order between them. Display only:
 * the engine keeps plan order, which is also the conversion cascade order.
 */
export function accountsInDisplayOrder<
  T extends Pick<Account, "kind" | "retirementType" | "label">,
>(accounts: T[]): T[] {
  const rank = (acc: T) => {
    if (isDropRetirementAccount(acc)) return 0;
    if (isSickDaysAccount(acc)) return 2;
    return 1;
  };
  return accounts
    .map((acc, index) => ({ acc, index }))
    .sort((a, b) => rank(a.acc) - rank(b.acc) || a.index - b.index)
    .map(({ acc }) => acc);
}

/**
 * Share of the first projection year still ahead of `asOfDate` (an ISO
 * `YYYY-MM-DD`, normally today). Balances entered today have already earned
 * the months behind them, so year 0 grows only for the rest of the year: on
 * October 7 that is 86 of 365 days. With no date, or a date outside the start
 * year, balances are taken as January 1 of the start year and year 0 gets a
 * full year (1).
 */
export function firstYearGrowthFraction(
  startYear: number,
  asOfDate?: string,
): number {
  if (!asOfDate) return 1;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(asOfDate);
  if (!match) return 1;
  const year = Number(match[1]);
  if (year !== startYear) return 1;
  const asOf = Date.UTC(year, Number(match[2]) - 1, Number(match[3]));
  const yearStart = Date.UTC(year, 0, 1);
  const nextYearStart = Date.UTC(year + 1, 0, 1);
  if (!Number.isFinite(asOf)) return 1;
  return Math.min(1, Math.max(0, (nextYearStart - asOf) / (nextYearStart - yearStart)));
}

/**
 * Years of growth between `asOfDate` (today, in the app) and January 1 of
 * `startYear`, for balances entered today on a plan that starts in a later
 * year. On October 9, 2026 with a 2040 start that is the 84 days left in 2026
 * plus 13 full years (2027 to 2039). Zero with no date, or when the date
 * already falls in or after the start year (year 0 proration covers that, see
 * {@link firstYearGrowthFraction}).
 */
export function preStartGrowthYears(
  startYear: number,
  asOfDate?: string,
): number {
  if (!asOfDate || !Number.isFinite(startYear)) return 0;
  const match = /^(\d{4})-/.exec(asOfDate);
  if (!match) return 0;
  const year = Number(match[1]);
  if (year >= startYear) return 0;
  return firstYearGrowthFraction(year, asOfDate) + (startYear - year - 1);
}

export const GROWTH_STARTS: GrowthStart[] = ["planStart", "retirement"];

export const GROWTH_START_LABELS: Record<GrowthStart, string> = {
  planStart: "Plan start",
  retirement: "Retirement",
};

export function isGrowthStart(value: unknown): value is GrowthStart {
  return value === "planStart" || value === "retirement";
}

/** DROP waits for retirement by default; every other account grows right away. */
export function defaultGrowthStart(
  account: Pick<Account, "kind" | "retirementType">,
): GrowthStart {
  return isDropRetirementAccount(account) ? "retirement" : "planStart";
}

/** Business incomes linked to `businessId`, in plan order. */
export function businessIncomes(
  household: Pick<Household, "incomes">,
  businessId: string,
): IncomeSource[] {
  return household.incomes.filter(
    (income) => income.kind === "business" && income.businessId === businessId,
  );
}

/** A property's growth start: `planStart` unless set to `retirement`. */
export function realEstateGrowthStart(
  re: Pick<RealEstate, "growthStart">,
): GrowthStart {
  return isGrowthStart(re.growthStart) ? re.growthStart : "planStart";
}

/** A property's land share: the share set on it, or the 20% default. */
export function propertyLandShare(re: Pick<RealEstate, "landShare">): number {
  const share = re.landShare;
  if (share == null || !Number.isFinite(share) || share < 0 || share > 1) {
    return DEFAULT_LAND_SHARE;
  }
  return share;
}

/** Month a property was placed in service (1 to 12), January by default. */
export function propertyPurchaseMonth(re: Pick<RealEstate, "purchaseMonth">): number {
  const month = re.purchaseMonth;
  if (month == null || !Number.isInteger(month) || month < 1 || month > 12) {
    return DEFAULT_PURCHASE_MONTH;
  }
  return month;
}

/** A business's growth start: `planStart` unless set to `retirement`. */
export function businessGrowthStart(
  business: Pick<Business, "growthStart">,
): GrowthStart {
  return isGrowthStart(business.growthStart)
    ? business.growthStart
    : "planStart";
}

/** The account's chosen growth start, or its type's default when unset. */
export function accountGrowthStart(
  account: Pick<Account, "kind" | "retirementType" | "growthStart">,
): GrowthStart {
  return isGrowthStart(account.growthStart)
    ? account.growthStart
    : defaultGrowthStart(account);
}

/**
 * Whether this account compounds in `calendarYear`. A `retirement` account
 * (DROP by default) stays flat until the owner's retirement year and first
 * grows in that year. If that year is missing, fall back to the household
 * start year. A `planStart` account grows every projection year, including
 * year 0 (and before it, from today: see {@link preStartGrowthYears}).
 */
export function accountGrowsInYear(
  account: Pick<Account, "kind" | "retirementType" | "growthStart" | "ownerId">,
  people: Person[],
  calendarYear: number,
  fallbackStartYear: number,
): boolean {
  if (accountGrowthStart(account) === "planStart") return true;
  const owner = people.find((p) => p.id === account.ownerId);
  const retire =
    owner?.retirementYear != null && Number.isFinite(owner.retirementYear)
      ? owner.retirementYear
      : fallbackStartYear;
  return calendarYear >= retire;
}

/**
 * Unknown growth starts are dropped so the account falls back to its default.
 * The old `afterRetirement` value (first growth the year after retiring)
 * becomes `retirement` (first growth in the retirement year).
 */
export const RETURN_SOURCES: ReturnSource[] = ["fixed", "sp500", "balanced"];

/** Drop a `returnSource` that isn't one we know (the plan's Returns applies). */
export function healReturnSource(account: Account): void {
  if (account.returnSource == null || RETURN_SOURCES.includes(account.returnSource)) return;
  delete account.returnSource;
}

export function healGrowthStart(account: Account): void {
  if ((account.growthStart as string) === "afterRetirement") {
    account.growthStart = "retirement";
    return;
  }
  if (account.growthStart == null || isGrowthStart(account.growthStart)) return;
  delete account.growthStart;
}

/** Missing or unknown tax-deferred subtypes become DROP (legacy plans). */
export function healRetirementType(account: Account): void {
  if (account.kind !== "retirementTaxable") {
    delete account.retirementType;
    return;
  }
  if (!isRetirementAccountType(account.retirementType)) {
    account.retirementType = DEFAULT_RETIREMENT_ACCOUNT_TYPE;
  }
}

export const WITHDRAWAL_SOURCE_KINDS: Partial<Record<IncomeKind, AccountKind[]>> =
  {
    retirementDraw: ["retirementTaxable"],
    rothWithdrawal: ["rothTaxFree"],
    afterTaxWithdrawal: AFTER_TAX_ACCOUNT_KINDS,
  };

/**
 * The accounts a withdrawal income can draw from: the plan's accounts of the
 * kinds it takes, and for an after-tax withdrawal the saved leftover money
 * too, when the plan saves it (`assumptions.leftoverInvestment`).
 */
export function withdrawalSources(
  household: Pick<Household, "accounts" | "assumptions">,
  kind: IncomeKind,
): { id: string; label: string }[] {
  const kinds = WITHDRAWAL_SOURCE_KINDS[kind];
  if (!kinds) return [];
  const sources = household.accounts
    .filter((a) => kinds.includes(a.kind))
    .map((a) => ({ id: a.id, label: a.label || "Account" }));
  const leftover = household.assumptions?.leftoverInvestment;
  if (kind === "afterTaxWithdrawal" && isLeftoverInvested(leftover)) {
    sources.push({ id: LEFTOVER_ACCOUNT_ID, label: LEFTOVER_INVESTMENT_LABEL[leftover] });
  }
  return sources;
}

/** Select / revision-diff sentinel for a jointly owned after-tax account. */
export const JOINT_OWNER_VALUE = "__joint__";

export function isAfterTaxAccountKind(kind: AccountKind): boolean {
  return AFTER_TAX_ACCOUNT_KINDS.includes(kind);
}

/** Joint ownership is only valid for after-tax accounts on an MFJ plan. */
export function canAccountBeJoint(
  kind: AccountKind,
  filingStatus: FilingStatus,
): boolean {
  return filingStatus === "mfj" && isAfterTaxAccountKind(kind);
}

export function isJointAccount(
  account: Pick<Account, "joint" | "kind">,
  filingStatus: FilingStatus,
): boolean {
  return Boolean(account.joint) && canAccountBeJoint(account.kind, filingStatus);
}

/** Owner shown in the UI and revision history. */
export function accountOwnerLabel(
  account: Pick<Account, "ownerId" | "joint" | "kind">,
  people: Person[],
  filingStatus: FilingStatus,
): string {
  if (isJointAccount(account, filingStatus)) return "Both";
  return people.find((p) => p.id === account.ownerId)?.name || "Person";
}

/** Drop `joint` when the account kind or filing status cannot support it. */
export function healAccountJoint(
  account: Account,
  filingStatus: FilingStatus,
): void {
  if (account.joint && !canAccountBeJoint(account.kind, filingStatus)) {
    delete account.joint;
  }
}

/**
 * Last year anyone pays into the account: the year before its owner retires,
 * or before the later of the two retires when the account is joint
 * (contributions while either is working). New deposits default to it as
 * their end year, and no deposit pays in after it.
 */
export function accountDepositEndYear(
  account: Pick<Account, "ownerId" | "joint" | "kind">,
  people: Person[],
  filingStatus: FilingStatus,
): number | undefined {
  const years = isJointAccount(account, filingStatus)
    ? people.map((p) => p.retirementYear)
    : [people.find((p) => p.id === account.ownerId)?.retirementYear];
  const known = years.filter((y): y is number => Number.isFinite(y));
  if (known.length === 0) return undefined;
  return Math.max(...known) - 1;
}

/**
 * The plan's accounts with every deposit stopped once its owner retires
 * (`accountDepositEndYear`). A deposit that would only start after that is
 * dropped. Every engine path that reads deposits uses these accounts.
 */
export function contributionAccounts(household: Household): Account[] {
  return household.accounts.map((acc) => {
    const deposits = acc.deposits ?? [];
    if (deposits.length === 0) return acc;
    const last = accountDepositEndYear(acc, household.people, household.filingStatus);
    if (last == null) return acc;
    return {
      ...acc,
      deposits: deposits
        .filter((d) => !(d.startYear > last))
        .map((d) =>
          d.frequency === "oneTime" || (d.endYear != null && d.endYear <= last)
            ? d
            : { ...d, endYear: last },
        ),
    };
  });
}

/** Pension kinds, the incomes that carry a life-only / survivorship choice. */
export function isPensionIncome(kind: IncomeKind): boolean {
  return kind === "pension" || kind === "militaryPension";
}

/**
 * The pension's payout option, or undefined for incomes that aren't pensions.
 * A pension without one is life only.
 */
export function pensionPayout(
  income: Pick<IncomeSource, "kind" | "pensionPayout">,
): PensionPayout | undefined {
  if (!isPensionIncome(income.kind)) return undefined;
  return income.pensionPayout === "survivor" ? "survivor" : "lifeOnly";
}

export const DISABILITY_WAITING_DAYS: DisabilityWaitingDays[] = [30, 60, 90, 180];
export const DEFAULT_DISABILITY_WAITING_DAYS: DisabilityWaitingDays = 90;

export const DISABILITY_COVERAGE_LABELS: Record<DisabilityCoverage, string> = {
  full: "Full disability",
  partial: "Partial disability",
};

/** Share of the monthly benefit each coverage pays. */
const DISABILITY_COVERAGE_SHARE: Record<DisabilityCoverage, number> = {
  full: 1,
  partial: 0.5,
};

export function isDisabilityWaitingDays(
  value: unknown,
): value is DisabilityWaitingDays {
  return (DISABILITY_WAITING_DAYS as unknown[]).includes(value);
}

export function isDisabilityCoverage(value: unknown): value is DisabilityCoverage {
  return value === "full" || value === "partial";
}

/** The waiting period in days, or undefined for incomes that aren't disability. */
export function disabilityWaitingDays(
  income: Pick<IncomeSource, "kind" | "disabilityWaitingDays">,
): DisabilityWaitingDays | undefined {
  if (income.kind !== "disabilityInsurance") return undefined;
  return isDisabilityWaitingDays(income.disabilityWaitingDays)
    ? income.disabilityWaitingDays
    : DEFAULT_DISABILITY_WAITING_DAYS;
}

/** Full or partial, or undefined for incomes that aren't disability. */
export function disabilityCoverage(
  income: Pick<IncomeSource, "kind" | "disabilityCoverage">,
): DisabilityCoverage | undefined {
  if (income.kind !== "disabilityInsurance") return undefined;
  return income.disabilityCoverage === "partial" ? "partial" : "full";
}

/**
 * Average monthly share of a disability benefit actually paid in
 * `calendarYear`. Partial disability pays half. The waiting period runs from
 * January 1 of the first benefit year, so that year pays only the months left
 * after it (30 days is one month): a 90-day wait pays 9 of 12 months. Other
 * incomes always return 1.
 */
function disabilityPayoutShare(
  income: IncomeSource,
  calendarYear: number,
  firstYear: number,
): number {
  const coverage = disabilityCoverage(income);
  const waitingDays = disabilityWaitingDays(income);
  if (coverage == null || waitingDays == null) return 1;
  const share = DISABILITY_COVERAGE_SHARE[coverage];
  if (calendarYear !== firstYear) return share;
  const waitingMonths = Math.min(12, waitingDays / 30);
  return (share * (12 - waitingMonths)) / 12;
}

/**
 * Income key for the fixed lifetime income an account pays once a
 * Survivorship or Long-term care event happens (`draw:<accountId>`).
 */
export function eventWithdrawalKey(accountId: string): string {
  return `draw:${accountId}`;
}

/**
 * Income key for what an account adds on top of that income when the year
 * still comes up short (`topup:<accountId>`).
 */
export function eventTopUpKey(accountId: string): string {
  return `topup:${accountId}`;
}

/** Whether an income kind withdraws from (and depletes) a specific account. */
export function isWithdrawalIncome(kind: IncomeKind): boolean {
  return kind in WITHDRAWAL_SOURCE_KINDS;
}

/** An account withdrawal whose amount comes from the payout table by age. */
export function usesIncomeTable(
  income: Pick<IncomeSource, "kind" | "amountSource">,
): boolean {
  return (
    isWithdrawalIncome(income.kind) &&
    (income.amountSource === "incomeTable" || income.amountSource === "levelIncome")
  );
}

/** Yearly share of the balance a new percent-of-balance withdrawal takes. */
export const DEFAULT_WITHDRAWAL_PERCENT = 0.04;

/** An account withdrawal that takes a share of the account's balance each year. */
export function usesPercentOfBalance(
  income: Pick<IncomeSource, "kind" | "amountSource">,
): boolean {
  return isWithdrawalIncome(income.kind) && income.amountSource === "percentOfBalance";
}

/** Years a new "empty by a year" inherited IRA pays out over by default. */
export const DEFAULT_INHERITED_IRA_YEARS = 10;

/**
 * Years an inherited IRA withdrawal pays the account out over (5 or 10), or
 * null when the income isn't one with a fixed term. An "empty by a year"
 * payout has its term in `depleteByYear`: see `inheritedIraLastYear`.
 */
export function inheritedIraYears(
  income: Pick<IncomeSource, "kind" | "amountSource">,
): number | null {
  if (!isWithdrawalIncome(income.kind)) return null;
  if (income.amountSource === "inheritedIra5") return 5;
  if (income.amountSource === "inheritedIra10") return 10;
  return null;
}

/** An account withdrawal that empties an inherited IRA over time. */
export function usesInheritedIra(
  income: Pick<IncomeSource, "kind" | "amountSource">,
): boolean {
  if (!isWithdrawalIncome(income.kind)) return false;
  return inheritedIraYears(income) != null || income.amountSource === "inheritedIraByYear";
}

/**
 * The first and last calendar year an inherited IRA withdrawal pays out
 * (the account is empty at the end of the last), or null when the income
 * isn't one. The first is the income's start year, or the projection start.
 * The last is 5 or 10 years on, or `depleteByYear` (never before the first).
 */
export function inheritedIraWindow(
  income: Pick<IncomeSource, "kind" | "amountSource" | "startYear" | "depleteByYear">,
  projectionStart: number,
): { first: number; last: number } | null {
  if (!usesInheritedIra(income)) return null;
  const first = income.startYear ?? projectionStart;
  const years = inheritedIraYears(income);
  if (years != null) return { first, last: first + years - 1 };
  const chosen = income.depleteByYear;
  const last =
    chosen != null && Number.isFinite(chosen)
      ? Math.round(chosen)
      : first + DEFAULT_INHERITED_IRA_YEARS - 1;
  return { first, last: Math.max(first, last) };
}

/** The yearly share of the balance a percent-of-balance withdrawal takes. */
export function withdrawalPercent(income: Pick<IncomeSource, "withdrawalPercent">): number {
  const pct = income.withdrawalPercent;
  if (pct == null || !Number.isFinite(pct) || pct < 0) return DEFAULT_WITHDRAWAL_PERCENT;
  return pct;
}

/**
 * A US tax return covers at most two adults (taxpayer + spouse). Dependents are
 * not modeled as separate retirement "people", so MFJ plans hold exactly two
 * people and single / head-of-household plans hold one.
 */
export function maxPeople(status: FilingStatus): number {
  return status === "mfj" ? 2 : 1;
}

function makeSpouse(): Person {
  return { id: uid("p"), name: "" };
}

/** Whether the household has enough data to run a projection. */
export function isHouseholdReady(household: Household): boolean {
  const required = maxPeople(household.filingStatus);
  if (household.people.length < required) return false;
  return household.people.every(
    (p) =>
      p.name.trim().length > 0 &&
      Number.isFinite(p.birthYear) &&
      Number.isFinite(p.retirementYear),
  );
}

/**
 * Whether this still looks like a brand-new empty plan (no people details and
 * no accounts / income / property / expenses). Used to decide whether to open
 * the first-run name prompt - a finished plan can omit accounts/income and
 * must not be treated as blank.
 */
export function isUntouchedHousehold(household: Household): boolean {
  if (household.accounts.length > 0) return false;
  if (household.incomes.length > 0) return false;
  if (household.realEstate.length > 0) return false;
  if (household.expenses.length > 0) return false;
  return household.people.every(
    (p) =>
      p.name.trim().length === 0 &&
      !Number.isFinite(p.birthYear) &&
      !Number.isFinite(p.retirementYear),
  );
}

function withoutJoint(account: Account, ownerId: string): Account {
  const next = { ...account, ownerId };
  delete next.joint;
  return next;
}

/**
 * Enforce the people rules for a filing status: single and head of household
 * keep one person, married keeps exactly two (adding a spouse if needed).
 * Accounts and income belonging to a removed person are dropped along with
 * them. Joint after-tax accounts stay: joint is cleared and the owner falls
 * back to whoever remains.
 */
export function applyFilingStatus(
  household: Household,
  filingStatus: FilingStatus,
): Household {
  const limit = maxPeople(filingStatus);
  let people = household.people.slice(0, limit);
  if (filingStatus === "mfj" && people.length < 2) {
    people = [...people, makeSpouse()];
  }

  const validIds = new Set(people.map((p) => p.id));
  const remainingOwnerId = people[0]?.id;
  const accounts = household.accounts.flatMap((a) => {
    const keepJoint =
      Boolean(a.joint) &&
      isAfterTaxAccountKind(a.kind) &&
      remainingOwnerId != null;
    if (validIds.has(a.ownerId)) {
      if (a.joint && filingStatus !== "mfj") return [withoutJoint(a, a.ownerId)];
      return [a];
    }
    if (keepJoint) return [withoutJoint(a, remainingOwnerId)];
    return [];
  });
  // The leftover money's account isn't in `accounts` but stays a valid source.
  const accountIds = new Set([...accounts.map((a) => a.id), LEFTOVER_ACCOUNT_ID]);

  const incomes = household.incomes
    .filter((i) => validIds.has(i.ownerId))
    // Clear references to any account that was just removed.
    .map((i) =>
      i.drawsFromAccountId && !accountIds.has(i.drawsFromAccountId)
        ? { ...i, drawsFromAccountId: undefined }
        : i,
    );

  // Keep a valid main person at all times: if the previous one was dropped by
  // the filing-status change, fall back to whoever remains.
  const mainPersonId =
    household.mainPersonId && validIds.has(household.mainPersonId)
      ? household.mainPersonId
      : people[0]?.id;

  return {
    ...household,
    filingStatus,
    people,
    accounts,
    incomes,
    mainPersonId,
  };
}

/** Inclusive start/end: omitted bounds mean the source runs the whole plan. */
export function isIncomeActive(
  income: IncomeSource,
  calendarYear: number,
): boolean {
  if (income.startYear != null && calendarYear < income.startYear) return false;
  if (income.endYear != null && calendarYear > income.endYear) return false;
  return true;
}

/** An income's growth start: `incomeStart` unless set to `today`. */
export function incomeGrowthFrom(income: Pick<IncomeSource, "growthFrom">): IncomeGrowthFrom {
  return income.growthFrom === "today" ? "today" : "incomeStart";
}

/** The calendar year of `asOfDate` (YYYY-MM-DD), or undefined without one. */
export function asOfYear(asOfDate?: string): number | undefined {
  const match = asOfDate ? /^(\d{4})-/.exec(asOfDate) : null;
  return match ? Number(match[1]) : undefined;
}

/**
 * Monthly income in `calendarYear`. By default the entered amount is what
 * you receive in the start year (or the first projection year if start is
 * omitted), and growth only compounds after that. An income set to grow from
 * `today` is in today's dollars instead and compounds from `todayYear` (the
 * year of `asOfDate`; the projection start when there's none), so it has
 * grown by its start. `growthDelayYears` adds flat years either way.
 * Inactive years are 0.
 */
export function incomeMonthlyForYear(
  income: IncomeSource,
  calendarYear: number,
  projectionStart: number,
  todayYear?: number,
): number {
  if (!isIncomeActive(income, calendarYear)) return 0;
  const rate = Number.isFinite(income.growthRate) ? income.growthRate : 0;
  const delay = income.growthDelayYears ?? 0;
  const growthStart = income.startYear ?? projectionStart;
  const base =
    incomeGrowthFrom(income) === "today" ? (todayYear ?? projectionStart) : growthStart;
  const periods = Math.max(0, calendarYear - base - delay);
  return (
    (income.monthlyAmount || 0) *
    Math.pow(1 + rate, periods) *
    disabilityPayoutShare(income, calendarYear, growthStart)
  );
}

/** Inclusive start/end: omitted bounds mean the expense runs the whole plan. */
export function isExpenseActive(
  expense: Expense,
  calendarYear: number,
): boolean {
  if (expense.startYear != null && calendarYear < expense.startYear) return false;
  if (expense.endYear != null && calendarYear > expense.endYear) return false;
  return true;
}

/** An expense's growth start: `expenseStart` unless set to `today`. */
export function expenseGrowthFrom(expense: Pick<Expense, "growthFrom">): ExpenseGrowthFrom {
  return expense.growthFrom === "today" ? "today" : "expenseStart";
}

/**
 * Monthly spend in `calendarYear`. By default the entered amount is what you
 * spend in the start year (or the first projection year if start is
 * omitted), and growth only compounds after that. An expense set to grow from
 * `today` is in today's dollars instead and compounds from `todayYear` (the
 * year of `asOfDate`; the projection start when there's none). Inactive
 * years are 0.
 */
export function expenseMonthlyForYear(
  expense: Expense,
  calendarYear: number,
  projectionStart: number,
  todayYear?: number,
): number {
  if (!isExpenseActive(expense, calendarYear)) return 0;
  const monthly =
    expense.frequency === "yearly" ? expense.amount / 12 : expense.amount;
  const rate = Number.isFinite(expense.growthRate) ? expense.growthRate : 0;
  const growthStart =
    expenseGrowthFrom(expense) === "today"
      ? (todayYear ?? projectionStart)
      : (expense.startYear ?? projectionStart);
  const periods = Math.max(0, calendarYear - growthStart);
  return monthly * Math.pow(1 + rate, periods);
}

/** Years the expense runs, e.g. "2028 to 2032", "2028 onward", "through 2032". */
export function expenseYearsLabel(expense: Expense): string | undefined {
  if (expense.startYear == null && expense.endYear == null) return undefined;
  if (expense.startYear != null && expense.endYear != null) {
    if (expense.startYear === expense.endYear) return String(expense.startYear);
    return `${expense.startYear} to ${expense.endYear}`;
  }
  if (expense.startYear != null) return `${expense.startYear} onward`;
  return `through ${expense.endYear}`;
}

/**
 * The one-time 100% depreciation entries that count: not hidden one by one,
 * and not all switched off with `assumptions.hideOneTimeDepreciation`.
 */
export function visibleOneTimeDepreciation(
  household: Pick<Household, "oneTimeDepreciation" | "assumptions">,
): OneTimeDepreciation[] {
  if (household.assumptions?.hideOneTimeDepreciation) return [];
  return (household.oneTimeDepreciation ?? []).filter((d) => !d.hidden);
}
