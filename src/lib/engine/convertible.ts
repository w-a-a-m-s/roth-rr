import type { Household } from "@/lib/domain/types";
import { accountGrowthForYear } from "@/lib/engine/marketHistory";
import {
  fixIncomeTableAmounts,
  fixInheritedIraAmounts,
  incomeTableAccountGrowth,
  withdrawalAnnualForYear,
} from "@/lib/engine/incomeTable";
import {
  accountGrowsInYear,
  contributionAccounts,
  asOfYear,
  firstYearGrowthFraction,
  isIncomeActive,
} from "@/lib/domain/household";
import { allowsRmdYearConversions, personRmdAge } from "@/lib/domain/rmd";
import { uniformLifetimeDenominator } from "@/lib/config/rmdTable";
import {
  projectionStartYear,
  projectionYears,
} from "@/lib/engine/project";
import {
  depositAmountForYear,
  openingBalance,
} from "@/lib/engine/deposits";


function ownerConvertibleInYear(
  household: Household,
  ownerId: string,
  calendarYear: number,
): boolean {
  // With RMD-year conversions on, every year can convert (after the RMD).
  if (allowsRmdYearConversions(household)) return true;
  const owner = household.people.find((p) => p.id === ownerId);
  const rmdAge = personRmdAge(owner);
  const age = calendarYear - (owner?.birthYear ?? NaN);
  // Missing birth year → still convertible (matches the projection engine).
  if (rmdAge == null || !Number.isFinite(age)) return true;
  return age < rmdAge;
}

/**
 * Number of leading projection years in which at least one person is still
 * below their birth-year RMD age - i.e. the years a conversion can actually
 * take effect. Conversions in later years are ignored by the engine, so this
 * is the window a default "spread evenly" distribution fills. With RMD-year
 * conversions on, it's every projection year.
 */
export function conversionYears(household: Household): number {
  const start = projectionStartYear(household);
  const n = projectionYears(household);
  if (!Number.isFinite(start) || !Number.isFinite(n)) return 0;
  // With RMD-year conversions on, the window is the whole projection.
  if (allowsRmdYearConversions(household)) return n;
  let count = 0;
  for (let i = 0; i < n; i++) {
    const calendarYear = start + i;
    const anyPreRmd = household.people.some((p) => {
      const rmdAge = personRmdAge(p);
      if (rmdAge == null) return false;
      const age = calendarYear - (p.birthYear ?? NaN);
      return Number.isFinite(age) && age < rmdAge;
    });
    if (!anyPreRmd) break;
    count++;
  }
  return count;
}

/**
 * Total dollars that can be converted over the conversion window: starting
 * tax-deferred balances, grown year by year, minus retirement withdrawals.
 *
 * Mirrors the projection engine's growth and withdrawal steps with no
 * conversions applied, then banks each account in its last pre-RMD year (so
 * growth after that owner reaches RMD is not counted). Equals
 * initial + cumulative growth - cumulative withdrawals for accounts that stay
 * convertible through the window. `asOfDate` is the date the balances were
 * entered (today, in the app), as in `projectScenario`.
 */
export function convertibleTotal(
  household: Household,
  asOfDate?: string,
): number {
  const start = projectionStartYear(household);
  const years = conversionYears(household);
  if (!Number.isFinite(start) || years < 1) return 0;

  const retirementAccounts = contributionAccounts(household).filter(
    (acc) => acc.kind === "retirementTaxable",
  );
  const balances: Record<string, number> = {};
  for (const acc of retirementAccounts) {
    balances[acc.id] = Math.max(0, openingBalance(acc, start, asOfDate));
  }

  // Table incomes' fixed yearly amounts (see `lib/engine/incomeTable.ts`).
  const tableIncome: Record<string, number> = {};
  let banked = 0;
  // RMD years in the window (RMD-year conversions on) take the RMD out of
  // the convertible money, figured from the prior December 31 balance.
  const rmdYears = allowsRmdYearConversions(household);
  let priorYearEnd: Record<string, number> = { ...balances };

  for (let i = 0; i < years; i++) {
    const calendarYear = start + i;

    // Grow balances. Same order as `projectScenario`, including the
    // retirement delay (first growth in the owner's retirement year) and an
    // income-table account's 8%.
    fixIncomeTableAmounts(household, calendarYear, balances, tableIncome);
    const tableAccounts = incomeTableAccountGrowth(household, tableIncome);
    for (const acc of retirementAccounts) {
      const tableGrowth = tableAccounts.get(acc.id);
      if (tableGrowth != null) {
        balances[acc.id] *= 1 + tableGrowth;
        continue;
      }
      if (!accountGrowsInYear(acc, household.people, calendarYear, start)) {
        continue;
      }
      balances[acc.id] *= 1 + accountGrowthForYear(household, acc, i);
    }

    // Retirement draws deplete their source accounts (same caps as the engine),
    // and count toward the account's RMD.
    const drawnByAccount: Record<string, number> = {};
    fixInheritedIraAmounts(
      household,
      calendarYear,
      start,
      balances,
      tableIncome,
      i === 0 ? firstYearGrowthFraction(start, asOfDate) : 1,
    );
    for (const income of household.incomes) {
      if (income.kind !== "retirementDraw") continue;
      if (!isIncomeActive(income, calendarYear)) continue;
      const accId = income.drawsFromAccountId;
      if (!accId || balances[accId] == null) continue;
      const withdraw = withdrawalAnnualForYear(
        income,
        calendarYear,
        start,
        asOfYear(asOfDate),
        tableIncome,
      );
      // Year 0 draws only what's left of the year from today's balance.
      const share = i === 0 ? firstYearGrowthFraction(start, asOfDate) : 1;
      const take = Math.min(Math.max(0, balances[accId]), Math.max(0, withdraw) * share);
      balances[accId] -= take;
      drawnByAccount[accId] = (drawnByAccount[accId] ?? 0) + take;
    }

    // Deposits land after growth and withdrawals, same as in `projectScenario`,
    // so money paid in during the window is convertible too.
    for (const acc of retirementAccounts) {
      for (const deposit of acc.deposits ?? []) {
        balances[acc.id] += depositAmountForYear(deposit, calendarYear);
      }
    }

    for (const acc of rmdYears ? retirementAccounts : []) {
      const owner = household.people.find((p) => p.id === acc.ownerId);
      const rmdAge = personRmdAge(owner);
      const age = calendarYear - (owner?.birthYear ?? NaN);
      if (rmdAge == null || !(age >= rmdAge)) continue;
      const required = Math.max(
        0,
        Math.max(0, priorYearEnd[acc.id] ?? 0) / uniformLifetimeDenominator(age) -
          (drawnByAccount[acc.id] ?? 0),
      );
      balances[acc.id] = Math.max(0, balances[acc.id] - required);
    }
    priorYearEnd = { ...balances };

    const isLastYear = i === years - 1;
    for (const acc of retirementAccounts) {
      if (!ownerConvertibleInYear(household, acc.ownerId, calendarYear)) {
        continue;
      }

      const convertibleNext = ownerConvertibleInYear(
        household,
        acc.ownerId,
        calendarYear + 1,
      );
      if (!isLastYear && convertibleNext) continue;

      // Last chance to convert this account: bank the progressive balance.
      banked += Math.max(0, balances[acc.id] ?? 0);
      balances[acc.id] = 0;
    }
  }

  return banked;
}
