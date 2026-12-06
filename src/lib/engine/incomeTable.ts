import type { Household, IncomeSource } from "@/lib/domain/types";
import {
  incomeMonthlyForYear,
  inheritedIraWindow,
  isIncomeActive,
  usesIncomeTable,
  usesInheritedIra,
  usesPercentOfBalance,
  withdrawalPercent,
} from "@/lib/domain/household";
import {
  LIFE_INSURANCE_PROCEEDS_GROWTH,
  lifeInsurancePayoutRate,
} from "@/lib/config/lifeInsurancePayout";
import { levelIncomeRate } from "@/lib/config/ltcRiderLevelIncome";
import { LTC_RIDER_GROWTH } from "@/lib/domain/longTermCare";

/**
 * Account withdrawals on the income table (`amountSource: "incomeTable"`,
 * RILA, or `"levelIncome"`, FIA).
 *
 * The first year the income pays, its yearly amount is fixed at the source
 * account's January balance (before that year's growth) times the payout
 * table's rate for the owner's age that year: the same table the
 * Survivorship and Long-term care lifetime income uses. It stays that amount
 * for life, and it's guaranteed: once the account is empty `projectScenario`
 * still pays it in full, taxed like the account's money. From that year the account grows 8% a year instead of its own
 * rate. The FIA choice takes its rate from the LTC rider's Level Income
 * table instead (issued that year: the owner's age, 0 completed years), never
 * doubled, and the account grows the LTC rider's 4.875% (`LTC_RIDER_GROWTH`).
 * `projectScenario`, `convertibleTotal` and Empty by RMD all walk it
 * through these helpers.
 *
 * Percent-of-balance withdrawals (`amountSource: "percentOfBalance"`) ride the
 * same helpers: every year their amount is reset to the January balance times
 * `withdrawalPercent`. They aren't guaranteed and the account keeps its own
 * growth, so they never join `incomeTableAccountGrowth`.
 */

/** Yearly growth of an account once it pays a RILA income-table income. */
export const INCOME_TABLE_GROWTH = LIFE_INSURANCE_PROCEEDS_GROWTH;

/** Yearly growth of an account once it pays an FIA income: the LTC rider's. */
export const FIA_INCOME_GROWTH = LTC_RIDER_GROWTH;

/** The account's yearly growth once this table income pays. */
export function incomeTableGrowth(income: Pick<IncomeSource, "amountSource">): number {
  return income.amountSource === "levelIncome" ? FIA_INCOME_GROWTH : INCOME_TABLE_GROWTH;
}

/** Payout rate for the income's owner in `calendarYear`. */
export function incomeTableRate(
  household: Pick<Household, "people">,
  income: Pick<IncomeSource, "ownerId" | "amountSource">,
  calendarYear: number,
): number {
  const owner = household.people.find((p) => p.id === income.ownerId);
  const age = calendarYear - (owner?.birthYear ?? NaN);
  if (income.amountSource === "levelIncome") return levelIncomeRate(age, 0);
  return lifeInsurancePayoutRate(age);
}

/**
 * Fix the yearly amount of every table income that starts paying this year,
 * and set this year's amount of every percent-of-balance withdrawal.
 * Call it before the year's growth, with this January's balances. `fixed` is
 * updated in place and keeps the table amounts for later years.
 */
export function fixIncomeTableAmounts(
  household: Household,
  calendarYear: number,
  balances: Record<string, number>,
  fixed: Record<string, number>,
): void {
  for (const income of household.incomes) {
    if (usesPercentOfBalance(income)) {
      const accId = income.drawsFromAccountId;
      if (!accId || balances[accId] == null) continue;
      fixed[income.id] = Math.max(0, balances[accId]) * withdrawalPercent(income);
      continue;
    }
    if (!usesIncomeTable(income)) continue;
    if (fixed[income.id] != null) continue;
    if (!isIncomeActive(income, calendarYear)) continue;
    const accId = income.drawsFromAccountId;
    if (!accId || balances[accId] == null) continue;
    fixed[income.id] =
      Math.max(0, balances[accId]) * incomeTableRate(household, income, calendarYear);
  }
}

/**
 * Accounts paying a table income that has started, with their yearly growth:
 * 8% for RILA, the LTC rider's 4.875% for FIA. An account paying both takes
 * the lower.
 */
export function incomeTableAccountGrowth(
  household: Household,
  fixed: Record<string, number>,
): Map<string, number> {
  const growth = new Map<string, number>();
  for (const income of household.incomes) {
    const accId = income.drawsFromAccountId;
    if (fixed[income.id] == null || !accId) continue;
    if (!usesIncomeTable(income)) continue;
    const rate = incomeTableGrowth(income);
    growth.set(accId, Math.min(rate, growth.get(accId) ?? rate));
  }
  return growth;
}

/**
 * Set this year's draw of every inherited IRA withdrawal (`inheritedIra5` /
 * `inheritedIra10` / `inheritedIraByYear`, see `inheritedIraWindow`). Call
 * it after the year's growth and before the draws,
 * with the grown balances. The draw is the level yearly amount that empties
 * what's left by the end of the payout's last year, growing at the account's
 * own rate in between, so the growth is paid out too. It's figured again
 * every year from the real balance, so a year that grows more or less than
 * that (market history, a conversion) just moves the later draws, and the
 * last year always takes everything left.
 *
 * `yearFraction` is the share of year 0 still ahead of today: only that
 * share of the year's draw comes out of the balance (the draws before today
 * already did), so the amount is sized for it.
 */
export function fixInheritedIraAmounts(
  household: Household,
  calendarYear: number,
  projectionStart: number,
  balances: Record<string, number>,
  fixed: Record<string, number>,
  yearFraction = 1,
): void {
  for (const income of household.incomes) {
    const window = inheritedIraWindow(income, projectionStart);
    if (window == null) continue;
    fixed[income.id] = 0;
    const accId = income.drawsFromAccountId;
    if (!accId || balances[accId] == null) continue;
    if (!isIncomeActive(income, calendarYear)) continue;
    const yearsLeft = window.last + 1 - calendarYear;
    if (calendarYear < window.first || yearsLeft <= 0) continue;
    const balance = Math.max(0, balances[accId]);
    const acc = household.accounts.find((a) => a.id === accId);
    const growth = 1 + Math.max(-0.99, acc?.growthRate ?? 0);
    // This year's draw plus the later years' draws, each discounted back to
    // now at the account's growth, must add up to today's balance.
    let later = 0;
    for (let k = 1; k < yearsLeft; k++) later += Math.pow(growth, -k);
    const denominator = yearFraction + later;
    fixed[income.id] = denominator > 0 ? balance / denominator : balance;
  }
}

/**
 * The withdrawal's yearly amount: the fixed table amount for a table income,
 * this year's share of the balance for a percent-of-balance one, the year's
 * payout for an inherited IRA, otherwise the entered monthly amount grown, times 12.
 */
export function withdrawalAnnualForYear(
  income: IncomeSource,
  calendarYear: number,
  projectionStart: number,
  todayYear: number | undefined,
  fixed: Record<string, number>,
): number {
  if (!usesIncomeTable(income) && !usesPercentOfBalance(income) && !usesInheritedIra(income)) {
    return incomeMonthlyForYear(income, calendarYear, projectionStart, todayYear) * 12;
  }
  if (!isIncomeActive(income, calendarYear)) return 0;
  return fixed[income.id] ?? 0;
}
