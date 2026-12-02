import { describe, expect, it } from "vitest";
import type { Household, IncomeSource } from "@/lib/domain/types";
import type { ProjectionRow } from "@/lib/engine/types";
import { projectScenario, projectionYears } from "@/lib/engine/project";
import { convertibleTotal } from "@/lib/engine/convertible";

// Andre (born 1964) retires in 2034 at 70 and draws his 403(b) from the
// income table. The account earns 5% on its own, so the table's 8% shows.
function plan(draw: Partial<IncomeSource> = {}): Household {
  return {
    filingStatus: "single",
    residenceState: "FL",
    people: [{ id: "p", name: "Andre", birthYear: 1964, retirementYear: 2034 }],
    accounts: [
      { id: "ira", label: "403(b)", ownerId: "p", kind: "retirementTaxable", balance: 500_000, growthRate: 0.05, retirementType: "403b", growthStart: "planStart" },
    ],
    incomes: [
      {
        id: "draw",
        label: "403(b) draw",
        ownerId: "p",
        kind: "retirementDraw",
        monthlyAmount: 1_000,
        growthRate: 0.02,
        taxability: "full",
        drawsFromAccountId: "ira",
        startYear: 2034,
        amountSource: "incomeTable",
        ...draw,
      },
    ],
    realEstate: [],
    expenses: [],
    assumptions: { expenseGrowth: 0, finalAge: 90 },
    optimizer: { strategy: "manual", manualSchedule: [] },
  };
}

function rows(household: Household): ProjectionRow[] {
  return projectScenario(household, new Array(projectionYears(household)).fill(0));
}

const at = (r: ProjectionRow[], year: number) => r.find((row) => row.calendarYear === year)!;

describe("withdrawals on the income table", () => {
  it("pays the January balance times the age rate, fixed for life", () => {
    const r = rows(plan());
    // Andre is 70 in 2034: 6.8% on the single life table.
    const income = 500_000 * 0.068;
    expect(at(r, 2034).incomeMonthly.draw * 12).toBeCloseTo(income, 6);
    expect(at(r, 2040).incomeMonthly.draw * 12).toBeCloseTo(income, 6);
  });

  it("grows the account 8% a year instead of its own rate", () => {
    const r = rows(plan());
    const income = 500_000 * 0.068;
    const end2034 = 500_000 * 1.08 - income;
    // No RMD yet at 70 (born 1964: 75), so the balance is growth less the draw.
    expect(at(r, 2034).balances.ira).toBeCloseTo(end2034, 4);
    expect(at(r, 2035).balances.ira).toBeCloseTo(end2034 * 1.08 - income, 4);
  });

  it("keeps the entered amount and the account's rate otherwise", () => {
    const r = rows(plan({ amountSource: undefined }));
    expect(at(r, 2034).incomeMonthly.draw).toBeCloseTo(1_000, 6);
    expect(at(r, 2034).balances.ira).toBeCloseTo(500_000 * 1.05 - 12_000, 4);
  });

  it("starts at the projection start when the income has no start year", () => {
    const h = plan({ startYear: undefined });
    h.assumptions.startYear = 2030;
    const r = rows(h);
    // Andre is 66 in 2030: 6.4%.
    expect(at(r, 2030).incomeMonthly.draw * 12).toBeCloseTo(500_000 * 0.064, 6);
  });

  it("pays 6.8% at 70 for a married owner too (the single life column)", () => {
    // Born 1957, retiring in 2027 with a DROP that stays flat until then.
    const h = plan({ startYear: undefined });
    h.filingStatus = "mfj";
    h.people = [
      { id: "p", name: "Christine", birthYear: 1957, retirementYear: 2027 },
      { id: "s", name: "Oswald", birthYear: 1958, retirementYear: 2027 },
    ];
    h.accounts = [
      { id: "ira", label: "DROP", ownerId: "p", kind: "retirementTaxable", balance: 289_349, growthRate: 0.06, retirementType: "drop" },
    ];
    const r = rows(h);
    expect(at(r, 2027).incomeMonthly.draw * 12).toBeCloseTo(289_349 * 0.068, 6);
  });

  it("walks the same draw in the convertible total", () => {
    const table = convertibleTotal(plan());
    const entered = convertibleTotal(plan({ amountSource: undefined }));
    expect(table).not.toBeCloseTo(entered, 0);
  });
});

