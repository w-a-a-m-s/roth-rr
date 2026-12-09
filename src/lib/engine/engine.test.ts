import { describe, it, expect } from "vitest";
import { FALLBACK_REFERENCE_DATA } from "@/lib/externalData/fallback";
import { calculate } from "@/lib/calculate";
import evenCase from "@/lib/engine/golden/cases/conversion-year-after-tax-even.json";
import { levelPayment } from "@/lib/engine/amortization";
import { propertyDepreciation } from "@/lib/engine/project";
import { indexedFederalTax } from "@/lib/engine/taxIndexing";
import { SAMPLE_HOUSEHOLD } from "@/lib/config/sampleData";
import { primaryRmdAge } from "@/lib/domain/rmd";
import {
  primaryPersonId,
  projectScenario,
  projectionYears,
  projectionStartYear,
  retirementStartYear,
} from "@/lib/engine/project";
import { shiftSchedule } from "@/lib/optimizer/shiftSchedule";
import type { Deposit, Household, IncomeSource } from "@/lib/domain/types";
import { withdrawalSources } from "@/lib/domain/household";
import {
  afterTaxAssets,
  preTaxAssets,
  runRothScenario,
  runScenario,
} from "@/lib/engine/runScenario";
import {
  capitalGainsTaxByBracket,
  capitalGainsTaxStacked,
  progressiveTax,
  progressiveTaxByBracket,
} from "@/lib/engine/tax";
import { manualSchedule } from "@/lib/optimizer/strategies/manual";
import {
  FALLBACK_FEDERAL_TAX,
  RENTAL_LOSS_SPECIAL_ALLOWANCE,
} from "@/lib/config/federalTax";

const zeros = (n: number) => new Array(n).fill(0);

describe("progressive tax (MFJ brackets)", () => {
  const brackets = FALLBACK_FEDERAL_TAX.brackets.mfj;

  it("matches the spreadsheet's first-year taxable income within rounding", () => {
    // Spreadsheet taxable income (std deduction only) = 263,920.
    // Standard progressive math = 48,536.80; the spreadsheet's off-by-one
    // bracket bounds give 48,536.22. They agree to well under a dollar.
    expect(progressiveTax(263_920, brackets)).toBeCloseTo(48_536.8, 1);
  });

  it("is zero for non-positive income", () => {
    expect(progressiveTax(0, brackets)).toBe(0);
    expect(progressiveTax(-1000, brackets)).toBe(0);
  });
});

describe("head of household federal tax", () => {
  it("applies the HOH standard deduction and brackets", () => {
    const household: Household = {
      filingStatus: "hoh",
      residenceState: "FL",
      people: [
        { id: "p1", name: "Pat", birthYear: 1970, retirementYear: 2026 },
      ],
      accounts: [],
      incomes: [
        {
          id: "pen",
          label: "Pension",
          ownerId: "p1",
          kind: "pension",
          monthlyAmount: 10_000,
          growthRate: 0,
          taxability: "full",
        },
      ],
      realEstate: [],
      expenses: [],
      assumptions: { expenseGrowth: 0, finalAge: 57 },
      optimizer: { strategy: "manual", manualSchedule: [0] },
    };
    const rows = projectScenario(household, zeros(projectionYears(household)));
    expect(rows[0].deductions.standard).toBe(
      FALLBACK_FEDERAL_TAX.standardDeduction.hoh,
    );
    const taxable = 120_000 - FALLBACK_FEDERAL_TAX.standardDeduction.hoh;
    expect(rows[0].taxableIncome).toBeCloseTo(taxable, 2);
    expect(rows[0].federalOrdinaryTax).toBeCloseTo(
      progressiveTax(taxable, FALLBACK_FEDERAL_TAX.brackets.hoh),
      2,
    );
  });
});

describe("per-bracket tax breakdown", () => {
  const brackets = FALLBACK_FEDERAL_TAX.brackets.mfj;

  it("splits tax across brackets and sums to progressiveTax", () => {
    // Taxable income 70,596 (the Margarita sheet's year-1 figure) fills the 10%
    // bracket (0-24,800) and part of the 12% bracket.
    const byBracket = progressiveTaxByBracket(70_596, brackets);
    expect(byBracket).toHaveLength(brackets.length);
    expect(byBracket[0]).toBeCloseTo(24_800 * 0.1, 2); // 2,480
    expect(byBracket[1]).toBeCloseTo((70_596 - 24_800) * 0.12, 2); // 5,495.52
    expect(byBracket.slice(2).every((t) => t === 0)).toBe(true);
    expect(byBracket.reduce((s, t) => s + t, 0)).toBeCloseTo(
      progressiveTax(70_596, brackets),
      6,
    );
  });

  it("returns all-zero entries for non-positive income", () => {
    expect(progressiveTaxByBracket(0, brackets)).toEqual(brackets.map(() => 0));
    expect(progressiveTaxByBracket(-5, brackets)).toEqual(brackets.map(() => 0));
  });

  it("projection rows expose federalTaxByBracket that sums to federalOrdinaryTax", () => {
    const rows = projectScenario(SAMPLE_HOUSEHOLD, zeros(projectionYears(SAMPLE_HOUSEHOLD)));
    for (const row of rows) {
      const sum = row.federalTaxByBracket.reduce((s, b) => s + b.tax, 0);
      expect(sum).toBeCloseTo(row.federalOrdinaryTax, 4);
      const brackets = row.federalTaxByBracket;
      brackets.forEach((b, i) => {
        expect(b.ceiling).toBe(brackets[i + 1]?.floor ?? null);
        if (b.ceiling == null) return;
        expect(b.tax).toBeLessThanOrEqual((b.ceiling - b.floor) * b.rate + 1e-6);
      });
      expect(row.annualTax).toBeCloseTo(
        row.federalAnnualTax + row.stateAnnualTax,
        4,
      );
    }
  });
});

describe("capital gains tax by bracket", () => {
  const ltcg = FALLBACK_FEDERAL_TAX.longTermCapitalGains.mfj;

  it("sums to capitalGainsTaxStacked and is zero when there are no gains", () => {
    const ordinary = 87_800;
    const gains = 94_577;
    const byBracket = capitalGainsTaxByBracket(ordinary, gains, ltcg);
    expect(byBracket).toHaveLength(ltcg.length);
    expect(byBracket.reduce((s, t) => s + t, 0)).toBeCloseTo(
      capitalGainsTaxStacked(ordinary, gains, ltcg),
      6,
    );
    expect(capitalGainsTaxByBracket(ordinary, 0, ltcg)).toEqual(ltcg.map(() => 0));
  });
});

describe("state income tax and capital gains", () => {
  it("Florida residence yields $0 state tax on ordinary income", () => {
    const h = structuredClone(SAMPLE_HOUSEHOLD);
    h.residenceState = "FL";
    const rows = projectScenario(h, zeros(projectionYears(h)));
    expect(rows[0].stateAnnualTax).toBe(0);
    expect(rows[0].federalAnnualTax).toBeGreaterThan(0);
    expect(rows[0].stateGrossTaxableIncome).toBe(0);
    expect(rows[0].stateDeductions.total).toBe(0);
    expect(rows[0].stateTaxableIncome).toBe(0);
  });

  it("California residence taxes ordinary income at state rates", () => {
    const h = structuredClone(SAMPLE_HOUSEHOLD);
    h.residenceState = "CA";
    const rows = projectScenario(h, zeros(projectionYears(h)));
    expect(rows[0].stateAnnualTax).toBeGreaterThan(0);
    expect(rows[0].annualTax).toBeGreaterThan(rows[0].federalAnnualTax);
    expect(rows[0].stateDeductions.standard).toBe(11_080);
    expect(rows[0].stateDeductions.personalExemption).toBe(0);
    expect(rows[0].stateDeductions.total).toBe(11_080);
    expect(rows[0].stateTaxableIncome).toBeCloseTo(
      Math.max(0, rows[0].stateGrossTaxableIncome - rows[0].stateDeductions.total),
      4,
    );
  });

  it("Alabama residence exposes standard deduction and personal exemption", () => {
    const h = structuredClone(SAMPLE_HOUSEHOLD);
    h.residenceState = "AL";
    const rows = projectScenario(h, zeros(projectionYears(h)));
    expect(rows[0].stateDeductions.standard).toBe(8_500);
    expect(rows[0].stateDeductions.personalExemption).toBe(3_000);
    expect(rows[0].stateDeductions.total).toBe(11_500);
    expect(rows[0].stateTaxableIncome).toBeCloseTo(
      Math.max(0, rows[0].stateGrossTaxableIncome - 11_500),
      4,
    );
    expect(rows[0].stateAnnualTax).toBeGreaterThan(0);
  });

  it("after-tax withdrawal realizes proportional capital gains", () => {
    const h = structuredClone(SAMPLE_HOUSEHOLD);
    h.residenceState = "FL";
    h.accounts = [
      {
        id: "brk",
        label: "Brokerage",
        ownerId: "p1",
        kind: "investment",
        balance: 200_000,
        costBasis: 100_000,
        growthRate: 0,
      },
    ];
    h.incomes = [
      {
        id: "wd",
        label: "Brokerage draw",
        ownerId: "p1",
        kind: "afterTaxWithdrawal",
        monthlyAmount: 10_000 / 12,
        growthRate: 0,
        taxability: "taxFree",
        drawsFromAccountId: "brk",
      },
    ];
    h.realEstate = [];
    h.expenses = [];
    const rows = projectScenario(h, zeros(projectionYears(h)));
    // $10k withdrawal from 50% basis → $5k gain; with no ordinary income the
    // gain sits entirely in the federal 0% LTCG bracket for MFJ.
    expect(rows[0].capitalGainsIncome).toBeCloseTo(5_000, 2);
    expect(rows[0].federalCapitalGainsTax).toBe(0);
    expect(rows[0].stateAnnualTax).toBe(0);

    // Push ordinary income above the 0% LTCG ceiling so gains are taxed at 15%.
    h.incomes.push({
      id: "pension",
      label: "Pension",
      ownerId: "p1",
      kind: "pension",
      monthlyAmount: 20_000,
      growthRate: 0,
      taxability: "full",
    });
    const rows2 = projectScenario(h, zeros(projectionYears(h)));
    expect(rows2[0].capitalGainsIncome).toBeCloseTo(5_000, 2);
    expect(rows2[0].federalCapitalGainsTax).toBeCloseTo(5_000 * 0.15, 0);
    // Gains are not ordinary income; they stack on the LTCG schedule instead.
    expect(rows2[0].grossTaxableIncome).toBeCloseTo(20_000 * 12, 2);
  });

  const dppPlan = (depreciationRecapture?: number) => {
    const h = structuredClone(SAMPLE_HOUSEHOLD);
    h.residenceState = "FL";
    h.accounts = [
      {
        id: "mlp",
        label: "MLP units",
        ownerId: "p1",
        kind: "dppMlp",
        balance: 200_000,
        costBasis: 25_000,
        depreciationRecapture,
        growthRate: 0,
      },
    ];
    h.incomes = [
      {
        id: "wd",
        label: "MLP distributions",
        ownerId: "p1",
        kind: "afterTaxWithdrawal",
        monthlyAmount: 10_000 / 12,
        growthRate: 0,
        taxability: "taxFree",
        drawsFromAccountId: "mlp",
      },
    ];
    h.realEstate = [];
    h.expenses = [];
    return projectScenario(h, zeros(projectionYears(h)));
  };

  it("DPP / MLP distributions return basis first, then recapture it as ordinary income", () => {
    const rows = dppPlan();
    // $25k of basis covers the first two $10k distributions and half of the
    // third, all deferred. Past the basis, that $25k of return of capital
    // comes back as ordinary income ($5k, $10k, $10k), then long-term gains.
    const recapture = rows.slice(0, 6).map((r) => r.recaptureIncome);
    const gains = rows.slice(0, 6).map((r) => r.capitalGainsIncome);
    [0, 0, 5_000, 10_000, 10_000, 0].forEach((v, i) =>
      expect(recapture[i]).toBeCloseTo(v, 2),
    );
    [0, 0, 0, 0, 0, 10_000].forEach((v, i) =>
      expect(gains[i]).toBeCloseTo(v, 2),
    );
    expect(rows[3].balances.mlp).toBeCloseTo(160_000, 2);
    // It's an after-tax account: it counts in the after-tax total.
    expect(rows[0].afterTaxTotal).toBeCloseTo(190_000, 2);
  });

  it("DPP / MLP recaptures depreciation already taken before long-term gains", () => {
    const plain = dppPlan();
    const rows = dppPlan(15_000);
    // $25k of return of capital plus $15k already taken: $40k of recapture,
    // paid off by year 6 ($5k + 10k + 10k + 10k + 5k), then gains.
    [0, 0, 5_000, 10_000, 10_000, 10_000, 5_000, 0].forEach((v, i) =>
      expect(rows[i].recaptureIncome).toBeCloseTo(v, 2),
    );
    expect(rows[6].capitalGainsIncome).toBeCloseTo(5_000, 2);
    // Recapture is ordinary income: it lands in gross taxable income.
    expect(rows[5].grossTaxableIncome - plain[5].grossTaxableIncome).toBeCloseTo(
      10_000,
      2,
    );
    expect(rows[5].capitalGainsIncome).toBeCloseTo(0, 2);
  });

  it("grows the after-tax account before withdrawing, then taxes the gain as LTCG", () => {
    // $2M @ 8.8% earns $176k; a $175k withdrawal should leave the account
    // about $1k higher, not shrink it. Cost basis $1M, so only the embedded
    // gain (not the returned basis) is taxable, at long-term rates stacked
    // on ordinary income.
    const h: Household = {
      filingStatus: "mfj",
      residenceState: "FL",
      people: [
        {
          id: "p1",
          name: "Pat",
          birthYear: 1966,
          retirementYear: 2028,
        },
      ],
      accounts: [
        {
          id: "brk",
          label: "After tax investments",
          ownerId: "p1",
          kind: "investment",
          balance: 2_000_000,
          costBasis: 1_000_000,
          growthRate: 0.088,
        },
      ],
      incomes: [
        {
          id: "wd",
          label: "Income from after tax account",
          ownerId: "p1",
          kind: "afterTaxWithdrawal",
          monthlyAmount: 175_000 / 12,
          growthRate: 0,
          taxability: "taxFree",
          drawsFromAccountId: "brk",
        },
        {
          id: "pension",
          label: "Pension",
          ownerId: "p1",
          kind: "pension",
          monthlyAmount: 10_000,
          growthRate: 0,
          taxability: "full",
        },
      ],
      realEstate: [],
      expenses: [],
      assumptions: { expenseGrowth: 0, finalAge: 70 },
      optimizer: { strategy: "manual", manualSchedule: [0, 0, 0] },
    };
    const rows = projectScenario(h, zeros(projectionYears(h)));
    const grown = 2_000_000 * 1.088;
    const withdraw = 175_000;
    expect(rows[0].balances.brk).toBeCloseTo(grown - withdraw, 2);
    expect(rows[0].afterTaxTotal).toBeCloseTo(2_001_000, 2);

    const gainFrac = 1 - 1_000_000 / grown;
    const gains = withdraw * gainFrac;
    expect(rows[0].capitalGainsIncome).toBeCloseTo(gains, 2);
    expect(rows[0].grossTaxableIncome).toBeCloseTo(120_000, 2);

    const ordinaryTaxable = Math.max(0, 120_000 - rows[0].deductions.total);
    expect(rows[0].taxableIncome).toBeCloseTo(ordinaryTaxable, 2);
    expect(rows[0].federalCapitalGainsTax).toBeCloseTo(
      capitalGainsTaxStacked(
        ordinaryTaxable,
        gains,
        indexedFederalTax(FALLBACK_FEDERAL_TAX, rows[0].calendarYear, 0.02)
          .longTermCapitalGains.mfj,
      ),
      2,
    );
    expect(rows[0].federalCapitalGainsTax).toBeGreaterThan(0);
    const ltcgByBracket = rows[0].federalCapitalGainsTaxByBracket;
    expect(ltcgByBracket.reduce((s, b) => s + b.tax, 0)).toBeCloseTo(
      rows[0].federalCapitalGainsTax,
      4,
    );
    // Ordinary income already fills the 0% LTCG room, so the tax sits in 15%.
    const tax15 = ltcgByBracket.find((b) => b.rate === 0.15)?.tax ?? 0;
    expect(tax15).toBeCloseTo(rows[0].federalCapitalGainsTax, 4);
    expect(ltcgByBracket.find((b) => b.rate === 0)?.tax ?? 0).toBe(0);
    expect(ltcgByBracket.find((b) => b.rate === 0.2)?.tax ?? 0).toBe(0);
  });
});

