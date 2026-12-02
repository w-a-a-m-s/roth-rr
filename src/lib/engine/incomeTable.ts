import type { Household, IncomeSource } from "@/lib/domain/types";
import {
  incomeMonthlyForYear,
  isIncomeActive,
  usesIncomeTable,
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
 * The withdrawal's yearly amount: the fixed table amount for a table income,
 * this year's share of the balance for a percent-of-balance one, otherwise the entered monthly amount grown, times 12.
 */
export function withdrawalAnnualForYear(
  income: IncomeSource,
  calendarYear: number,
  projectionStart: number,
  todayYear: number | undefined,
  fixed: Record<string, number>,
): number {
  if (!usesIncomeTable(income) && !usesPercentOfBalance(income)) {
    return incomeMonthlyForYear(income, calendarYear, projectionStart, todayYear) * 12;
  }
  if (!isIncomeActive(income, calendarYear)) return 0;
  return fixed[income.id] ?? 0;
}