describe("the income table's lifetime guarantee", () => {
  // A small 403(b): the table pays 6.8% of $10,000 from 70, fixed.
  function small(draw: Partial<IncomeSource> = {}): Household {
    const h = plan(draw);
    h.accounts[0].balance = 10_000;
    return h;
  }

  it("keeps paying the full income, taxed, after the account is empty", () => {
    const h = small();
    // Empty it fast: a second, entered draw from the same account.
    h.incomes.push({
      id: "extra",
      label: "Extra",
      ownerId: "p",
      kind: "retirementDraw",
      monthlyAmount: 2_000,
      growthRate: 0,
      taxability: "full",
      drawsFromAccountId: "ira",
      startYear: 2034,
    });
    const r = rows(h);
    const income = 10_000 * 0.068;
    const late = at(r, 2045);
    expect(late.balances.ira).toBe(0);
    expect(late.incomeMonthly.draw * 12).toBeCloseTo(income, 6);
    expect(late.incomeMonthly.extra ?? 0).toBe(0);
    expect(late.grossTaxableIncome).toBeGreaterThanOrEqual(income - 1e-6);
  });

  it("stops an entered draw at an empty account", () => {
    const h = small({ amountSource: undefined, monthlyAmount: 2_000, growthRate: 0 });
    const late = at(rows(h), 2045);
    expect(late.balances.ira).toBe(0);
    expect(late.incomeMonthly.draw ?? 0).toBe(0);
  });
});

describe("the FIA income (Level Income table)", () => {
  it("pays the LTC rider's Level Income rate, never doubled, fixed for life", () => {
    const r = rows(plan({ amountSource: "levelIncome" }));
    // Andre is 70 in 2034: issue age 70, 0 completed years, 8.3%.
    const income = 500_000 * 0.083;
    expect(at(r, 2034).incomeMonthly.draw * 12).toBeCloseTo(income, 6);
    expect(at(r, 2040).incomeMonthly.draw * 12).toBeCloseTo(income, 6);
  });

  it("grows the account at the LTC rider's 4.875% a year", () => {
    const r = rows(plan({ amountSource: "levelIncome" }));
    const income = 500_000 * 0.083;
    const end2034 = 500_000 * 1.04875 - income;
    expect(at(r, 2034).balances.ira).toBeCloseTo(end2034, 4);
    expect(at(r, 2035).balances.ira).toBeCloseTo(end2034 * 1.04875 - income, 4);
  });

  it("keeps paying after the account is empty", () => {
    const h = plan({ amountSource: "levelIncome" });
    h.accounts[0].balance = 10_000;
    h.incomes.push({
      id: "extra",
      label: "Extra",
      ownerId: "p",
      kind: "retirementDraw",
      monthlyAmount: 2_000,
      growthRate: 0,
      taxability: "full",
      drawsFromAccountId: "ira",
      startYear: 2034,
    });
    const late = at(rows(h), 2045);
    expect(late.balances.ira).toBe(0);
    expect(late.incomeMonthly.draw * 12).toBeCloseTo(10_000 * 0.083, 6);
  });
});

describe("withdrawals as a percent of the account's value", () => {
  const pct = (p?: number) =>
    plan({ amountSource: "percentOfBalance", withdrawalPercent: p });

  it("takes the percent of each January balance, so the draw moves with the account", () => {
    const r = rows(pct(0.04));
    // 2034: January balance $500,000, 4% out, account keeps its own 5%.
    const draw2034 = 500_000 * 0.04;
    expect(at(r, 2034).incomeMonthly.draw * 12).toBeCloseTo(draw2034, 6);
    const end2034 = 500_000 * 1.05 - draw2034;
    expect(at(r, 2034).balances.ira).toBeCloseTo(end2034, 4);
    // 2035 draws 4% of the new January balance.
    expect(at(r, 2035).incomeMonthly.draw * 12).toBeCloseTo(end2034 * 0.04, 6);
    expect(at(r, 2035).balances.ira).toBeCloseTo(end2034 * 1.05 - end2034 * 0.04, 4);
  });

  it("defaults to 4% when no percent is set", () => {
    const r = rows(pct());
    expect(at(r, 2034).incomeMonthly.draw * 12).toBeCloseTo(500_000 * 0.04, 6);
  });

  it("pays nothing before its start year", () => {
    const h = pct(0.05);
    h.assumptions.startYear = 2030;
    const r = rows(h);
    expect(at(r, 2033).incomeMonthly.draw ?? 0).toBe(0);
    expect(at(r, 2034).incomeMonthly.draw).toBeGreaterThan(0);
  });

  it("walks the same draw in the convertible total", () => {
    const percent = convertibleTotal(pct(0.1));
    const entered = convertibleTotal(plan({ amountSource: undefined }));
    expect(percent).toBeLessThan(entered);
  });
});