describe("baseline projection vs spreadsheet", () => {
  const household = SAMPLE_HOUSEHOLD;
  const n = projectionYears(household);
  const rows = projectScenario(household, zeros(n));

  it("runs for 21 years (age 65 to 85)", () => {
    expect(n).toBe(21);
  });

  // Half of the self-employment tax on David's $24,000 business income comes
  // off income before deductions (the sheet had no employment tax).
  const halfSeTax = (24_000 * 0.9235 * 0.153) / 2;

  it("year 1 gross taxable income = 295,920 (Regular!E35) less half the SE tax", () => {
    expect(rows[0].employmentTax.selfEmploymentDeduction).toBeCloseTo(halfSeTax, 6);
    expect(rows[0].grossTaxableIncome).toBeCloseTo(295_920 - halfSeTax, 2);
  });

  it("year 1 employment tax: FICA on Batsheva's salary, SE tax on David's business", () => {
    // Salary $7,500 a month in 2030 (its first year): 7.65% employee FICA.
    // Business $24,000: 92.35% of it at 15.3%. Both under the wage base and
    // the $250k additional Medicare threshold.
    const wages = 90_000;
    const net = 24_000 * 0.9235;
    const t = rows[0].employmentTax;
    expect(t.socialSecurity).toBeCloseTo(wages * 0.062 + net * 0.124, 6);
    expect(t.medicare).toBeCloseTo(wages * 0.0145 + net * 0.029, 6);
    expect(t.additionalMedicare).toBe(0);
    expect(rows[0].federalAnnualTax).toBeCloseTo(
      rows[0].federalOrdinaryTax +
        rows[0].federalCapitalGainsTax +
        rows[0].netInvestmentIncomeTax +
        t.total,
      6,
    );
    // Once the salary and business stop, so does the tax.
    expect(rows[rows.length - 1].employmentTax.total).toBe(0);
  });

  it("year 1 total monthly income = 26,600 (Regular!E33)", () => {
    expect(rows[0].totalMonthlyIncome).toBeCloseTo(26_600, 2);
  });

  it("DROP (David) starts growing in the year he retires", () => {
    // 2030 (retirement): first 5%, then the $12k draw.
    expect(rows[0].balances["drop-s1"]).toBeCloseTo(1_143_000, 2);
    // 2031: 5% again, then draw.
    expect(rows[1].balances["drop-s1"]).toBeCloseTo(1_188_150, 2);
  });

  it("DROP (Batsheva) stays flat until the year she retires", () => {
    // Plan starts 2030; she retires 2032. First growth is 2032.
    expect(rows[0].balances["drop-s2"]).toBeCloseTo(300_000, 2);
    expect(rows[1].balances["drop-s2"]).toBeCloseTo(300_000, 2);
    expect(rows[2].balances["drop-s2"]).toBeCloseTo(315_000, 2);
    expect(rows[3].balances["drop-s2"]).toBeCloseTo(330_750, 2);
  });

  it("Roth (Batsheva) compounds at 8% each year, including year 0", () => {
    expect(rows[0].balances["roth-s2"]).toBeCloseTo(16_200, 2);
    expect(rows[1].balances["roth-s2"]).toBeCloseTo(17_496, 2);
  });

  it("real-estate depreciation = building share of purchasePrice / 27.5 (Regular!E38)", () => {
    // The sheet depreciated the full price; land (20% by default) isn't
    // depreciable, so a full year is $240k / 27.5.
    expect(rows[0].deductions.depreciation).toBeCloseTo((300_000 * 0.8) / 27.5, 2);
  });

  it("standard deduction = 32,200 (2026 federal MFJ), indexed 2% a year to 2030", () => {
    // The sheet used 32,000; we apply the accurate 2026 IRS figure (32,200),
    // grown for inflation to the plan's first year (2030).
    expect(rows[0].calendarYear).toBe(2030);
    expect(rows[0].deductions.standard).toBeCloseTo(32_200 * 1.02 ** 4, 6);
  });

  it("salary stops the year the owner retires", () => {
    // Batsheva's salary is present in 2030/2031, gone from 2032 on.
    const incomeWithSalary = rows[0].totalMonthlyIncome;
    const incomeNoSalary = rows[2].totalMonthlyIncome;
    expect(incomeWithSalary).toBeGreaterThan(incomeNoSalary);
  });
});

describe("real estate", () => {
  const household = SAMPLE_HOUSEHOLD;
  const n = projectionYears(household);

  it("appreciates market value at the global rate (3%/yr default)", () => {
    const rows = projectScenario(household, zeros(n));
    expect(rows[0].realEstateValue).toBeCloseTo(1_000_000, 2);
    expect(rows[1].realEstateValue).toBeCloseTo(1_030_000, 2);
  });

  it("appreciates a plan-start property from today up to the plan start", () => {
    const start = projectionStartYear(household);
    const asOfDate = `${start - 2}-01-01`;
    const refs = { ...FALLBACK_REFERENCE_DATA, asOfDate };
    const rows = projectScenario(household, zeros(n), refs);
    // Two full years before the start at 3%, then 3% a year as before.
    expect(rows[0].realEstateValue).toBeCloseTo(1_000_000 * 1.03 ** 2, 2);
    expect(rows[1].realEstateValue).toBeCloseTo(1_000_000 * 1.03 ** 3, 2);
  });

  it("holds a retirement property at today's value until the plan starts", () => {
    const start = projectionStartYear(household);
    const refs = { ...FALLBACK_REFERENCE_DATA, asOfDate: `${start - 2}-01-01` };
    const waits: Household = {
      ...household,
      realEstate: household.realEstate.map((re) => ({
        ...re,
        growthStart: "retirement" as const,
      })),
    };
    const rows = projectScenario(waits, zeros(n), refs);
    expect(rows[0].realEstateValue).toBeCloseTo(1_000_000, 2);
    expect(rows[1].realEstateValue).toBeCloseTo(1_030_000, 2);
  });

  it("counts full equity when there is no mortgage", () => {
    const rows = projectScenario(household, zeros(n));
    expect(rows[0].mortgageBalance).toBe(0);
    expect(rows[0].realEstateEquity).toBeCloseTo(rows[0].realEstateValue, 2);
  });

  it("depreciates the building (not the land) over its life, mid-month", () => {
    // The sample property: $300k bought in 2010, 27.5 years, January by
    // default, 20% land by default. A full year is $240k / 27.5.
    const rows = projectScenario(household, zeros(n));
    const re = household.realEstate[0];
    expect(re.purchaseYear).toBe(2010);
    const yearly = (300_000 * 0.8) / 27.5;
    for (const r of rows) {
      expect(r.deductions.depreciation).toBeCloseTo(propertyDepreciation(re, r.calendarYear), 6);
    }
    // 2030 is a full year. 27.5 years from mid-January 2010 ends mid-July
    // 2037, so 2037 takes the last 6.5 months, then 0.
    expect(propertyDepreciation(re, 2030)).toBeCloseTo(yearly, 6);
    expect(propertyDepreciation(re, 2037)).toBeCloseTo(yearly * (6.5 / 12), 6);
    expect(propertyDepreciation(re, 2038)).toBe(0);
    // The sample plan straddles the boundary, so both sides are exercised.
    expect(rows.some((r) => r.deductions.depreciation > 0)).toBe(true);
    expect(rows.some((r) => r.deductions.depreciation === 0)).toBe(true);
  });

  it("takes exactly the building's basis in total, never 28 full years", () => {
    for (const purchaseMonth of [1, 7, 12]) {
      const re = { ...household.realEstate[0], purchaseMonth, landShare: 0.25 };
      let total = 0;
      for (let y = re.purchaseYear; y <= re.purchaseYear + 30; y++) {
        total += propertyDepreciation(re, y);
      }
      expect(total).toBeCloseTo(300_000 * 0.75, 6);
      // First year: half of the purchase month plus the months after it.
      expect(propertyDepreciation(re, re.purchaseYear)).toBeCloseTo(
        ((300_000 * 0.75) / (27.5 * 12)) * (12 - purchaseMonth + 0.5),
        6,
      );
    }
    // A July 2010 purchase takes its last half-year in 2038.
    const july = { ...household.realEstate[0], purchaseMonth: 7 };
    expect(propertyDepreciation(july, 2038)).toBeGreaterThan(0);
    expect(propertyDepreciation(july, 2039)).toBe(0);
  });

  it("does not depreciate before the purchase year", () => {
    const future = structuredClone(household);
    const start = projectionStartYear(future);
    future.realEstate = [
      {
        ...future.realEstate[0],
        purchaseYear: start + 3,
        purchasePrice: 275_000,
        depreciationYears: 27.5,
      },
    ];
    const rows = projectScenario(future, zeros(n));
    expect(rows[0].deductions.depreciation).toBe(0);
    expect(rows[1].deductions.depreciation).toBe(0);
    expect(rows[2].deductions.depreciation).toBe(0);
    // First year: 11.5 months on the building (80% of the price).
    expect(rows[3].deductions.depreciation).toBeCloseTo(
      ((275_000 * 0.8) / 27.5) * (11.5 / 12),
      2,
    );
  });

  it("tolerates an account missing growthRate without NaN-poisoning", () => {
    // Imported / half-filled plans may omit the now-required growthRate. A bad
    // account must not turn the whole projection into NaN (regression: a $0
    // retirement account with no growthRate broke every year after the first).
    const h = structuredClone(household);
    const bad = { ...h.accounts[0], id: "acc-bad", balance: 0 } as Record<
      string,
      unknown
    >;
    delete bad.growthRate;
    h.accounts.push(bad as unknown as (typeof h.accounts)[number]);
    const rows = projectScenario(h, zeros(projectionYears(h)));
    for (const r of rows) {
      expect(Number.isFinite(r.grossTaxableIncome)).toBe(true);
      expect(Number.isFinite(r.annualTax)).toBe(true);
      expect(Number.isFinite(r.retirementTotal)).toBe(true);
    }
  });

  it("structured rent preserves the year-1 net (~1,400/mo)", () => {
    // 4,000 rent - 2,600 expenses = 1,400/mo, matching the old net income line.
    const rows = projectScenario(household, zeros(n));
    expect(rows[0].totalMonthlyIncome).toBeCloseTo(26_600, 2);
  });

  it("amortizes a mortgage: balance falls and equity rises", () => {
    const h = structuredClone(household);
    h.realEstate[0].mortgageBalance = 200_000;
    h.realEstate[0].mortgageRate = 0.06;
    h.realEstate[0].mortgageMonthlyPayment = 2_000;
    const rows = projectScenario(h, zeros(projectionYears(h)));
    expect(rows[0].mortgageBalance).toBeLessThan(200_000);
    expect(rows[1].mortgageBalance).toBeLessThan(rows[0].mortgageBalance);
    expect(rows[0].realEstateEquity).toBeCloseTo(
      rows[0].realEstateValue - rows[0].mortgageBalance,
      2,
    );
  });
});

function palHousehold(opts: {
  monthlyRent?: number;
  monthlyOperatingExpenses?: number;
  purchasePrice?: number;
  depreciationYears?: number;
  purchaseYear?: number;
  monthlyOtherIncome?: number;
  activeParticipation?: boolean;
  realEstateProfessional?: boolean;
  realEstate?: Household["realEstate"];
  years?: number;
}): Household {
  const years = opts.years ?? 3;
  return {
    filingStatus: "single",
    residenceState: "FL",
    people: [
      { id: "p1", name: "Pat", birthYear: 1976, retirementYear: 2026 },
    ],
    accounts: [],
    incomes: [
      {
        id: "pen",
        label: "Pension",
        ownerId: "p1",
        kind: "pension",
        monthlyAmount: opts.monthlyOtherIncome ?? 20_000,
        growthRate: 0,
        taxability: "full",
      },
    ],
    realEstate:
      opts.realEstate ??
      [
        {
          id: "re1",
          label: "Rental",
          // Bought the year before with no land, so every projected year
          // takes a full year of depreciation (mid-month convention).
          purchaseYear: opts.purchaseYear ?? 2025,
          purchasePrice: opts.purchasePrice ?? 200_000,
          landShare: 0,
          marketValue: 200_000,
          appreciationRate: 0,
          depreciationYears: opts.depreciationYears ?? 10,
          monthlyRent: opts.monthlyRent ?? 1_000,
          monthlyOperatingExpenses: opts.monthlyOperatingExpenses ?? 0,
          rentGrowthRate: 0,
          activeParticipation: opts.activeParticipation,
        },
      ],
    expenses: [],
    assumptions: { expenseGrowth: 0, finalAge: 50 + years - 1 },
    optimizer: { strategy: "manual" },
    realEstateProfessional: opts.realEstateProfessional,
  };
}

describe("rental passive activity loss", () => {
  it("uses full depreciation when it is at or under rental net, even at high MAGI", () => {
    // Rent $16,800, dep $10,000: leftover is income, so no PAL limit.
    const h = palHousehold({
      monthlyRent: 1_400,
      purchasePrice: 100_000,
      depreciationYears: 10,
      monthlyOtherIncome: 20_000,
    });
    const rows = projectScenario(h, zeros(projectionYears(h)));
    expect(rows[0].deductions.depreciation).toBeCloseTo(10_000, 2);
    expect(rows[0].rentalLossCarryforward).toBeCloseTo(0, 2);
  });

  it("caps depreciation at rental net when MAGI is above $150k and carries the rest", () => {
    // Rent $12,000, dep $50,000: $38,000 leftover loss, high MAGI, no allowance.
    const h = palHousehold({
      monthlyRent: 1_000,
      purchasePrice: 500_000,
      depreciationYears: 10,
      monthlyOtherIncome: 20_000,
    });
    const rows = projectScenario(h, zeros(projectionYears(h)));
    expect(rows[0].deductions.depreciation).toBeCloseTo(12_000, 2);
    expect(rows[0].rentalLossCarryforward).toBeCloseTo(38_000, 2);
    expect(rows[0].rentalLossCarryforwardById.re1).toBeCloseTo(38_000, 2);
    const otherOrdinary = 20_000 * 12;
    expect(rows[0].grossTaxableIncome).toBeCloseTo(otherOrdinary + 12_000, 2);
  });

  it("lets up to $25k of leftover loss offset other income when MAGI is $100k or less", () => {
    const h = palHousehold({
      monthlyRent: 1_000,
      purchasePrice: 500_000,
      depreciationYears: 10,
      monthlyOtherIncome: 80_000 / 12,
    });
    const rows = projectScenario(h, zeros(projectionYears(h)));
    expect(rows[0].deductions.depreciation).toBeCloseTo(
      12_000 + RENTAL_LOSS_SPECIAL_ALLOWANCE,
      2,
    );
    expect(rows[0].rentalLossCarryforward).toBeCloseTo(
      38_000 - RENTAL_LOSS_SPECIAL_ALLOWANCE,
      2,
    );
  });

  it("phases the $25k allowance out by 50 cents per MAGI dollar from $100k to $150k", () => {
    // MAGI $120k → allowance $15,000.
    const h = palHousehold({
      monthlyRent: 1_000,
      purchasePrice: 500_000,
      depreciationYears: 10,
      monthlyOtherIncome: 120_000 / 12,
    });
    const rows = projectScenario(h, zeros(projectionYears(h)));
    expect(rows[0].deductions.depreciation).toBeCloseTo(12_000 + 15_000, 2);
    expect(rows[0].rentalLossCarryforward).toBeCloseTo(38_000 - 15_000, 2);
  });

  it("allows the full leftover loss for a real estate professional", () => {
    const h = palHousehold({
      monthlyRent: 1_000,
      purchasePrice: 500_000,
      depreciationYears: 10,
      monthlyOtherIncome: 20_000,
      realEstateProfessional: true,
    });
    const rows = projectScenario(h, zeros(projectionYears(h)));
    expect(rows[0].deductions.depreciation).toBeCloseTo(50_000, 2);
    expect(rows[0].rentalLossCarryforward).toBeCloseTo(0, 2);
    const otherOrdinary = 20_000 * 12;
    expect(rows[0].grossTaxableIncome).toBeCloseTo(otherOrdinary + 12_000, 2);
    expect(rows[0].taxableIncome).toBeCloseTo(
      Math.max(
        0,
        otherOrdinary + 12_000 - rows[0].deductions.standard - 50_000,
      ),
      2,
    );
  });

  it("cannot use the $25k allowance without active participation", () => {
    const h = palHousehold({
      monthlyRent: 1_000,
      purchasePrice: 500_000,
      depreciationYears: 10,
      monthlyOtherIncome: 80_000 / 12,
      activeParticipation: false,
    });
    const rows = projectScenario(h, zeros(projectionYears(h)));
    expect(rows[0].deductions.depreciation).toBeCloseTo(12_000, 2);
    expect(rows[0].rentalLossCarryforward).toBeCloseTo(38_000, 2);
  });

  it("lets one property's rental gain absorb another property's loss before the allowance", () => {
    const h = palHousehold({
      monthlyOtherIncome: 20_000,
      realEstate: [
        {
          id: "gain",
          label: "Gain",
          purchaseYear: 2025,
          landShare: 0,
          purchasePrice: 50_000,
          marketValue: 200_000,
          appreciationRate: 0,
          depreciationYears: 10,
          monthlyRent: 2_500,
          monthlyOperatingExpenses: 0,
          rentGrowthRate: 0,
          activeParticipation: true,
        },
        {
          id: "loss",
          label: "Loss",
          purchaseYear: 2025,
          landShare: 0,
          purchasePrice: 200_000,
          marketValue: 200_000,
          appreciationRate: 0,
          depreciationYears: 10,
          monthlyRent: 500,
          monthlyOperatingExpenses: 0,
          rentGrowthRate: 0,
          activeParticipation: true,
        },
      ],
    });
    // Gain: 30,000 - 5,000 = +25,000. Loss: 6,000 - 20,000 = -14,000.
    // Net leftover is +11,000 income; no carryforward.
    const rows = projectScenario(h, zeros(projectionYears(h)));
    expect(rows[0].deductions.depreciation).toBeCloseTo(25_000, 2);
    expect(rows[0].rentalLossCarryforward).toBeCloseTo(0, 2);
    expect(rows[0].grossTaxableIncome).toBeCloseTo(20_000 * 12 + 36_000, 2);
  });

  it("uses prior-year carryforward when a later year has spare rental net", () => {
    const h = palHousehold({
      monthlyRent: 1_000,
      purchasePrice: 200_000,
      depreciationYears: 1,
      purchaseYear: 2026,
      monthlyOtherIncome: 20_000,
      years: 3,
    });
    const rows = projectScenario(h, zeros(projectionYears(h)));
    // Year 0 (January purchase, mid-month): 11.5 months of a one-year life,
    // $191,667 against $12,000 of rent → $179,667 suspended.
    expect(rows[0].deductions.depreciation).toBeCloseTo(12_000, 2);
    expect(rows[0].rentalLossCarryforward).toBeCloseTo(200_000 * (11.5 / 12) - 12_000, 2);
    // Year 1: the last half month ($8,333); the rest of the $12,000 net
    // absorbs $3,667 of the carryforward.
    expect(rows[1].deductions.depreciation).toBeCloseTo(12_000, 2);
    expect(rows[1].rentalLossCarryforward).toBeCloseTo(176_000, 2);
  });

  it("does not depreciate a property with no rent", () => {
    const h = palHousehold({
      monthlyRent: 0,
      purchasePrice: 300_000,
      depreciationYears: 27.5,
      monthlyOtherIncome: 20_000,
    });
    const rows = projectScenario(h, zeros(projectionYears(h)));
    expect(rows[0].deductions.depreciation).toBe(0);
    expect(rows[0].rentalLossCarryforward).toBe(0);
    expect(rows[0].grossTaxableIncome).toBeCloseTo(20_000 * 12, 2);
  });
});

describe("itemized expenses", () => {
  it("sums per-item monthly equivalents and grows each by its own rate", () => {
    const h = structuredClone(SAMPLE_HOUSEHOLD);
    h.expenses = [
      { id: "m", label: "Monthly line", amount: 1_000, frequency: "monthly", growthRate: 0.1 },
      { id: "y", label: "Yearly line", amount: 12_000, frequency: "yearly", growthRate: 0 },
    ];
    const rows = projectScenario(h, zeros(projectionYears(h)));
    // Year 0: 1,000 (monthly) + 12,000/12 (yearly) = 2,000.
    expect(rows[0].monthlyExpenses).toBeCloseTo(2_000, 2);
    expect(rows[0].expenseMonthly).toEqual({ m: 1_000, y: 1_000 });
    // Year 1: 1,000 * 1.1 (grows) + 1,000 (flat) = 2,100.
    expect(rows[1].monthlyExpenses).toBeCloseTo(2_100, 2);
    expect(rows[1].expenseMonthly.m).toBeCloseTo(1_100, 2);
    expect(rows[1].expenseMonthly.y).toBeCloseTo(1_000, 2);
  });

  it("treats an empty expense list as zero spending", () => {
    const h = structuredClone(SAMPLE_HOUSEHOLD);
    h.expenses = [];
    const rows = projectScenario(h, zeros(projectionYears(h)));
    expect(rows[0].monthlyExpenses).toBe(0);
    expect(rows[0].expenseMonthly).toEqual({});
  });

  it("applies an expense only inside its start/end years", () => {
    const h = structuredClone(SAMPLE_HOUSEHOLD);
    const start = projectionStartYear(h);
    h.expenses = [
      {
        id: "bridge",
        label: "Bridge",
        amount: 1_000,
        frequency: "monthly",
        growthRate: 0.1,
        startYear: start + 2,
        endYear: start + 3,
      },
    ];
    const rows = projectScenario(h, zeros(projectionYears(h)));
    expect(rows[0].expenseMonthly.bridge).toBe(0);
    expect(rows[1].expenseMonthly.bridge).toBe(0);
    // Amount is the start-year spend, not grown from year 0.
    expect(rows[2].expenseMonthly.bridge).toBe(1_000);
    expect(rows[3].expenseMonthly.bridge).toBeCloseTo(1_100, 2);
    expect(rows[4].expenseMonthly.bridge).toBe(0);
    expect(rows[0].monthlyExpenses).toBe(0);
    expect(rows[2].monthlyExpenses).toBe(1_000);
  });

  it("grows an end-dated expense from the first projection year", () => {
    const h = structuredClone(SAMPLE_HOUSEHOLD);
    const start = projectionStartYear(h);
    h.expenses = [
      {
        id: "early",
        label: "Early",
        amount: 1_200,
        frequency: "yearly",
        growthRate: 0,
        endYear: start,
      },
    ];
    const rows = projectScenario(h, zeros(projectionYears(h)));
    expect(rows[0].expenseMonthly.early).toBe(100);
    expect(rows[1].expenseMonthly.early).toBe(0);
  });
});

describe("income date range", () => {
  it("uses the entered amount in the start year, not grown from year 0", () => {
    const h = structuredClone(SAMPLE_HOUSEHOLD);
    const start = projectionStartYear(h);
    h.incomes = [
      {
        id: "ss",
        label: "Social Security",
        ownerId: h.people[0].id,
        kind: "socialSecurity",
        monthlyAmount: 2_000,
        growthRate: 0.1,
        taxability: "full",
        startYear: start + 2,
        endYear: start + 3,
      },
    ];
    const rows = projectScenario(h, zeros(projectionYears(h)));
    expect(rows[0].incomeMonthly.ss ?? 0).toBe(0);
    expect(rows[1].incomeMonthly.ss ?? 0).toBe(0);
    expect(rows[2].incomeMonthly.ss).toBe(2_000);
    expect(rows[3].incomeMonthly.ss).toBeCloseTo(2_200, 2);
    expect(rows[4].incomeMonthly.ss ?? 0).toBe(0);
  });
});

describe("income and asset breakdowns", () => {
  it("itemizes monthly income sources that sum to totalMonthlyIncome", () => {
    const rows = projectScenario(SAMPLE_HOUSEHOLD, zeros(projectionYears(SAMPLE_HOUSEHOLD)));
    const row = rows[0];
    const sum = Object.values(row.incomeMonthly).reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(row.totalMonthlyIncome, 6);
    // Sample plan has a discretionary retirement draw and rental cash flow.
    expect(row.incomeMonthly.discretionary).toBeCloseTo(1_000, 2);
    expect(row.incomeMonthly["re:re-investment"]).toBeDefined();
  });

  it("itemizes real-estate equity per property", () => {
    const rows = projectScenario(SAMPLE_HOUSEHOLD, zeros(projectionYears(SAMPLE_HOUSEHOLD)));
    const row = rows[0];
    const sum = Object.values(row.realEstateEquityById).reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(row.realEstateEquity, 6);
  });
});

describe("withdrawal income requires a valid source account", () => {
  const baseN = projectionYears(SAMPLE_HOUSEHOLD);
  const baseRows = projectScenario(SAMPLE_HOUSEHOLD, zeros(baseN));

  it("ignores a retirementDraw with no drawsFromAccountId (no phantom income)", () => {
    const h = structuredClone(SAMPLE_HOUSEHOLD);
    h.incomes.push({
      id: "orphan",
      label: "Orphan draw",
      ownerId: h.people[0].id,
      kind: "retirementDraw",
      monthlyAmount: 1000,
      growthRate: 0,
      taxability: "full",
    });
    const rows = projectScenario(h, zeros(projectionYears(h)));
    // The orphan income must not add taxable income, cash flow, or touch any
    // balance - the projection is identical to the plan without it.
    expect(rows[0].grossTaxableIncome).toBeCloseTo(
      baseRows[0].grossTaxableIncome,
      2,
    );
    expect(rows[0].totalMonthlyIncome).toBeCloseTo(
      baseRows[0].totalMonthlyIncome,
      2,
    );
    for (const acc of h.accounts) {
      expect(rows[0].balances[acc.id]).toBeCloseTo(
        baseRows[0].balances[acc.id],
        2,
      );
    }
  });

  it("ignores a sourceless rothWithdrawal (no phantom cash flow)", () => {
    const h = structuredClone(SAMPLE_HOUSEHOLD);
    h.incomes.push({
      id: "orphan-roth",
      label: "Orphan Roth draw",
      ownerId: h.people[0].id,
      kind: "rothWithdrawal",
      monthlyAmount: 2000,
      growthRate: 0,
      taxability: "taxFree",
    });
    const rows = projectScenario(h, zeros(projectionYears(h)));
    expect(rows[0].totalMonthlyIncome).toBeCloseTo(
      baseRows[0].totalMonthlyIncome,
      2,
    );
  });

  it("counts and depletes once a valid source account is linked", () => {
    const h = structuredClone(SAMPLE_HOUSEHOLD);
    const ret = h.accounts.find((a) => a.kind === "retirementTaxable");
    if (!ret) throw new Error("expected a retirementTaxable account in sample");
    h.incomes.push({
      id: "linked",
      label: "Linked draw",
      ownerId: ret.ownerId,
      kind: "retirementDraw",
      monthlyAmount: 1000,
      growthRate: 0,
      taxability: "full",
      drawsFromAccountId: ret.id,
    });
    const rows = projectScenario(h, zeros(projectionYears(h)));
    // +12,000/yr taxable income and a matching reduction in the source balance.
    expect(rows[0].grossTaxableIncome).toBeCloseTo(
      baseRows[0].grossTaxableIncome + 12_000,
      2,
    );
    expect(rows[0].balances[ret.id]).toBeCloseTo(
      baseRows[0].balances[ret.id] - 12_000,
      2,
    );
  });
});

describe("roth scenario with the spreadsheet's manual schedule", () => {
  const household = SAMPLE_HOUSEHOLD;
  const schedule = manualSchedule(household);
  const rows = projectScenario(household, schedule);

  it("converts 150,000 in year 1 (Roth!E18)", () => {
    expect(rows[0].conversion).toBeCloseTo(150_000, 2);
  });

  it("DROP (David) grows in his retirement year, then pays draw + conversion", () => {
    // 1,100,000 * 1.05 - 12,000 - 150,000 = 993,000.
    expect(rows[0].balances["drop-s1"]).toBeCloseTo(993_000, 2);
  });

  it("Roth (David) receives the conversion after growth", () => {
    // 30,000 * 1.08 + 150,000 = 182,400.
    expect(rows[0].balances["roth-s1"]).toBeCloseTo(182_400, 2);
  });

  it("conversion adds to taxable income (Roth!E36)", () => {
    // Gross taxable = 295,920 baseline + 150,000 conversion = 445,920, less
    // half the self-employment tax on the $24,000 business income.
    expect(rows[0].grossTaxableIncome).toBeCloseTo(
      445_920 - (24_000 * 0.9235 * 0.153) / 2,
      2,
    );
  });

  it("never converts more than is available", () => {
    for (const row of rows) {
      for (const acc of household.accounts) {
        expect(row.balances[acc.id]).toBeGreaterThanOrEqual(0);
      }
    }
  });
});

describe("RMDs deplete tax-deferred balances", () => {
  it("reduces the retirement account each year once the owner hits RMD age", () => {
    // $100k IRA, no scheduled draw, 0% growth, RMDs from age 73 (born 1953).
    // With no growth the balance must fall by exactly the Uniform Lifetime
    // share for each year's age: 1/26.5 at 73, 1/25.5 at 74, and so on.
    const household = {
      filingStatus: "single" as const,
      residenceState: "FL" as const,
      people: [
        {
          id: "p1",
          name: "Pat",
          birthYear: 1953,
          retirementYear: 2026,
        },
      ],
      accounts: [
        {
          id: "ret",
          label: "IRA",
          ownerId: "p1",
          kind: "retirementTaxable" as const,
          balance: 100_000,
          growthRate: 0,
        },
      ],
      incomes: [],
      realEstate: [],
      expenses: [],
      assumptions: {
        expenseGrowth: 0,
        finalAge: 76,
      },
      optimizer: {
        strategy: "manual" as const,
        manualSchedule: [0, 0, 0, 0],
      },
    };
    const rows = projectScenario(household, zeros(projectionYears(household)));
    // 2026: age 73 → first RMD year. $100k / 26.5 = $3,773.58 withdrawn.
    const rmd0 = 100_000 / 26.5;
    const bal0 = 100_000 - rmd0;
    expect(rows[0].ages.p1).toBe(73);
    expect(rows[0].balances.ret).toBeCloseTo(bal0, 2);
    expect(rows[0].incomeMonthly["rmd:ret"]).toBeCloseTo(rmd0 / 12, 6);
    expect(rows[0].grossTaxableIncome).toBeCloseTo(rmd0, 2);
    // Each later year divides the prior year-end balance by that age's
    // denominator, so the withdrawn share grows as the owner ages.
    const bal1 = bal0 - bal0 / 25.5;
    const bal2 = bal1 - bal1 / 24.6;
    const bal3 = bal2 - bal2 / 23.7;
    expect(rows[1].ages.p1).toBe(74);
    expect(rows[1].balances.ret).toBeCloseTo(bal1, 2);
    expect(rows[2].balances.ret).toBeCloseTo(bal2, 2);
    expect(rows[3].balances.ret).toBeCloseTo(bal3, 2);
  });

  it("takes about 4.07% of the balance at age 75, per the IRS table", () => {
    // Regression guard for the flat-rate model this replaced: a plan whose
    // owner turns 75 in the first projection year must withdraw 1/24.6 of the
    // balance, not some assumed percentage.
    const household = {
      filingStatus: "single" as const,
      residenceState: "FL" as const,
      people: [
        { id: "p1", name: "Pat", birthYear: 1961, retirementYear: 2036 },
      ],
      accounts: [
        {
          id: "ret",
          label: "IRA",
          ownerId: "p1",
          kind: "retirementTaxable" as const,
          balance: 605_467,
          growthRate: 0,
        },
      ],
      incomes: [],
      realEstate: [],
      expenses: [],
      assumptions: { expenseGrowth: 0, finalAge: 76 },
      optimizer: { strategy: "manual" as const, manualSchedule: [0, 0] },
    };
    const rows = projectScenario(household, zeros(projectionYears(household)));
    expect(rows[0].ages.p1).toBe(75);
    const rmd = rows[0].incomeMonthly["rmd:ret"] * 12;
    expect(rmd / 605_467).toBeCloseTo(1 / 24.6, 6);
    expect(rows[0].incomeMonthly["rmd:ret"]).toBeCloseTo(2_051.04, 2);
  });

  it("caps the RMD at what is left when the prior-year base exceeds it", () => {
    // $100k IRA drained by a $4k/mo draw ($48k/yr) with no growth. The RMD is
    // figured on the prior December 31 balance, which in the final year is more
    // than the account still holds, so the take is capped and the balance
    // floors at 0 rather than going negative.
    const household = {
      filingStatus: "single" as const,
      residenceState: "FL" as const,
      people: [
        { id: "p1", name: "Pat", birthYear: 1953, retirementYear: 2026 },
      ],
      accounts: [
        {
          id: "ret",
          label: "IRA",
          ownerId: "p1",
          kind: "retirementTaxable" as const,
          balance: 100_000,
          growthRate: 0,
        },
      ],
      incomes: [
        {
          id: "draw",
          label: "Retirement draw",
          ownerId: "p1",
          kind: "retirementDraw" as const,
          monthlyAmount: 4_000,
          growthRate: 0,
          taxability: "full" as const,
          drawsFromAccountId: "ret",
        },
      ],
      realEstate: [],
      expenses: [],
      assumptions: { expenseGrowth: 0, finalAge: 76 },
      optimizer: { strategy: "manual" as const, manualSchedule: [0, 0, 0, 0] },
    };
    const rows = projectScenario(household, zeros(projectionYears(household)));
    for (const row of rows) {
      expect(row.balances.ret).toBeGreaterThanOrEqual(0);
      const rmd = (row.incomeMonthly["rmd:ret"] ?? 0) * 12;
      expect(rmd).toBeGreaterThanOrEqual(0);
    }
    expect(rows[rows.length - 1].balances.ret).toBe(0);
  });
});

describe("scheduled draws and growth continue past the RMD age", () => {
  const household = (monthlyDraw: number) => ({
    filingStatus: "single" as const,
    residenceState: "FL" as const,
    people: [
      {
        id: "p1",
        name: "Maggie",
        birthYear: 1953,
        retirementYear: 2026,
      },
    ],
    accounts: [
      {
        id: "drop",
        label: "DROP",
        ownerId: "p1",
        kind: "retirementTaxable" as const,
        balance: 100_000,
        growthRate: 0.05,
      },
    ],
    incomes: [
      {
        id: "draw",
        label: "Income from retirement assets",
        ownerId: "p1",
        kind: "retirementDraw" as const,
        monthlyAmount: monthlyDraw,
        growthRate: 0,
        taxability: "full" as const,
        drawsFromAccountId: "drop",
      },
    ],
    realEstate: [],
    expenses: [],
    assumptions: {
      expenseGrowth: 0,
      finalAge: 75,
    },
    optimizer: {
      strategy: "manual" as const,
      manualSchedule: [0, 0, 0],
    },
  });

  it("keeps the retirement draw, compounds the balance, and takes only the RMD the draw leaves owed", () => {
    // $100k account growing 5%/yr, $200/mo scheduled draw, RMDs from age 73.
    // Each year: grow, take the $2,400 draw, then take what's left of the RMD
    // figured on the prior December 31 balance: the draw counts toward it.
    const rows = projectScenario(household(200), zeros(projectionYears(household(200))));
    // 2026 (age 73): grow 5% first, then the draw, then the RMD on the $100k
    // opening (prior-year-end) balance (1/26.5) less the draw.
    expect(rows[0].ages.p1).toBe(73);
    const grown0 = 100_000 * 1.05;
    const afterDraw0 = grown0 - 2_400;
    const rmd0 = 100_000 / 26.5 - 2_400;
    const bal0 = afterDraw0 - rmd0;
    expect(rows[0].incomeMonthly.draw).toBeCloseTo(200, 6);
    expect(rows[0].incomeMonthly["rmd:drop"]).toBeCloseTo(rmd0 / 12, 6);
    expect(rows[0].balances.drop).toBeCloseTo(bal0, 2);
    // Draw plus RMD line add up to the full required amount.
    expect(rows[0].grossTaxableIncome).toBeCloseTo(100_000 / 26.5, 2);
    // 2027 (age 74): the remaining balance still compounds at 5% before the
    // draw is taken, and the RMD divides last year's closing balance by 25.5.
    const grown1 = bal0 * 1.05;
    const afterDraw1 = grown1 - 2_400;
    const rmd1 = bal0 / 25.5 - 2_400;
    expect(rows[1].incomeMonthly.draw).toBeCloseTo(200, 6);
    expect(rows[1].incomeMonthly["rmd:drop"]).toBeCloseTo(rmd1 / 12, 6);
    expect(rows[1].balances.drop).toBeCloseTo(afterDraw1 - rmd1, 2);
  });

  it("takes no extra RMD when the scheduled draw already covers it", () => {
    // $12k a year is more than the $3,774 required at 73, so the draw
    // satisfies the RMD and nothing else comes out.
    const rows = projectScenario(household(1_000), zeros(projectionYears(household(1_000))));
    expect(rows[0].incomeMonthly.draw).toBeCloseTo(1_000, 6);
    expect(rows[0].incomeMonthly["rmd:drop"] ?? 0).toBe(0);
    expect(rows[0].balances.drop).toBeCloseTo(100_000 * 1.05 - 12_000, 2);
    expect(rows[0].grossTaxableIncome).toBeCloseTo(12_000, 2);
  });
});

describe("withdrawals cannot overdraw or invent phantom income", () => {
  it("floors the source balance at 0 and stops counting income once empty", () => {
    // $10k retirement account, $5k/mo scheduled draw → empties in year 1
    // (partial take). Year 2+ must stay at $0 with no phantom taxable income
    // from the still-active draw schedule (pre-RMD).
    const household = {
      filingStatus: "single" as const,
      residenceState: "FL" as const,
      people: [
        {
          id: "p1",
          name: "Pat",
          birthYear: 1965,
          retirementYear: 2026,
        },
      ],
      accounts: [
        {
          id: "ret",
          label: "IRA",
          ownerId: "p1",
          kind: "retirementTaxable" as const,
          balance: 10_000,
          growthRate: 0,
        },
      ],
      incomes: [
        {
          id: "draw",
          label: "Retirement draw",
          ownerId: "p1",
          kind: "retirementDraw" as const,
          monthlyAmount: 5_000,
          growthRate: 0,
          taxability: "full" as const,
          drawsFromAccountId: "ret",
        },
      ],
      realEstate: [],
      expenses: [],
      assumptions: {
        expenseGrowth: 0,
        finalAge: 70,
      },
      optimizer: {
        strategy: "manual" as const,
        manualSchedule: [0, 0, 0, 0, 0],
      },
    };
    const rows = projectScenario(household, zeros(projectionYears(household)));

    // Year 1: take the full $10k (not the scheduled $60k); balance floors at 0.
    expect(rows[0].balances.ret).toBe(0);
    expect(rows[0].grossTaxableIncome).toBeCloseTo(10_000, 2);
    expect(rows[0].totalMonthlyIncome).toBeCloseTo(10_000 / 12, 6);

    // Later pre-RMD years: still empty, no phantom draw income.
    for (let i = 1; i < rows.length; i++) {
      expect(rows[i].balances.ret).toBe(0);
      expect(rows[i].grossTaxableIncome).toBe(0);
      expect(rows[i].totalMonthlyIncome).toBe(0);
      expect(rows[i].incomeMonthly.draw).toBeUndefined();
    }
  });
});

describe("deposits into accounts", () => {
  /**
   * One person still working until 2040, with the projection starting in
   * 2030, one account, no income and no expenses. Deposits are the only
   * moving part (they stop once the person retires).
   */
  function depositHousehold(
    account: Partial<Household["accounts"][number]> & {
      deposits: Deposit[];
    },
  ): Household {
    return {
      filingStatus: "single",
      residenceState: "FL",
      people: [{ id: "p1", name: "Pat", birthYear: 1970, retirementYear: 2040 }],
      accounts: [
        {
          id: "acc",
          label: "IRA",
          ownerId: "p1",
          kind: "retirementTaxable",
          retirementType: "ira",
          balance: 100_000,
          growthRate: 0,
          ...account,
        },
      ],
      incomes: [],
      realEstate: [],
      expenses: [],
      assumptions: { expenseGrowth: 0, finalAge: 62, startYear: 2030 },
      optimizer: { strategy: "manual", manualSchedule: [] },
    };
  }

  const deposit = (over: Partial<Deposit> = {}): Deposit => ({
    id: "dep",
    label: "Contribution",
    amount: 1_000,
    frequency: "monthly",
    startYear: 2030,
    ...over,
  });

  it("stops every deposit once its owner retires", () => {
    // Runs through 2045 as entered, but Pat retires in 2040.
    const household = depositHousehold({
      balance: 0,
      deposits: [
        deposit({ frequency: "yearly", amount: 10_000, endYear: 2045 }),
        deposit({ id: "late", frequency: "oneTime", amount: 5_000, startYear: 2041 }),
      ],
    });
    household.assumptions.finalAge = 75;
    const rows = projectScenario(household, zeros(projectionYears(household)));
    const at = (year: number) => rows.find((r) => r.calendarYear === year)!;
    expect(at(2039).depositMonthly.dep * 12).toBeCloseTo(10_000, 6);
    expect(at(2040).monthlyDeposits).toBe(0);
    expect(at(2041).monthlyDeposits).toBe(0);
    expect(at(2044).balances.acc).toBeCloseTo(100_000, 6);
  });

  it("adds a monthly deposit at 12x the amount, after that year's growth", () => {
    const household = depositHousehold({
      growthRate: 0.1,
      deposits: [deposit({ amount: 1_000, endYear: 2031 })],
    });
    const rows = projectScenario(household, zeros(projectionYears(household)));

    // Year 0: grow $100k to $110k, then add $12k.
    expect(rows[0].balances.acc).toBeCloseTo(122_000, 6);
    expect(rows[0].monthlyDeposits).toBeCloseTo(1_000, 6);
    expect(rows[0].depositMonthly.dep).toBeCloseTo(1_000, 6);
    // Year 1: last year's deposit compounds along with everything else.
    expect(rows[1].balances.acc).toBeCloseTo(122_000 * 1.1 + 12_000, 6);
    // Year 2 is past the end year: no more deposits.
    expect(rows[2].monthlyDeposits).toBe(0);
    expect(rows[2].depositMonthly.dep).toBeUndefined();
  });

  it("treats a yearly deposit as the amount itself and a one-time as a single year", () => {
    const yearly = depositHousehold({
      deposits: [deposit({ frequency: "yearly", amount: 6_000, endYear: 2031 })],
    });
    const yearlyRows = projectScenario(yearly, zeros(projectionYears(yearly)));
    expect(yearlyRows[0].balances.acc).toBeCloseTo(106_000, 6);
    expect(yearlyRows[1].balances.acc).toBeCloseTo(112_000, 6);

    const once = depositHousehold({
      deposits: [
        // An end year is ignored for a one-time deposit.
        deposit({ frequency: "oneTime", amount: 25_000, endYear: 2040 }),
      ],
    });
    const onceRows = projectScenario(once, zeros(projectionYears(once)));
    expect(onceRows[0].balances.acc).toBeCloseTo(125_000, 6);
    expect(onceRows[1].balances.acc).toBeCloseTo(125_000, 6);
    expect(onceRows[1].monthlyDeposits).toBe(0);
  });

  it("keeps the deposit amount flat for the life of the deposit", () => {
    const household = depositHousehold({
      deposits: [
        deposit({ frequency: "yearly", amount: 10_000, endYear: 2032 }),
      ],
    });
    const rows = projectScenario(household, zeros(projectionYears(household)));
    for (const row of rows) {
      expect(row.depositMonthly.dep * 12).toBeCloseTo(10_000, 6);
    }
  });

  it("compounds pre-plan deposits into the opening balance without touching cash flow", () => {
    // Contributions from 2027 through 2029, with the plan starting in 2030.
    // A deposit made in year Y lands on January 1 of Y+1, so 2027 compounds for
    // two years, 2028 for one, and 2029 not at all.
    const household = depositHousehold({
      balance: 0,
      growthRate: 0.1,
      deposits: [
        deposit({
          frequency: "yearly",
          amount: 10_000,
          startYear: 2027,
          endYear: 2029,
        }),
      ],
    });
    const rows = projectScenario(household, zeros(projectionYears(household)));

    const opening = 10_000 * 1.1 ** 2 + 10_000 * 1.1 + 10_000;
    expect(opening).toBeCloseTo(33_100, 6);
    // Year 0 still grows the opening balance, and no deposit runs in 2030.
    expect(rows[0].balances.acc).toBeCloseTo(opening * 1.1, 6);
    expect(rows[0].monthlyDeposits).toBe(0);
    expect(rows[0].surplus).toBe(0);
  });

  it("splits a deposit that straddles the plan start year", () => {
    const household = depositHousehold({
      balance: 0,
      growthRate: 0,
      deposits: [
        deposit({
          frequency: "yearly",
          amount: 10_000,
          startYear: 2028,
          endYear: 2031,
        }),
      ],
    });
    const rows = projectScenario(household, zeros(projectionYears(household)));

    // 2028 and 2029 build the opening balance (no growth here, so $20k);
    // 2030 and 2031 run through the projection.
    expect(rows[0].balances.acc).toBeCloseTo(30_000, 6);
    expect(rows[0].monthlyDeposits).toBeCloseTo(10_000 / 12, 6);
    expect(rows[1].balances.acc).toBeCloseTo(40_000, 6);
    expect(rows[2].monthlyDeposits).toBe(0);
  });

  it("takes deposits out of surplus like an expense", () => {
    const household = depositHousehold({
      deposits: [deposit({ frequency: "yearly", amount: 6_000 })],
    });
    household.incomes = [
      {
        id: "pension",
        label: "Pension",
        ownerId: "p1",
        kind: "pension",
        monthlyAmount: 5_000,
        growthRate: 0,
        taxability: "taxFree",
      },
    ];
    household.expenses = [
      {
        id: "living",
        label: "Living",
        amount: 3_000,
        frequency: "monthly",
        growthRate: 0,
      },
    ];
    const rows = projectScenario(household, zeros(projectionYears(household)));

    expect(rows[0].monthlyDeposits).toBeCloseTo(500, 6);
    expect(rows[0].surplus).toBeCloseTo(5_000 - 3_000 - 500, 6);
  });

  it("excludes tax-deferred deposits from taxable income, but not Roth ones", () => {
    const salary = {
      id: "salary",
      label: "Salary",
      ownerId: "p1",
      kind: "salary" as const,
      monthlyAmount: 10_000,
      growthRate: 0,
      taxability: "full" as const,
    };

    const preTax = depositHousehold({
      deposits: [deposit({ frequency: "yearly", amount: 20_000 })],
    });
    preTax.incomes = [salary];
    const preTaxRows = projectScenario(preTax, zeros(projectionYears(preTax)));
    expect(preTaxRows[0].preTaxDeposits).toBeCloseTo(20_000, 6);
    expect(preTaxRows[0].grossTaxableIncome).toBeCloseTo(100_000, 6);
    // The deposit is spent either way: only the tax bill differs.
    expect(preTaxRows[0].totalMonthlyIncome).toBeCloseTo(10_000, 6);

    const roth = depositHousehold({
      kind: "rothTaxFree",
      deposits: [deposit({ frequency: "yearly", amount: 20_000 })],
    });
    roth.incomes = [salary];
    const rothRows = projectScenario(roth, zeros(projectionYears(roth)));
    expect(rothRows[0].preTaxDeposits).toBe(0);
    expect(rothRows[0].grossTaxableIncome).toBeCloseTo(120_000, 6);
    expect(rothRows[0].federalAnnualTax).toBeGreaterThan(
      preTaxRows[0].federalAnnualTax,
    );
  });

  it("never drives taxable income below zero with an oversized pre-tax deposit", () => {
    const household = depositHousehold({
      deposits: [deposit({ frequency: "yearly", amount: 500_000 })],
    });
    const rows = projectScenario(household, zeros(projectionYears(household)));
    expect(rows[0].grossTaxableIncome).toBe(0);
    expect(rows[0].federalAnnualTax).toBe(0);
  });

  it("adds after-tax deposits to cost basis so they aren't taxed as gains", () => {
    // $100k brokerage with $100k basis, one $50k deposit, then a $150k
    // withdrawal. Every dollar is return of basis, so no gain is realized.
    const household = depositHousehold({
      kind: "investment",
      balance: 100_000,
      costBasis: 100_000,
      growthRate: 0,
      deposits: [
        deposit({ frequency: "oneTime", amount: 50_000, startYear: 2030 }),
      ],
    });
    household.incomes = [
      {
        id: "draw",
        label: "Brokerage draw",
        ownerId: "p1",
        kind: "afterTaxWithdrawal",
        monthlyAmount: 12_500,
        growthRate: 0,
        taxability: "taxFree",
        startYear: 2031,
        endYear: 2031,
        drawsFromAccountId: "acc",
      },
    ];
    const rows = projectScenario(household, zeros(projectionYears(household)));

    expect(rows[0].balances.acc).toBeCloseTo(150_000, 6);
    expect(rows[1].balances.acc).toBeCloseTo(0, 6);
    expect(rows[1].capitalGainsIncome).toBeCloseTo(0, 6);
  });

  it("steps an after-tax account up to full value at death", () => {
    // A $50k deposit in 2030 growing 10% is worth $60,500 by 2032. The basis
    // resets at death, so heirs get all of it with no tax on the growth.
    const household = depositHousehold({
      kind: "investment",
      balance: 0,
      costBasis: 0,
      growthRate: 0.1,
      deposits: [
        deposit({ frequency: "oneTime", amount: 50_000, startYear: 2030 }),
      ],
    });
    const scenario = runScenario(
      household,
      zeros(projectionYears(household)),
      "baseline",
    );
    const finalRow = scenario.rows[scenario.rows.length - 1];
    expect(finalRow.afterTaxTotal).toBeCloseTo(60_500, 6);
    expect(finalRow.costBasisById.acc).toBeCloseTo(50_000, 6);
    expect(scenario.totals.inheritanceFinal).toBeCloseTo(60_500, 6);
  });

  it("taxes an annuity's gain to the heirs as ordinary income (no step-up)", () => {
    // $500k growing to $605,000, in an annuity: the $105,000 above basis is
    // ordinary income on the final year's return (indexed single brackets,
    // after that year's deductions; there's no other income).
    const household = depositHousehold({
      kind: "annuity",
      balance: 0,
      costBasis: 0,
      growthRate: 0.1,
      deposits: [
        deposit({ frequency: "oneTime", amount: 500_000, startYear: 2030 }),
      ],
    });
    const scenario = runScenario(
      household,
      zeros(projectionYears(household)),
      "baseline",
    );
    const finalRow = scenario.rows[scenario.rows.length - 1];
    const brackets = indexedFederalTax(FALLBACK_FEDERAL_TAX, finalRow.calendarYear, 0.02)
      .brackets.single;
    expect(finalRow.annualTax).toBe(0);
    expect(scenario.totals.inheritanceFinal).toBeCloseTo(
      605_000 - progressiveTax(105_000 - finalRow.deductions.total, brackets),
      6,
    );
  });

  it("keeps deposits out of plans that have none", () => {
    const household = depositHousehold({ deposits: [] });
    const rows = projectScenario(household, zeros(projectionYears(household)));
    for (const row of rows) {
      expect(row.monthlyDeposits).toBe(0);
      expect(row.preTaxDeposits).toBe(0);
      expect(row.depositMonthly).toEqual({});
    }
  });
});

describe("implicit Roth account", () => {
  const plan = (evenCase as unknown as { household: Household }).household;
  const rothGrowth = (household: Household) => {
    const rows = calculate(household).roth.rows;
    const roth = (i: number) => rows[i].balances.__implicit_roth__;
    // Year 1 grows first, then takes the year's conversion net of its tax.
    return (roth(1) - rows[1].conversion + rows[1].conversionTaxWithheld) / roth(0) - 1;
  };

  it("grows 8% by default", () => {
    expect(rothGrowth(plan)).toBeCloseTo(0.08, 10);
  });

  it("follows the Roth group's Fixed return when the plan sets one", () => {
    const household = { ...plan, assumptions: { ...plan.assumptions, rothFixedRate: 0.12 } };
    expect(rothGrowth(household)).toBeCloseTo(0.12, 10);
  });
});

describe("afterTaxAssets", () => {
  it("comes out even in a conversion year: one return, one set of brackets", () => {
    // Converting $175k then cashing out the rest is the same year's income
    // as cashing out everything, so the after-tax values match. Taxing the
    // money left behind from $0 used to give the conversion a phantom gain.
    const household = (
      evenCase as unknown as { household: Household }
    ).household;
    const { baseline, roth } = calculate(household);
    expect(roth.rows[0].conversion).toBeCloseTo(175_000, 6);
    expect(roth.rows[0].conversionTaxWithheld).toBeGreaterThan(0);
    expect(preTaxAssets(roth.rows[0])).toBeLessThan(preTaxAssets(baseline.rows[0]));
    expect(afterTaxAssets(roth.rows[0])).toBeCloseTo(afterTaxAssets(baseline.rows[0]), 2);
  });

  it("matches scenario totals at the RMD year and final year", () => {
    const household = SAMPLE_HOUSEHOLD;
    const schedule = zeros(projectionYears(household));
    const scenario = runScenario(household, schedule, "baseline");
    const primaryId = primaryPersonId(household);
    const rmdAge = primaryRmdAge(household);
    const rmdRow =
      (rmdAge != null
        ? scenario.rows.find((r) => r.ages[primaryId] >= rmdAge)
        : undefined) ?? scenario.rows[scenario.rows.length - 1];
    const finalRow = scenario.rows[scenario.rows.length - 1];

    expect(afterTaxAssets(rmdRow)).toBeCloseTo(
      scenario.totals.afterTaxAssetsAtRmd,
      6,
    );
    expect(afterTaxAssets(finalRow)).toBeCloseTo(
      scenario.totals.inheritanceFinal,
      6,
    );
  });

  it("pre-tax totals are every balance and equity, untaxed", () => {
    const household = SAMPLE_HOUSEHOLD;
    const scenario = runScenario(
      household,
      zeros(projectionYears(household)),
      "baseline",
    );
    const finalRow = scenario.rows[scenario.rows.length - 1];
    const sum =
      finalRow.retirementTotal +
      finalRow.rothTotal +
      finalRow.afterTaxTotal +
      finalRow.realEstateEquity +
      finalRow.businessEquity;
    expect(preTaxAssets(finalRow)).toBeCloseTo(sum, 6);
    expect(scenario.totals.preTaxInheritanceFinal).toBeCloseTo(sum, 6);
    // Tax on the tax-deferred lump makes after-tax smaller.
    expect(finalRow.retirementTotal).toBeGreaterThan(0);
    expect(scenario.totals.inheritanceFinal).toBeLessThan(sum);
    expect(scenario.totals.preTaxAssetsAtRmd).toBeGreaterThan(
      scenario.totals.afterTaxAssetsAtRmd,
    );
  });
});

describe("business equity", () => {
  const withBiz: Household = {
    ...SAMPLE_HOUSEHOLD,
    businesses: [
      { id: "b1", label: "Shop", value: 100_000, growthRate: 0.05 },
      { id: "b2", label: "Stake", value: 50_000, growthRate: 0 },
    ],
  };
  const schedule = zeros(projectionYears(withBiz));

  it("grows each business from the value entered in year 0", () => {
    const rows = projectScenario(withBiz, schedule);
    expect(rows[0].businessEquityById.b1).toBe(100_000);
    expect(rows[2].businessEquityById.b1).toBeCloseTo(110_250, 6);
    expect(rows[2].businessEquityById.b2).toBe(50_000);
    expect(rows[2].businessEquity).toBeCloseTo(160_250, 6);
  });

  it("adds to after-tax assets and the inheritance, and leaves taxes alone", () => {
    const plain = runScenario(SAMPLE_HOUSEHOLD, schedule, "baseline");
    const biz = runScenario(withBiz, schedule, "baseline");
    const last = biz.rows[biz.rows.length - 1];
    expect(biz.totals.inheritanceFinal - plain.totals.inheritanceFinal).toBeCloseTo(
      last.businessEquity,
      4,
    );
    expect(biz.totals.taxesTotal).toBe(plain.totals.taxesTotal);
  });

  it("taxes a linked business income exactly like an unlinked one", () => {
    const income = {
      id: "biz-inc",
      label: "Shop income",
      ownerId: SAMPLE_HOUSEHOLD.people[0].id,
      kind: "business" as const,
      monthlyAmount: 3_000,
      growthRate: 0,
      taxability: "full" as const,
    };
    const unlinked = { ...withBiz, incomes: [...withBiz.incomes, income] };
    const linked = {
      ...withBiz,
      incomes: [...withBiz.incomes, { ...income, businessId: "b1" }],
    };
    const a = runScenario(unlinked, schedule, "baseline");
    const b = runScenario(linked, schedule, "baseline");
    expect(b.totals).toEqual(a.totals);
    expect(b.rows[0].incomeMonthly["biz-inc"]).toBe(3_000);
  });

  it("grows a plan-start business from today up to the plan start", () => {
    const start = projectionStartYear(withBiz);
    const refs = { ...FALLBACK_REFERENCE_DATA, asOfDate: `${start - 2}-01-01` };
    const rows = projectScenario(withBiz, schedule, refs);
    // Two full years before the start at 5%, then 5% a year.
    expect(rows[0].businessEquityById.b1).toBeCloseTo(100_000 * 1.05 ** 2, 6);
    expect(rows[1].businessEquityById.b1).toBeCloseTo(100_000 * 1.05 ** 3, 6);
  });

  it("holds a retirement business at today's value until the plan starts", () => {
    const start = projectionStartYear(withBiz);
    const refs = { ...FALLBACK_REFERENCE_DATA, asOfDate: `${start - 2}-01-01` };
    const waits: Household = {
      ...withBiz,
      businesses: withBiz.businesses!.map((b) => ({
        ...b,
        growthStart: "retirement" as const,
      })),
    };
    const rows = projectScenario(waits, schedule, refs);
    expect(rows[0].businessEquityById.b1).toBe(100_000);
    expect(rows[1].businessEquityById.b1).toBeCloseTo(105_000, 6);
  });

  it("is zero for a plan without businesses", () => {
    const rows = projectScenario(SAMPLE_HOUSEHOLD, schedule);
    expect(rows[0].businessEquity).toBe(0);
  });
});

describe("DROP growth delay", () => {
  function household(opts: {
    retirementType: "drop" | "ira" | "401k";
    growthStart?: "planStart" | "retirement";
    retirementYear: number;
    spouseRetirementYear?: number;
    monthlyDraw?: number;
  }): Household {
    const people = [
      {
        id: "p1",
        name: "Pat",
        birthYear: 1970,
        retirementYear: opts.retirementYear,
      },
    ];
    if (opts.spouseRetirementYear != null) {
      people.push({
        id: "p2",
        name: "Sam",
        birthYear: 1972,
        retirementYear: opts.spouseRetirementYear,
      });
    }
    return {
      filingStatus: opts.spouseRetirementYear != null ? "mfj" : "single",
      residenceState: "FL",
      people,
      accounts: [
        {
          id: "ret",
          label: opts.retirementType === "drop" ? "DROP" : "IRA",
          ownerId: people[people.length - 1].id,
          kind: "retirementTaxable",
          retirementType: opts.retirementType,
          growthStart: opts.growthStart,
          balance: 100_000,
          growthRate: 0.05,
        },
      ],
      incomes:
        opts.monthlyDraw != null
          ? [
              {
                id: "draw",
                label: "Draw",
                ownerId: people[people.length - 1].id,
                kind: "retirementDraw",
                monthlyAmount: opts.monthlyDraw,
                growthRate: 0,
                taxability: "full",
                drawsFromAccountId: "ret",
              },
            ]
          : [],
      realEstate: [],
      expenses: [],
      assumptions: { expenseGrowth: 0, finalAge: 62 },
      optimizer: { strategy: "manual", manualSchedule: [] },
    };
  }

  it("grows a DROP from the retirement year", () => {
    const h = household({
      retirementType: "drop",
      retirementYear: 2026,
      monthlyDraw: 1_000,
    });
    const rows = projectScenario(h, zeros(projectionYears(h)));
    expect(rows[0].calendarYear).toBe(2026);
    expect(rows[0].balances.ret).toBeCloseTo(93_000, 2);
    expect(rows[1].calendarYear).toBe(2027);
    expect(rows[1].balances.ret).toBeCloseTo(85_650, 2);
  });

  it("holds a later-retiring spouse DROP until their retirement year", () => {
    const h = household({
      retirementType: "drop",
      retirementYear: 2026,
      spouseRetirementYear: 2028,
    });
    const rows = projectScenario(h, zeros(projectionYears(h)));
    expect(rows[0].calendarYear).toBe(2026);
    expect(rows[0].balances.ret).toBeCloseTo(100_000, 2);
    expect(rows[1].balances.ret).toBeCloseTo(100_000, 2);
    expect(rows[2].calendarYear).toBe(2028);
    expect(rows[2].balances.ret).toBeCloseTo(105_000, 2);
    expect(rows[3].balances.ret).toBeCloseTo(110_250, 2);
  });

  it("holds an IRA set to grow at retirement until its owner's retirement year", () => {
    const h = household({
      retirementType: "ira",
      growthStart: "retirement",
      retirementYear: 2026,
      spouseRetirementYear: 2028,
    });
    const rows = projectScenario(h, zeros(projectionYears(h)));
    expect(rows[0].balances.ret).toBeCloseTo(100_000, 2);
    expect(rows[1].calendarYear).toBe(2027);
    expect(rows[1].balances.ret).toBeCloseTo(100_000, 2);
    expect(rows[2].balances.ret).toBeCloseTo(105_000, 2);
  });

  it("grows a DROP set to plan start from year 0", () => {
    const h = household({
      retirementType: "drop",
      growthStart: "planStart",
      retirementYear: 2026,
      spouseRetirementYear: 2028,
    });
    const rows = projectScenario(h, zeros(projectionYears(h)));
    expect(rows[0].balances.ret).toBeCloseTo(105_000, 2);
    expect(rows[1].balances.ret).toBeCloseTo(110_250, 2);
  });

  it("still grows an IRA and a 401(k) in year 0", () => {
    for (const retirementType of ["ira", "401k"] as const) {
      const h = household({ retirementType, retirementYear: 2026 });
      const rows = projectScenario(h, zeros(projectionYears(h)));
      expect(rows[0].balances.ret).toBeCloseTo(105_000, 2);
      expect(rows[1].balances.ret).toBeCloseTo(110_250, 2);
    }
  });

  it("grows year 0 only for the rest of the year when balances are as of a date in it", () => {
    const h = household({ retirementType: "ira", retirementYear: 2026 });
    const refs = { ...FALLBACK_REFERENCE_DATA, asOfDate: "2026-10-07" };
    const rows = projectScenario(h, zeros(projectionYears(h)), refs);
    // October 7 leaves 86 of 365 days, so year 0 compounds 5% for 86/365.
    const year0 = 100_000 * Math.pow(1.05, 86 / 365);
    expect(rows[0].balances.ret).toBeCloseTo(year0, 2);
    // Later years get a full year.
    expect(rows[1].balances.ret).toBeCloseTo(year0 * 1.05, 2);
  });

  it("draws year 0 from the balance only for the rest of the year, but taxes the whole year's draw", () => {
    // A 401(k) left at 56 draws penalty free (Rule of 55).
    const h = household({ retirementType: "401k", retirementYear: 2026, monthlyDraw: 1_000 });
    const refs = { ...FALLBACK_REFERENCE_DATA, asOfDate: "2026-10-07" };
    const rows = projectScenario(h, zeros(projectionYears(h)), refs);
    // 86 of 365 days left: only that share of the $12,000 leaves today's balance.
    const year0 = 100_000 * Math.pow(1.05, 86 / 365) - 12_000 * (86 / 365);
    expect(rows[0].balances.ret).toBeCloseTo(year0, 2);
    expect(rows[0].incomeMonthly.draw * 12).toBeCloseTo(12_000, 2);
    // Later years draw the full year from the balance.
    expect(rows[1].balances.ret).toBeCloseTo(year0 * 1.05 - 12_000, 2);
  });

  it("compounds a plan-start balance from today up to a later plan start", () => {
    const h = household({ retirementType: "ira", retirementYear: 2030 });
    const refs = { ...FALLBACK_REFERENCE_DATA, asOfDate: "2026-10-07" };
    const rows = projectScenario(h, zeros(projectionYears(h)), refs);
    // 86 days left in 2026, then 2027 to 2029 in full, then a full 2030.
    const opening = 100_000 * Math.pow(1.05, 86 / 365 + 3);
    expect(rows[0].calendarYear).toBe(2030);
    expect(rows[0].balances.ret).toBeCloseTo(opening * 1.05, 2);
  });

  it("keeps a retirement growth start flat from today until retirement", () => {
    const h = household({ retirementType: "drop", retirementYear: 2030 });
    const refs = { ...FALLBACK_REFERENCE_DATA, asOfDate: "2026-10-07" };
    const rows = projectScenario(h, zeros(projectionYears(h)), refs);
    expect(rows[0].calendarYear).toBe(2030);
    expect(rows[0].balances.ret).toBeCloseTo(105_000, 2);
  });

  it("grows from today only once the same account is switched from DROP to IRA", () => {
    const drop = household({ retirementType: "drop", retirementYear: 2026 });
    const ira = {
      ...drop,
      accounts: [{ ...drop.accounts[0], retirementType: "ira" as const }],
    };
    const refs = { ...FALLBACK_REFERENCE_DATA, asOfDate: "2025-01-01" };
    const dropRows = projectScenario(drop, zeros(projectionYears(drop)), refs);
    const iraRows = projectScenario(ira, zeros(projectionYears(ira)), refs);
    // Both grow in 2026, the retirement year; only the IRA grows from today.
    expect(dropRows[0].balances.ret).toBeCloseTo(105_000, 2);
    expect(iraRows[0].balances.ret).toBeCloseTo(110_250, 2);
  });

  it("adds DROP pre-start deposits as principal only", () => {
    const h = household({ retirementType: "drop", retirementYear: 2030 });
    h.accounts[0].balance = 0;
    h.accounts[0].deposits = [
      {
        id: "dep",
        label: "Contribution",
        amount: 10_000,
        frequency: "yearly",
        startYear: 2027,
        endYear: 2029,
      },
    ];
    const rows = projectScenario(h, zeros(projectionYears(h)));
    // Three $10k deposits, no pre-start compounding, growth from 2030.
    expect(rows[0].calendarYear).toBe(2030);
    expect(rows[0].balances.ret).toBeCloseTo(31_500, 2);
    expect(rows[0].monthlyDeposits).toBe(0);
    expect(rows[1].balances.ret).toBeCloseTo(33_075, 2);
  });
});

describe("conversion tax paid from assets", () => {
  const years = projectionYears(SAMPLE_HOUSEHOLD);
  const schedule = zeros(years).map((_, i) => (i < 3 ? 50_000 : 0));
  const fromAssets: Household = {
    ...SAMPLE_HOUSEHOLD,
    optimizer: { ...SAMPLE_HOUSEHOLD.optimizer, conversionTaxPaidFrom: "assets" },
  };
  const none = projectScenario(SAMPLE_HOUSEHOLD, zeros(years));
  const income = projectScenario(SAMPLE_HOUSEHOLD, schedule);
  const assets = projectScenario(fromAssets, schedule);
  const rothId = (rows: typeof income) =>
    Object.keys(rows[0].balances).find(
      (id) =>
        id === "__implicit_roth__" ||
        SAMPLE_HOUSEHOLD.accounts.some(
          (a) => a.id === id && a.kind === "rothTaxFree",
        ),
    )!;

  it("withholds the tax the conversion adds and leaves the year's tax alone", () => {
    const added = income[0].annualTax - none[0].annualTax;
    expect(added).toBeGreaterThan(0);
    expect(income[0].conversionTaxWithheld).toBe(0);
    expect(assets[0].conversionTaxWithheld).toBeCloseTo(added, 6);
    expect(assets[0].annualTax).toBeCloseTo(income[0].annualTax, 6);
  });

  it("puts only the rest in the Roth and keeps the tax out of cash flow", () => {
    const id = rothId(income);
    const withheld = assets[0].conversionTaxWithheld;
    expect(income[0].balances[id] - assets[0].balances[id]).toBeCloseTo(
      withheld,
      6,
    );
    expect(assets[0].surplus - income[0].surplus).toBeCloseTo(withheld / 12, 6);
    expect(assets[0].netMonthlyIncome - income[0].netMonthlyIncome).toBeCloseTo(
      withheld / 12,
      6,
    );
  });

  it("does nothing in years without a conversion", () => {
    const rows = projectScenario(fromAssets, zeros(years));
    expect(rows.every((r) => r.conversionTaxWithheld === 0)).toBe(true);
    expect(rows.map((r) => r.surplus)).toEqual(none.map((r) => r.surplus));
  });
});

describe("conversion tax withheld before 59½", () => {
  // Single, 56 in 2026, $500k that doesn't grow, $100k converted in 2026.
  const plan = (
    retirementType: "ira" | "457b",
    paidFrom: "assets" | "income" = "assets",
    birthYear = 1970,
  ): Household => ({
    filingStatus: "single",
    residenceState: "FL",
    people: [{ id: "p", name: "P", birthYear, retirementYear: 2026 }],
    accounts: [
      { id: "acc", label: "Account", ownerId: "p", kind: "retirementTaxable", balance: 500_000, growthRate: 0, retirementType },
    ],
    incomes: [],
    realEstate: [],
    expenses: [],
    assumptions: { expenseGrowth: 0, finalAge: 60, startYear: 2026 },
    optimizer: { strategy: "manual", manualSchedule: [100_000], conversionTaxPaidFrom: paidFrom },
  });
  const run = (h: Household) => projectScenario(h, [100_000, ...zeros(projectionYears(h) - 1)]);

  it("owes 10% on the tax withheld from an IRA, which is withheld too", () => {
    const [row] = run(plan("ira"));
    const [atIncome] = run(plan("ira", "income"));
    const incomeTax = atIncome.annualTax;
    expect(incomeTax).toBeGreaterThan(0);
    // Every withheld dollar is early: withheld W = tax + 10% W, so W = tax / 0.9.
    expect(row.conversionWithheldEarly).toBeCloseTo(incomeTax / 0.9, 6);
    expect(row.conversionTaxWithheld).toBeCloseTo(incomeTax / 0.9, 6);
    expect(row.earlyDistributions).toBeCloseTo(row.conversionWithheldEarly, 6);
    expect(row.earlyWithdrawalPenalty).toBeCloseTo(0.1 * row.conversionWithheldEarly, 6);
    expect(row.annualTax).toBeCloseTo(incomeTax + row.earlyWithdrawalPenalty, 6);
  });

  it("owes nothing from a 457(b), when paid from income, or after 59½", () => {
    for (const h of [plan("457b"), plan("ira", "income"), plan("ira", "assets", 1960)]) {
      const [row] = run(h);
      expect(row.conversionWithheldEarly).toBe(0);
      expect(row.earlyWithdrawalPenalty).toBe(0);
    }
  });
});

describe("chosen projection start year", () => {
  const base = (): Household => ({
    filingStatus: "single",
    residenceState: "FL",
    people: [{ id: "p", name: "P", birthYear: 1973, retirementYear: 2040 }],
    accounts: [
      { id: "ira", label: "IRA", ownerId: "p", kind: "retirementTaxable", balance: 500_000, growthRate: 0.05, retirementType: "ira" },
    ],
    incomes: [],
    realEstate: [],
    expenses: [{ id: "e", label: "Living", amount: 5000, frequency: "monthly", growthRate: 0.02 }],
    assumptions: { expenseGrowth: 0, finalAge: 90 },
    optimizer: { strategy: "manual", manualSchedule: [] },
  });

  it("defaults to the first retirement year", () => {
    expect(projectionStartYear(base())).toBe(2040);
    expect(retirementStartYear(base())).toBe(2040);
  });

  it("starts any year you pick and still runs to the final age", () => {
    const h = { ...base(), assumptions: { ...base().assumptions, startYear: 2026 } };
    expect(projectionStartYear(h)).toBe(2026);
    const rows = projectScenario(h, []);
    expect(rows[0].calendarYear).toBe(2026);
    expect(rows[rows.length - 1].calendarYear).toBe(1973 + 90);
    // Expenses are in the start year's dollars.
    expect(rows[0].expenseMonthly.e).toBe(5000);
    expect(rows[14].expenseMonthly.e).toBeCloseTo(5000 * 1.02 ** 14, 6);
  });
});

describe("shiftSchedule", () => {
  it("keeps each amount on its calendar year when the start moves", () => {
    expect(shiftSchedule([1, 2, 3], 2040, 2038)).toEqual([0, 0, 1, 2, 3]);
    expect(shiftSchedule([0, 0, 1, 2, 3], 2038, 2040)).toEqual([1, 2, 3]);
    expect(shiftSchedule([1, 2], 2040, 2040)).toEqual([1, 2]);
  });
});

describe("showing years before the plan start (fromYear)", () => {
  const refs = { ...FALLBACK_REFERENCE_DATA, asOfDate: "2026-10-11" };
  const h: Household = {
    filingStatus: "mfj",
    residenceState: "FL",
    people: [
      { id: "a", name: "A", birthYear: 1973, retirementYear: 2040 },
      { id: "b", name: "B", birthYear: 1979, retirementYear: 2040 },
    ],
    mainPersonId: "a",
    accounts: [
      { id: "sep", label: "SEP", ownerId: "a", kind: "retirementTaxable", balance: 510_000, growthRate: 0.1, retirementType: "ira",
        deposits: [{ id: "d", label: "SEP", amount: 1000, frequency: "monthly", startYear: 2026, endYear: 2040 }] },
      { id: "brk", label: "Brokerage", ownerId: "a", kind: "investment", balance: 90_000, growthRate: 0.1, costBasis: 0 },
      { id: "roth", label: "Roth", ownerId: "a", kind: "rothTaxFree", balance: 18_000, growthRate: 0.1 },
    ],
    incomes: [
      { id: "ss", label: "SS", ownerId: "a", kind: "socialSecurity", monthlyAmount: 4000, growthRate: 0.02, taxability: "full", startYear: 2040 },
    ],
    realEstate: [
      { id: "re", label: "Rental", purchaseYear: 2015, purchasePrice: 250_000, marketValue: 500_000, appreciationRate: 0.03, depreciationYears: 27.5, monthlyRent: 2500, monthlyOperatingExpenses: 1500 },
    ],
    expenses: [{ id: "e", label: "All", amount: 20_000, frequency: "monthly", growthRate: 0.02 }],
    assumptions: { expenseGrowth: 0.02, finalAge: 90 },
    optimizer: { strategy: "manual", manualSchedule: [100_000, 100_000, 100_000] },
  };
  const plain = calculate(h, refs);
  const shown = calculate(h, refs, { fromYear: 2026 });

  it("starts the tables in this year", () => {
    expect(shown.roth.rows[0].calendarYear).toBe(2026);
    expect(plain.roth.rows[0].calendarYear).toBe(2040);
  });

  it("matches the normal run from the plan start on", () => {
    for (const [i, row] of plain.roth.rows.entries()) {
      const same = shown.roth.rows[i + 14];
      expect(same.calendarYear).toBe(row.calendarYear);
      expect(same.conversion).toBeCloseTo(row.conversion, 4);
      expect(same.annualTax).toBeCloseTo(row.annualTax, 2);
      expect(same.retirementTotal).toBeCloseTo(row.retirementTotal, 2);
      expect(same.afterTaxTotal).toBeCloseTo(row.afterTaxTotal, 2);
      expect(same.realEstateEquity).toBeCloseTo(row.realEstateEquity, 2);
      expect(same.monthlyExpenses).toBeCloseTo(row.monthlyExpenses, 4);
    }
  });
});

describe("homestead vs investment property", () => {
  const plan = (use?: "homestead" | "investment"): Household => ({
    filingStatus: "single",
    residenceState: "FL",
    people: [{ id: "p", name: "P", birthYear: 1960, retirementYear: 2026 }],
    accounts: [],
    incomes: [],
    realEstate: [
      { id: "h", label: "House", purchaseYear: 2020, purchasePrice: 275_000, marketValue: 400_000, appreciationRate: 0, depreciationYears: 27.5, monthlyRent: 2000, ...(use ? { use } : {}) },
    ],
    expenses: [],
    assumptions: { expenseGrowth: 0, finalAge: 70 },
    optimizer: { strategy: "manual", manualSchedule: [] },
  });

  it("depreciates investment property (the default)", () => {
    // $275k, 20% land: $220k over 27.5 years is $8,000 a full year.
    expect(projectScenario(plan(), [])[0].deductions.depreciation).toBeCloseTo(8_000, 6);
    expect(projectScenario(plan("investment"), [])[0].deductions.depreciation).toBeCloseTo(8_000, 6);
  });

  it("takes no depreciation deduction on a homestead", () => {
    const rows = projectScenario(plan("homestead"), []);
    expect(rows[0].deductions.depreciation).toBe(0);
    expect(rows[0].grossTaxableIncome).toBe(24_000);
  });
});

describe("property loans: mortgage and line of credit", () => {
  const plan = (
    loans: Household["realEstate"][number]["loans"],
    use: "homestead" | "investment" = "investment",
  ): Household => ({
    filingStatus: "single",
    residenceState: "FL",
    people: [{ id: "p", name: "P", birthYear: 1960, retirementYear: 2026 }],
    accounts: [],
    incomes: [],
    realEstate: [
      { id: "h", label: "House", purchaseYear: 2020, purchasePrice: 0, marketValue: 600_000, appreciationRate: 0, depreciationYears: 27.5, use, loans },
    ],
    expenses: [],
    assumptions: { expenseGrowth: 0, finalAge: 90 },
    optimizer: { strategy: "manual", manualSchedule: [] },
  });
  const loc = { id: "loc", kind: "lineOfCredit" as const, label: "HELOC", balance: 50_000, rate: 0.08, drawEndYear: 2027, repaymentYears: 10 };
  const mtg = { id: "m", kind: "mortgage" as const, label: "Mortgage", balance: 200_000, rate: 0.06, monthlyPayment: 1199.1 };

  it("pays interest only on a line of credit through its draw period", () => {
    const rows = projectScenario(plan([loc]), []);
    expect(rows[0].mortgageBalance).toBeCloseTo(50_000, 6);
    expect(rows[1].mortgageBalance).toBeCloseTo(50_000, 6);
    // Interest only: 50,000 x 8% a year, paid as an expense.
    expect(rows[0].expenseMonthly["loan:h"]).toBeCloseTo(4000 / 12, 6);
  });

  it("then repays it with a level payment over the repayment years", () => {
    const rows = projectScenario(plan([loc]), []);
    const pay = levelPayment(50_000, 0.08, 120);
    expect(rows[2].expenseMonthly["loan:h"]).toBeCloseTo(pay, 6);
    expect(rows[2].mortgageBalance).toBeLessThan(50_000);
    expect(rows[11].mortgageBalance).toBeCloseTo(0, 2);
    expect(rows[12].expenseMonthly["loan:h"] ?? 0).toBeCloseTo(0, 6);
  });

  it("adds every loan into the property's debt and equity", () => {
    const both = projectScenario(plan([mtg, loc]), [])[0];
    const onlyMtg = projectScenario(plan([mtg]), [])[0];
    expect(both.mortgageBalance).toBeCloseTo(onlyMtg.mortgageBalance + 50_000, 6);
    expect(both.realEstateEquityById.h).toBeCloseTo(600_000 - both.mortgageBalance, 6);
  });

  it("pays an investment property's loans as an expense, leaving rent less operating costs as its income", () => {
    const h = plan([mtg]);
    Object.assign(h.realEstate[0], { monthlyRent: 3000, monthlyOperatingExpenses: 500 });
    const row = projectScenario(h, [])[0];
    expect(row.incomeMonthly["re:h"]).toBeCloseTo(2500, 6);
    expect(row.expenseMonthly["loan:h"]).toBeCloseTo(1199.1, 6);
    expect(row.monthlyExpenses).toBeCloseTo(1199.1, 6);
  });

  it("keeps a homestead's loan payments out of income and taxable income", () => {
    const rows = projectScenario(plan([mtg, loc], "homestead"), []);
    expect(rows[0].incomeMonthly["re:h"] ?? 0).toBe(0);
    expect(rows[0].expenseMonthly["loan:h"]).toBeUndefined();
    expect(rows[0].grossTaxableIncome).toBe(0);
    // The loans still pay down, so equity grows.
    expect(rows[1].mortgageBalance).toBeLessThan(rows[0].mortgageBalance);
    expect(rows[0].realEstateEquityById.h).toBeCloseTo(600_000 - rows[0].mortgageBalance, 6);
  });

  it("treats an older plan's single mortgage exactly like a mortgage loan", () => {
    const legacy = plan(undefined);
    legacy.realEstate[0] = { ...legacy.realEstate[0], mortgageBalance: 200_000, mortgageRate: 0.06, mortgageMonthlyPayment: 1199.1 };
    expect(projectScenario(legacy, [])).toEqual(projectScenario(plan([mtg]), []));
  });
});

describe("early conversions before the plan starts", () => {
  const refs = FALLBACK_REFERENCE_DATA;
  const base: Household = {
    ...SAMPLE_HOUSEHOLD,
    optimizer: { ...SAMPLE_HOUSEHOLD.optimizer, strategy: "manual", manualSchedule: [] },
  };
  const start = projectionStartYear(base);
  const year = start - 2;
  const withEarly: Household = {
    ...base,
    optimizer: { ...base.optimizer, earlyConversions: [{ year, amount: 50_000 }] },
  };

  it("leaves the baseline, the start year and the strategy schedule alone", () => {
    const before = calculate(base, refs);
    const after = calculate(withEarly, refs);
    expect(after.baseline.totals).toEqual(before.baseline.totals);
    expect(after.roth.rows[0].calendarYear).toBe(start);
    expect(after.roth.rows).toHaveLength(before.roth.rows.length);
    expect(after.roth.conversionSchedule).toEqual(before.roth.conversionSchedule);
  });

  it("converts in its own year and adds only that conversion's tax", () => {
    const fromYear = { fromYear: year };
    const without = projectScenario(base, [], refs, fromYear)[0];
    const withIt = projectScenario(base, [], refs, {
      ...fromYear,
      earlyConversions: [{ year, amount: 50_000 }],
    })[0];
    expect(withIt.calendarYear).toBe(year);
    expect(withIt.conversion).toBe(50_000);
    const federalTax = withIt.federalAnnualTax - without.federalAnnualTax;
    const stateTax = withIt.stateAnnualTax - without.stateAnnualTax;
    expect(federalTax).toBeGreaterThan(0);

    const plain = runScenario(base, [], "plain", refs);
    const after = calculate(withEarly, refs);
    const early = after.roth.earlyConversions!;
    expect(early.convertedByYear[year]).toBe(50_000);
    expect(early.federalTax).toBeCloseTo(federalTax, 6);
    expect(early.stateTax).toBeCloseTo(stateTax, 6);
    // Lifetime taxes: the rows shown (from the plan start) plus the
    // conversion year's extra tax.
    const shownTax = after.roth.rows.reduce((sum, r) => sum + r.annualTax, 0);
    expect(after.roth.totals.taxesTotal).toBeCloseTo(
      shownTax + federalTax + stateTax,
      6,
    );
    // Moved from tax-deferred into the Roth before the plan starts.
    expect(after.roth.rows[0].retirementTotal).toBeLessThan(plain.rows[0].retirementTotal);
    expect(after.roth.rows[0].rothTotal).toBeGreaterThan(plain.rows[0].rothTotal);
  });

  it("runs one conversion in each year before the start", () => {
    const twoYears: Household = {
      ...base,
      optimizer: {
        ...base.optimizer,
        earlyConversions: [
          { year, amount: 30_000 },
          { year: year + 1, amount: 20_000 },
        ],
      },
    };
    const early = calculate(twoYears, refs).roth.earlyConversions!;
    expect(early.convertedByYear).toEqual({ [year]: 30_000, [year + 1]: 20_000 });
  });

  it("is never filled by a strategy: only amounts the user typed run", () => {
    const strategies = [
      "manual",
      "even",
      "immediate",
      "fillBracket",
      "irmaa",
      "depleteByRmd",
    ] as const;
    for (const strategy of strategies) {
      const h: Household = { ...base, optimizer: { ...base.optimizer, strategy } };
      const result = calculate(h, refs);
      expect(result.roth.earlyConversions).toBeUndefined();
      expect(result.roth.rows[0].calendarYear).toBe(start);
    }
  });

  it("is ignored in or after the plan start, or once its year is past", () => {
    const plain = calculate(base, refs);
    const atStart: Household = {
      ...base,
      optimizer: { ...base.optimizer, earlyConversions: [{ year: start, amount: 50_000 }] },
    };
    expect(calculate(atStart, refs).roth.totals).toEqual(plain.roth.totals);
    const pastRefs = { ...refs, asOfDate: `${year + 1}-03-01` };
    expect(calculate(withEarly, pastRefs).roth.totals).toEqual(
      calculate(base, pastRefs).roth.totals,
    );
  });
});

describe("one-time 100% depreciation", () => {
  const refs = FALLBACK_REFERENCE_DATA;
  const base: Household = { ...SAMPLE_HOUSEHOLD, residenceState: "CA" };
  const start = projectionStartYear(base);
  const withDep: Household = {
    ...base,
    oneTimeDepreciation: [
      { id: "d1", label: "Truck", amount: 20_000, year: start + 1 },
      { id: "d2", label: "Equipment", amount: 10_000, year: start + 1 },
    ],
  };

  it("deducts the full amount from that year's federal and state taxable income", () => {
    const plain = projectScenario(base, [], refs);
    const rows = projectScenario(withDep, [], refs);
    const year = rows[1];
    expect(year.deductions.oneTimeDepreciation).toBe(30_000);
    expect(year.oneTimeDepreciationById).toEqual({ d1: 20_000, d2: 10_000 });
    expect(year.taxableIncome).toBeCloseTo(Math.max(0, plain[1].taxableIncome - 30_000), 6);
    expect(year.stateDeductions.oneTimeDepreciation).toBe(30_000);
    expect(year.stateTaxableIncome).toBeCloseTo(
      Math.max(0, plain[1].stateTaxableIncome - 30_000),
      6,
    );
    expect(year.annualTax).toBeLessThan(plain[1].annualTax);
  });

  it("leaves every other year alone", () => {
    const plain = projectScenario(base, [], refs);
    const rows = projectScenario(withDep, [], refs);
    for (const i of [0, 2, 3]) {
      expect(rows[i].deductions.oneTimeDepreciation).toBe(0);
      expect(rows[i].annualTax).toBeCloseTo(plain[i].annualTax, 6);
    }
  });

  it("never takes taxable income below zero", () => {
    const huge: Household = {
      ...base,
      oneTimeDepreciation: [{ id: "big", label: "Plant", amount: 50_000_000, year: start }],
    };
    const row = projectScenario(huge, [], refs)[0];
    expect(row.taxableIncome).toBe(0);
    expect(row.stateTaxableIncome).toBe(0);
  });

  it("skips a hidden entry and keeps the shown ones", () => {
    const oneHidden: Household = {
      ...withDep,
      oneTimeDepreciation: withDep.oneTimeDepreciation!.map((d) =>
        d.id === "d1" ? { ...d, hidden: true } : d,
      ),
    };
    const year = projectScenario(oneHidden, [], refs)[1];
    expect(year.deductions.oneTimeDepreciation).toBe(10_000);
    expect(year.stateDeductions.oneTimeDepreciation).toBe(10_000);
    expect(year.oneTimeDepreciationById).toEqual({ d2: 10_000 });

    const allHidden: Household = {
      ...withDep,
      oneTimeDepreciation: withDep.oneTimeDepreciation!.map((d) => ({ ...d, hidden: true })),
    };
    expect(calculate(allHidden, refs).roth.totals).toEqual(calculate(base, refs).roth.totals);
  });

  it("leaves every entry out when the plan-wide switch hides depreciation", () => {
    const switchedOff: Household = {
      ...withDep,
      assumptions: { ...withDep.assumptions, hideOneTimeDepreciation: true },
    };
    const year = projectScenario(switchedOff, [], refs)[1];
    expect(year.deductions.oneTimeDepreciation).toBe(0);
    expect(year.stateDeductions.oneTimeDepreciation).toBe(0);
    expect(year.oneTimeDepreciationById).toEqual({});
    expect(calculate(switchedOff, refs).roth.totals).toEqual(calculate(base, refs).roth.totals);
    // The entries keep their own Show / Hide for when the switch goes back on.
    expect(switchedOff.oneTimeDepreciation!.every((d) => !d.hidden)).toBe(true);
  });
});

describe("taxes until the RMD age count from retirement", () => {
  const rmdAge = primaryRmdAge(SAMPLE_HOUSEHOLD)!;
  const earlyFrom = (rows: { calendarYear: number; ages: Record<string, number>; annualTax: number }[]) =>
    rows
      .filter((r) => r.calendarYear >= 2030 && r.ages.p1 < rmdAge)
      .reduce((sum, r) => sum + r.annualTax, 0);

  it("skips the years before retirement when the plan starts earlier", () => {
    const h = structuredClone(SAMPLE_HOUSEHOLD);
    h.assumptions = { ...h.assumptions, startYear: 2026 };
    const result = runScenario(h, zeros(projectionYears(h)), "baseline");
    const preRetirement = result.rows
      .filter((r) => r.calendarYear < 2030)
      .reduce((sum, r) => sum + r.annualTax, 0);
    expect(preRetirement).toBeGreaterThan(0);
    expect(result.totals.taxesEarly).toBeCloseTo(earlyFrom(result.rows), 2);
    // Lifetime taxes still count every projected year.
    const all = result.rows.reduce((sum, r) => sum + r.annualTax, 0);
    expect(result.totals.taxesTotal).toBeCloseTo(all, 2);
    expect(result.totals.taxesEarly + result.totals.taxesLate).toBeCloseTo(
      all - preRetirement,
      2,
    );
  });

  it("leaves a pre-retirement early conversion's tax out of taxes until the RMD age", () => {
    const h = structuredClone(SAMPLE_HOUSEHOLD);
    h.optimizer = {
      ...h.optimizer,
      earlyConversions: [{ year: 2028, amount: 50_000 }],
    };
    const roth = runRothScenario(h, zeros(projectionYears(h)), "roth");
    const early = roth.earlyConversions!;
    expect(early.federalTax + early.stateTax).toBeGreaterThan(0);
    expect(roth.totals.taxesEarly).toBeCloseTo(earlyFrom(roth.rows), 2);
    const shown = roth.rows.reduce((sum, r) => sum + r.annualTax, 0);
    expect(roth.totals.taxesTotal).toBeCloseTo(
      shown + early.federalTax + early.stateTax,
      2,
    );
  });
});

describe("federal brackets and standard deduction indexed for inflation", () => {
  const base = SAMPLE_HOUSEHOLD;
  const withIndexing = (taxIndexing?: number): Household => ({
    ...base,
    assumptions: { ...base.assumptions, taxIndexing },
  });
  const run = (h: Household) => projectScenario(h, zeros(projectionYears(h)));
  const mfj = FALLBACK_FEDERAL_TAX.brackets.mfj;

  it("grows 2% a year from the 2026 table by default", () => {
    const rows = run(withIndexing(undefined));
    for (const row of rows) {
      const factor = 1.02 ** (row.calendarYear - 2026);
      expect(row.deductions.standard).toBeCloseTo(32_200 * factor, 6);
      row.federalTaxByBracket.forEach((b, i) => {
        expect(b.floor).toBeCloseTo(mfj[i].floor * factor, 6);
      });
    }
    // Year over year the standard deduction moves by exactly 2%.
    expect(rows[1].deductions.standard / rows[0].deductions.standard).toBeCloseTo(1.02, 12);
  });

  it("prices each year's ordinary tax on that year's indexed brackets", () => {
    const rows = run(withIndexing(0.02));
    for (const row of rows) {
      const brackets = indexedFederalTax(FALLBACK_FEDERAL_TAX, row.calendarYear, 0.02).brackets.mfj;
      expect(row.federalOrdinaryTax).toBeCloseTo(progressiveTax(row.taxableIncome, brackets), 6);
    }
  });

  it("keeps the 2026 table flat at 0% and follows a custom rate", () => {
    const flat = run(withIndexing(0));
    for (const row of flat) {
      expect(row.deductions.standard).toBe(32_200);
      expect(row.federalTaxByBracket[3].floor).toBe(211_400);
    }
    const three = run(withIndexing(0.03));
    const factor = 1.03 ** (three[0].calendarYear - 2026);
    expect(three[0].deductions.standard).toBeCloseTo(32_200 * factor, 6);
    // Indexing only lowers tax on the same income; more indexing, less tax.
    const total = (rows: typeof flat) => rows.reduce((s, r) => s + r.federalAnnualTax, 0);
    expect(total(three)).toBeLessThan(total(run(withIndexing(0.02))));
    expect(total(run(withIndexing(0.02)))).toBeLessThan(total(flat));
  });

  it("leaves the table's own year and earlier years, and the senior deduction, unchanged", () => {
    expect(indexedFederalTax(FALLBACK_FEDERAL_TAX, 2026, 0.02)).toBe(FALLBACK_FEDERAL_TAX);
    expect(indexedFederalTax(FALLBACK_FEDERAL_TAX, 2020, 0.02)).toBe(FALLBACK_FEDERAL_TAX);
    const later = indexedFederalTax(FALLBACK_FEDERAL_TAX, 2036, 0.02);
    expect(later.seniorDeductionPerPerson).toBe(6_000);
    expect(later.seniorDeductionPhaseOut.mfj).toBe(150_000);
    expect(later.longTermCapitalGains.mfj[1].floor).toBeCloseTo(98_900 * 1.02 ** 10, 6);
    expect(later.brackets.single.map((b) => b.rate)).toEqual(
      FALLBACK_FEDERAL_TAX.brackets.single.map((b) => b.rate),
    );
  });

  it("taxes the tax-deferred balance left on that year's return, on top of its other income", () => {
    // Single, 60 in 2030, a $40k fully taxable pension and $200k left in an
    // IRA that doesn't grow. Cashing the IRA out stacks it on the pension,
    // after the year's deductions, on that year's indexed brackets.
    const h: Household = {
      filingStatus: "single",
      residenceState: "FL",
      people: [{ id: "p1", name: "Pat", birthYear: 1970, retirementYear: 2030 }],
      accounts: [
        {
          id: "ira",
          label: "IRA",
          ownerId: "p1",
          kind: "retirementTaxable",
          retirementType: "ira",
          balance: 200_000,
          growthRate: 0,
        },
      ],
      incomes: [
        {
          id: "pension",
          label: "Pension",
          ownerId: "p1",
          kind: "pension",
          monthlyAmount: 40_000 / 12,
          growthRate: 0,
          taxability: "full",
          startYear: 2030,
        },
      ],
      realEstate: [],
      expenses: [],
      assumptions: { expenseGrowth: 0, finalAge: 62, startYear: 2030, taxIndexing: 0.02 },
      optimizer: { strategy: "manual", manualSchedule: [] },
    };
    const rows = run(h);
    for (const row of rows) {
      const single = indexedFederalTax(FALLBACK_FEDERAL_TAX, row.calendarYear, 0.02).brackets.single;
      const deduction = row.deductions.total;
      const stacked =
        progressiveTax(40_000 + 200_000 - deduction, single) -
        progressiveTax(40_000 - deduction, single);
      expect(row.retirementTotal).toBeCloseTo(200_000, 6);
      expect(row.liquidationTax).toBeCloseTo(stacked, 4);
      expect(afterTaxAssets(row)).toBeCloseTo(200_000 - stacked, 4);
      // More than the same $200k taxed alone from $0: the pension already
      // used the deduction and the low brackets.
      expect(row.liquidationTax).toBeGreaterThan(progressiveTax(200_000 - deduction, single));
    }
  });
});

describe("extra standard deduction at 65", () => {
  it("adds the joint amount for each spouse 65 or older, indexed like the rest", () => {
    // David (1965) is 65 in 2030; Batsheva (1967) is 65 in 2032.
    const h = SAMPLE_HOUSEHOLD;
    const rows = projectScenario(h, zeros(projectionYears(h)));
    const at = (year: number) => rows.find((r) => r.calendarYear === year)!;
    const factor = (year: number) => 1.02 ** (year - 2026);
    expect(at(2030).deductions.additional).toBeCloseTo(1_650 * factor(2030), 6);
    expect(at(2031).deductions.additional).toBeCloseTo(1_650 * factor(2031), 6);
    expect(at(2032).deductions.additional).toBeCloseTo(2 * 1_650 * factor(2032), 6);
    const row = at(2032);
    expect(row.deductions.total).toBeCloseTo(
      row.deductions.standard +
        row.deductions.additional +
        row.deductions.senior +
        row.deductions.depreciation +
        row.deductions.oneTimeDepreciation,
      6,
    );
  });

  it("uses the single amount for a single filer, and nothing before 65", () => {
    const h: Household = {
      filingStatus: "single",
      residenceState: "FL",
      people: [{ id: "p1", name: "Sam", birthYear: 1962, retirementYear: 2026 }],
      accounts: [],
      incomes: [],
      realEstate: [],
      expenses: [],
      assumptions: { expenseGrowth: 0, finalAge: 66, taxIndexing: 0 },
      optimizer: { strategy: "manual" },
    };
    const rows = projectScenario(h, zeros(projectionYears(h)));
    expect(rows.map((r) => r.calendarYear)).toEqual([2026, 2027, 2028]);
    expect(rows[0].deductions.additional).toBe(0); // 64
    expect(rows[1].deductions.additional).toBe(2_050); // 65
    expect(rows[1].deductions.standard).toBe(16_100);
  });
});

describe("senior deduction phase-out", () => {
  const plan = (
    filingStatus: Household["filingStatus"],
    pension: number,
    extra: Partial<Household> = {},
  ): Household => ({
    filingStatus,
    residenceState: "FL",
    people: [
      { id: "p1", name: "Sam", birthYear: 1960, retirementYear: 2026 },
      ...(filingStatus === "mfj"
        ? [{ id: "p2", name: "Alex", birthYear: 1960, retirementYear: 2026 }]
        : []),
    ],
    accounts: [],
    incomes: [
      {
        id: "pension",
        label: "Pension",
        ownerId: "p1",
        kind: "pension",
        monthlyAmount: pension / 12,
        growthRate: 0,
        taxability: "full",
      },
    ],
    realEstate: [],
    expenses: [],
    assumptions: { expenseGrowth: 0, finalAge: 66 },
    optimizer: { strategy: "manual" },
    ...extra,
  });
  const senior = (h: Household) => projectScenario(h, zeros(projectionYears(h)))[0].deductions.senior;

  it("is the full $6,000 up to $75k single, then drops 6% of the excess", () => {
    expect(senior(plan("single", 70_000))).toBeCloseTo(6_000, 6);
    expect(senior(plan("single", 75_000))).toBeCloseTo(6_000, 6);
    expect(senior(plan("single", 100_000))).toBeCloseTo(6_000 - 0.06 * 25_000, 6);
    expect(senior(plan("single", 175_000))).toBe(0);
    expect(senior(plan("single", 400_000))).toBe(0);
  });

  it("gives each spouse 65+ their own $6,000, phasing out from $150k joint", () => {
    expect(senior(plan("mfj", 150_000))).toBeCloseTo(12_000, 6);
    // $200k: each $6,000 loses 6% of $50k ($3,000).
    expect(senior(plan("mfj", 200_000))).toBeCloseTo(2 * 3_000, 6);
    expect(senior(plan("mfj", 250_000))).toBe(0);
  });

  it("counts capital gains in the income that phases it out", () => {
    // $80k pension plus a $20k after-tax draw that's all gain: MAGI $100k.
    const h = plan("single", 80_000, {
      accounts: [
        {
          id: "brk",
          label: "Brokerage",
          ownerId: "p1",
          kind: "investment",
          balance: 1_000_000,
          costBasis: 0,
          growthRate: 0,
        },
      ],
    });
    h.incomes.push({
      id: "draw",
      label: "Brokerage draw",
      ownerId: "p1",
      kind: "afterTaxWithdrawal",
      monthlyAmount: 20_000 / 12,
      growthRate: 0,
      taxability: "taxFree",
      drawsFromAccountId: "brk",
    });
    const row = projectScenario(h, zeros(projectionYears(h)))[0];
    expect(row.capitalGainsIncome).toBeCloseTo(20_000, 6);
    expect(row.deductions.senior).toBeCloseTo(6_000 - 0.06 * 25_000, 6);
  });
});

describe("leftover money", () => {
  /** $5,000 a month of pension against $2,000 of expenses, nothing invested. */
  function saver(leftoverInvestment?: Household["assumptions"]["leftoverInvestment"]): Household {
    return {
      filingStatus: "single",
      residenceState: "FL",
      people: [{ id: "p1", name: "Pat", birthYear: 1960, retirementYear: 2026 }],
      accounts: [],
      incomes: [
        {
          id: "pen",
          label: "Pension",
          ownerId: "p1",
          kind: "pension",
          monthlyAmount: 5_000,
          growthRate: 0,
          taxability: "full",
        },
      ],
      realEstate: [],
      expenses: [{ id: "exp", label: "Living", amount: 2_000, frequency: "monthly", growthRate: 0 }],
      assumptions: { expenseGrowth: 0, finalAge: 70, leftoverInvestment },
      optimizer: { strategy: "manual", manualSchedule: [] },
    };
  }

  it("taxes the S&P 500's dividends each year at the qualified rate", () => {
    // $15,000 a month of pension: the dividends land in the 15% band, under
    // the 3.8% surtax's $200k.
    const rich = (choice?: Household["assumptions"]["leftoverInvestment"]): Household => {
      const h = saver(choice);
      return { ...h, incomes: [{ ...h.incomes[0], monthlyAmount: 15_000 }] };
    };
    const rows = projectScenario(rich("sp500"), zeros(projectionYears(rich())));
    const plain = projectScenario(rich(), zeros(projectionYears(rich())));
    const dividends = rows[1].qualifiedDividends;
    expect(dividends).toBeCloseTo(rows[0].balances.__leftover__ * 0.02, 2);
    expect(rows[1].netInvestmentIncomeTax).toBe(0);
    expect(rows[1].federalAnnualTax - plain[1].federalAnnualTax).toBeCloseTo(dividends * 0.15, 2);
  });

  it("starts saving at retirement when the plan asks", () => {
    // Plan starts in 2026, Pat retires in 2028: working years aren't saved.
    const early = (leftoverStart?: "planStart" | "retirement"): Household => {
      const h = saver("moneyMarket");
      return {
        ...h,
        people: [{ ...h.people[0], retirementYear: 2028 }],
        assumptions: { ...h.assumptions, startYear: 2026, leftoverStart },
      };
    };
    const years = zeros(projectionYears(early()));
    const fromStart = projectScenario(early(), years);
    const fromRetirement = projectScenario(early("retirement"), years);
    expect(fromStart[0].balances.__leftover__).toBeGreaterThan(0);
    expect(fromRetirement[0].balances.__leftover__).toBe(0);
    expect(fromRetirement[1].balances.__leftover__).toBe(0);
    // 2028 (year 2) saves that year's surplus: no interest taxed yet, so a
    // little more than the plan-start run's new money that year.
    const added = fromStart[2].balances.__leftover__ - fromStart[1].balances.__leftover__ * 1.033;
    expect(fromRetirement[2].balances.__leftover__).toBeGreaterThan(added);
    expect(fromRetirement[2].balances.__leftover__).toBeLessThan(36_000);
    expect(projectScenario(early("planStart"), years)).toEqual(fromStart);
  });

  it("pays a withdrawal income out of the leftover money", () => {
    const drawing = (choice: Household["assumptions"]["leftoverInvestment"]): Household => {
      const h = saver(choice);
      return {
        ...h,
        incomes: [
          ...h.incomes,
          {
            id: "wd",
            label: "From savings",
            ownerId: "p1",
            kind: "afterTaxWithdrawal",
            monthlyAmount: 1_000,
            growthRate: 0,
            taxability: "full",
            drawsFromAccountId: "__leftover__",
          },
        ],
      };
    };
    const years = zeros(projectionYears(saver()));
    // Year 0 has nothing saved yet; from year 1 the draw is paid.
    const mm = projectScenario(drawing("moneyMarket"), years);
    const mmPlain = projectScenario(saver("moneyMarket"), years);
    expect(mm[0].incomeMonthly.wd ?? 0).toBe(0);
    expect(mm[1].incomeMonthly.wd).toBeCloseTo(1_000, 6);
    // Money market draws are basis (interest was taxed as earned), and what
    // isn't spent is saved again at year end: same balance, same tax.
    expect(mm[1].balances.__leftover__).toBeCloseTo(mmPlain[1].balances.__leftover__, 6);
    expect(mm[1].federalAnnualTax).toBeCloseTo(mmPlain[1].federalAnnualTax, 6);
    // From the S&P 500 a draw sells shares and realizes part of the gain.
    const sp = projectScenario(drawing("sp500"), years);
    expect(sp[1].incomeMonthly.wd).toBeCloseTo(1_000, 6);
    expect(sp[2].capitalGainsIncome).toBeGreaterThan(sp[2].qualifiedDividends);
  });

  it("offers the leftover money as an after-tax withdrawal source only when saved", () => {
    const ids = (h: Household, kind: IncomeSource["kind"]) =>
      withdrawalSources(h, kind).map((s) => s.id);
    expect(ids(saver("moneyMarket"), "afterTaxWithdrawal")).toEqual(["__leftover__"]);
    expect(ids(saver(), "afterTaxWithdrawal")).toEqual([]);
    expect(ids(saver("sp500"), "retirementDraw")).toEqual([]);
  });

  it("is left out of the assets unless the plan invests it", () => {
    const h = saver();
    const rows = projectScenario(h, zeros(projectionYears(h)));
    expect(rows[0].surplus).toBeGreaterThan(0);
    expect(rows[0].balances).not.toHaveProperty("__leftover__");
    expect(rows.every((r) => r.afterTaxTotal === 0)).toBe(true);
    // Not invested, picked explicitly, is the same as no choice.
    expect(projectScenario(saver("none"), zeros(projectionYears(h)))).toEqual(rows);
  });

  it("saves each year's surplus in the S&P 500 at 8%, untaxed until death", () => {
    const h = saver("sp500");
    const rows = projectScenario(h, zeros(projectionYears(h)));
    const first = rows[0].surplus * 12;
    expect(rows[0].balances.__leftover__).toBeCloseTo(first, 2);
    expect(rows[1].balances.__leftover__).toBeCloseTo(first * 1.08 + rows[1].surplus * 12, 2);
    expect(rows[1].afterTaxTotal).toBeCloseTo(rows[1].balances.__leftover__, 2);
    // Part of the 8% is paid as 2% dividends on January's balance, taxed
    // (here at the 0% qualified rate) and added to basis.
    expect(rows[0].qualifiedDividends).toBe(0);
    expect(rows[1].qualifiedDividends).toBeCloseTo(first * 0.02, 2);
    expect(rows[1].capitalGainsIncome).toBeCloseTo(rows[1].qualifiedDividends, 6);
    expect(rows[1].costBasisById.__leftover__).toBeCloseTo(
      first + rows[1].qualifiedDividends + rows[1].surplus * 12,
      2,
    );
    // The rest of the growth is unrealized: at the 0% rate year 1's tax
    // matches the plan that doesn't invest.
    const plain = projectScenario(saver(), zeros(projectionYears(h)));
    expect(rows[1].federalAnnualTax).toBeCloseTo(plain[1].federalAnnualTax, 2);
    // The estate counts it at full value (step-up at death).
    expect(afterTaxAssets(rows[1]) - afterTaxAssets(plain[1])).toBeCloseTo(
      rows[1].balances.__leftover__,
      2,
    );
  });

  it("taxes money market interest at 3.3% every year as investment income", () => {
    const h = saver("moneyMarket");
    const rows = projectScenario(h, zeros(projectionYears(h)));
    const plain = projectScenario(saver(), zeros(projectionYears(h)));
    const interest = rows[0].balances.__leftover__ * 0.033;
    expect(rows[1].grossTaxableIncome - plain[1].grossTaxableIncome).toBeCloseTo(interest, 2);
    expect(rows[1].netInvestmentIncome).toBeCloseTo(interest, 2);
    // The tax on it comes out of that year's leftover money.
    expect(rows[1].surplus).toBeLessThan(plain[1].surplus);
    expect(rows[1].balances.__leftover__).toBeCloseTo(
      rows[0].balances.__leftover__ * 1.033 + rows[1].surplus * 12,
      2,
    );
  });

  /** The saver, with $4,000 a month more spending from 2030: short years. */
  function shortFrom2030(choice: "sp500" | "moneyMarket"): Household {
    const h = saver(choice);
    h.expenses.push({ id: "big", label: "Care", amount: 4_000, frequency: "monthly", growthRate: 0, startYear: 2030 });
    return h;
  }

  it("covers a short year from the S&P 500 savings, taxing the gain sold", () => {
    const h = shortFrom2030("sp500");
    const rows = projectScenario(h, zeros(projectionYears(h)));
    const i = rows.findIndex((r) => r.calendarYear === 2030);
    const take = rows[i].incomeMonthly["topup:__leftover__"] * 12;
    expect(take).toBeGreaterThan(12_000);
    // The draw covers the gap, the tax on its gain included.
    expect(rows[i].surplus).toBeCloseTo(0, 2);
    expect(rows[i].capitalGainsIncome).toBeGreaterThan(0);
    expect(rows[i].balances.__leftover__).toBeCloseTo(rows[i - 1].balances.__leftover__ * 1.08 - take, 2);
  });

  it("covers a short year from the money market without taxing its interest again", () => {
    const h = shortFrom2030("moneyMarket");
    const rows = projectScenario(h, zeros(projectionYears(h)));
    const i = rows.findIndex((r) => r.calendarYear === 2030);
    expect(rows[i].incomeMonthly["topup:__leftover__"]).toBeGreaterThan(0);
    expect(rows[i].surplus).toBeCloseTo(0, 2);
    expect(rows[i].capitalGainsIncome).toBeCloseTo(0, 2);
  });

  it("stays short once the savings run out", () => {
    // $10,000 a month of spending against a $5,000 pension.
    const h = shortFrom2030("sp500");
    h.expenses.push({ id: "more", label: "More care", amount: 4_000, frequency: "monthly", growthRate: 0, startYear: 2030 });
    h.assumptions.finalAge = 85;
    const rows = projectScenario(h, zeros(projectionYears(h)));
    const last = rows[rows.length - 1];
    expect(last.balances.__leftover__).toBeCloseTo(0, 2);
    expect(last.surplus).toBeLessThan(0);
  });
});
