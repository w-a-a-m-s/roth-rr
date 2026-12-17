import { describe, expect, it } from "vitest";
import { indexedFederalTax } from "@/lib/engine/taxIndexing";
import type { Household } from "@/lib/domain/types";
import { buildConversionSchedule } from "@/lib/optimizer";
import { FALLBACK_FEDERAL_TAX } from "@/lib/config/federalTax";
import { FALLBACK_MEDICARE_PART_B } from "@/lib/config/medicare";
import { forFiling } from "@/lib/config/filingStatus";
import { projectScenario } from "@/lib/engine/project";
import { runRothScenario } from "@/lib/engine/runScenario";
import { evenSchedule } from "@/lib/optimizer/strategies/even";
import {
  bracketFillCeiling,
  fillBracketSchedule,
} from "@/lib/optimizer/strategies/fillBracket";
import { immediateSchedule } from "@/lib/optimizer/strategies/immediate";
import {
  IRMAA_SAFETY_MARGIN,
  irmaaHeadroom,
  irmaaSchedule,
} from "@/lib/optimizer/strategies/irmaa";
import { depleteByRmdSchedule } from "@/lib/optimizer/strategies/depleteByRmd";
import {
  conversionYears,
  convertibleTotal,
  padToProjection,
  roundCents,
  spreadConversionEvenly,
} from "@/lib/optimizer/util";

function householdWithConvertible(balance: number): Household {
  return {
    filingStatus: "single",
    residenceState: "FL",
    people: [
      {
        id: "p1",
        name: "Pat",
        birthYear: 1960,
        retirementYear: 2026,
      },
    ],
    accounts: [
      {
        id: "ret",
        label: "IRA",
        ownerId: "p1",
        kind: "retirementTaxable",
        balance,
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
    optimizer: { strategy: "even" },
  };
}

describe("evenSchedule", () => {
  it("converts one level amount that empties the IRA by the window's end", () => {
    // No growth: $100k over the window's 9 years is $11,111.11 a year.
    const h = householdWithConvertible(100_000);
    const years = conversionYears(h);
    const schedule = evenSchedule(h);
    for (const amount of schedule.slice(0, years)) expect(amount).toBeCloseTo(100_000 / years, 1);
    expect(schedule.slice(years).every((v) => v === 0)).toBe(true);
    // With growth the level amount is higher, and still empties it on time.
    h.accounts[0].growthRate = 0.05;
    const grown = evenSchedule(h);
    const level = grown[0];
    expect(level).toBeGreaterThan(100_000 / years);
    for (const amount of grown.slice(0, years)) expect(amount).toBe(level);
    const rows = projectScenario(h, grown);
    expect(rows[years - 1].retirementTotal).toBeLessThan(1.01);
    expect(rows[years - 2].retirementTotal).toBeGreaterThan(level / 2);
  });

  it("honors convertAmount when set", () => {
    const h = householdWithConvertible(100_000);
    h.optimizer.convertAmount = 45_000;
    const years = conversionYears(h);
    expect(evenSchedule(h).slice(0, years)).toEqual(
      spreadConversionEvenly(45_000, years, 100_000),
    );
  });
});

describe("immediateSchedule", () => {
  it("puts the target in year 1 and zeros after", () => {
    const h = householdWithConvertible(100_000);
    const schedule = immediateSchedule(h);
    expect(schedule[0]).toBe(100_000);
    expect(schedule.slice(1).every((v) => v === 0)).toBe(true);
    expect(schedule.length).toBeGreaterThan(1);
  });
});

describe("fillBracketSchedule", () => {
  /** Each conversion year's taxable income and its 22% ceiling, with the schedule. */
  function filledYears(h: Household, rate = 0.22) {
    const schedule = fillBracketSchedule(h);
    const rows = projectScenario(h, schedule);
    return rows.slice(0, conversionYears(h)).map((row) => {
      // Each year's own brackets, indexed 2% a year from the 2026 table.
      const brackets = forFiling(
        indexedFederalTax(FALLBACK_FEDERAL_TAX, row.calendarYear, 0.02).brackets,
        "single",
        "federal brackets",
      );
      return {
        conversion: row.conversion,
        taxableIncome: row.taxableIncome,
        topRate: row.federalTaxByBracket.filter((b) => b.tax > 0).at(-1)?.rate,
        ceiling: bracketFillCeiling(brackets, rate),
      };
    });
  }

  it("fills each year up to the next bracket floor, past unused deductions", () => {
    const h = householdWithConvertible(2_000_000);
    h.optimizer.strategy = "fillBracket";
    h.optimizer.targetBracketRate = 0.22;
    for (const year of filledYears(h)) {
      expect(year.taxableIncome).toBeLessThan(year.ceiling);
      expect(year.taxableIncome).toBeGreaterThan(year.ceiling - 1);
      // With no other income the deductions take the first dollars, so the
      // conversion is more than the bracket's floor.
      expect(year.conversion).toBeGreaterThan(year.ceiling);
    }
  });

  it("never spills into the next bracket when the conversion phases out the senior deduction", () => {
    const h = householdWithConvertible(2_000_000);
    h.optimizer.strategy = "fillBracket";
    h.optimizer.targetBracketRate = 0.22;
    // $30k of pension: the no-conversion MAGI keeps the full $6,000 senior
    // deduction, and the conversion takes MAGI well past its phase-out.
    h.incomes = [
      {
        id: "pen",
        label: "Pension",
        ownerId: "p1",
        kind: "pension",
        monthlyAmount: 2_500,
        growthRate: 0,
        taxability: "full",
      },
    ];
    const zeros = projectScenario(h, padToProjection(h, []));
    expect(zeros[0].deductions.senior).toBe(6_000);
    for (const year of filledYears(h)) {
      expect(year.topRate).toBe(0.22);
      expect(year.taxableIncome).toBeLessThan(year.ceiling);
      expect(year.taxableIncome).toBeGreaterThan(year.ceiling - 1);
    }
  });

  for (const rate of [0.32, 0.35] as const) {
    it(`fills up to the top of the ${rate * 100}% bracket over a pension and Social Security`, () => {
      const h = householdWithConvertible(5_000_000);
      h.optimizer.strategy = "fillBracket";
      h.optimizer.targetBracketRate = rate;
      h.incomes = [
        {
          id: "pen",
          label: "Pension",
          ownerId: "p1",
          kind: "pension",
          monthlyAmount: 10_200,
          growthRate: 0,
          taxability: "full",
        },
        {
          id: "ss",
          label: "Social Security",
          ownerId: "p1",
          kind: "socialSecurity",
          monthlyAmount: 3_950,
          growthRate: 0,
          taxability: "full",
        },
      ];
      for (const year of filledYears(h, rate)) {
        expect(year.topRate).toBe(rate);
        expect(year.taxableIncome).toBeLessThan(year.ceiling);
        expect(year.taxableIncome).toBeGreaterThan(year.ceiling - 1);
      }
    });
  }

  it("converts nothing when income already exceeds the target bracket", () => {
    const h = householdWithConvertible(100_000);
    h.optimizer.strategy = "fillBracket";
    h.optimizer.targetBracketRate = 0.12;
    h.incomes = [
      {
        id: "pen",
        label: "Pension",
        ownerId: "p1",
        kind: "pension",
        monthlyAmount: 20_000,
        growthRate: 0,
        taxability: "full",
      },
    ];
    const schedule = fillBracketSchedule(h);
    expect(schedule.every((v) => v === 0)).toBe(true);
  });
});

describe("irmaaSchedule", () => {
  it("lands each year $1,000 under the next IRMAA MAGI floor", () => {
    const h = householdWithConvertible(400_000);
    h.optimizer.strategy = "irmaa";
    const zeros = padToProjection(h, []);
    const base = projectScenario(h, zeros);
    const tiers = forFiling(
      FALLBACK_MEDICARE_PART_B.tiers,
      "single",
      "medicare IRMAA tiers",
    );
    const years = conversionYears(h);
    const schedule = irmaaSchedule(h);
    const rows = projectScenario(h, schedule);
    for (let i = 0; i < years; i++) {
      const baseMagi = base[i].grossTaxableIncome + base[i].capitalGainsIncome;
      const room = irmaaHeadroom(baseMagi, tiers);
      if (!Number.isFinite(room)) continue;
      const ceiling = baseMagi + room - IRMAA_SAFETY_MARGIN;
      const magi = rows[i].grossTaxableIncome + rows[i].capitalGainsIncome;
      expect(magi).toBeLessThanOrEqual(ceiling);
      // Filled to the ceiling unless the accounts ran dry.
      if (rows[i].conversion >= schedule[i] - 0.005 && schedule[i] > 0) {
        expect(magi).toBeGreaterThan(ceiling - 1);
      }
    }
  });

  it("counts the Social Security a conversion makes taxable", () => {
    // Social Security alone: none of it is taxable, so the room with no
    // conversion is the whole floor. Each converted dollar also makes up to
    // 85 cents of benefits taxable, so converting that room would overshoot.
    const h = householdWithConvertible(400_000);
    h.optimizer.strategy = "irmaa";
    h.incomes = [
      {
        id: "ss",
        label: "Social Security",
        ownerId: h.people[0].id,
        kind: "socialSecurity",
        monthlyAmount: 3000,
        growthRate: 0,
        taxability: "full",
      },
    ];
    const base = projectScenario(h, padToProjection(h, []));
    const schedule = irmaaSchedule(h);
    const rows = projectScenario(h, schedule);
    const tiers = forFiling(FALLBACK_MEDICARE_PART_B.tiers, "single", "medicare IRMAA tiers");
    const baseMagi = base[0].grossTaxableIncome + base[0].capitalGainsIncome;
    const ceiling = baseMagi + irmaaHeadroom(baseMagi, tiers) - IRMAA_SAFETY_MARGIN;
    const magi = rows[0].grossTaxableIncome + rows[0].capitalGainsIncome;
    expect(rows[0].socialSecurityTaxable).toBeGreaterThan(base[0].socialSecurityTaxable);
    expect(magi).toBeLessThanOrEqual(ceiling);
    expect(magi).toBeGreaterThan(ceiling - 1);
    // Converted less than the room measured with no conversion.
    expect(schedule[0]).toBeLessThan(ceiling - baseMagi);
  });

  it("reports infinite headroom in the top IRMAA tier", () => {
    const tiers = forFiling(
      FALLBACK_MEDICARE_PART_B.tiers,
      "single",
      "medicare IRMAA tiers",
    );
    expect(irmaaHeadroom(1_000_000, tiers)).toBe(Number.POSITIVE_INFINITY);
  });
});

describe("depleteByRmdSchedule", () => {
  it("matches even dollars when growth is zero", () => {
    const h = householdWithConvertible(90_000);
    const years = conversionYears(h);
    const even = evenSchedule(h).slice(0, years);
    const deplete = depleteByRmdSchedule(h).slice(0, years);
    deplete.forEach((amount, i) => expect(amount).toBeCloseTo(even[i], 1));
  });

  it("converts remaining over years left after growth", () => {
    const h = householdWithConvertible(100_000);
    h.accounts[0].growthRate = 0.05;
    const schedule = depleteByRmdSchedule(h);
    const years = conversionYears(h);
    expect(schedule[0]).toBe(roundCents((100_000 * 1.05) / years));
    expect(schedule.slice(0, years).every((v) => v > 0)).toBe(true);
  });
});

describe("years before retirement are manual only", () => {
  // Projection starts two years before the only person retires.
  const early: Household = {
    filingStatus: "single",
    residenceState: "FL",
    people: [{ id: "p", name: "P", birthYear: 1968, retirementYear: 2030 }],
    accounts: [
      { id: "ira", label: "IRA", ownerId: "p", kind: "retirementTaxable", balance: 800_000, growthRate: 0.05 },
      { id: "roth", label: "Roth", ownerId: "p", kind: "rothTaxFree", balance: 0, growthRate: 0.05 },
    ],
    incomes: [
      { id: "sal", label: "Salary", ownerId: "p", kind: "salary", monthlyAmount: 6000, growthRate: 0, taxability: "full", endYear: 2029 },
    ],
    realEstate: [],
    expenses: [],
    assumptions: { expenseGrowth: 0.02, finalAge: 90, startYear: 2028 },
    optimizer: { strategy: "even" },
  } as Household;

  it("no strategy converts before the first retirement year", () => {
    const strategies = [
      "even",
      "immediate",
      "fillBracket",
      "irmaa",
      "depleteByRmd",
      "minTax",
    ] as const;
    for (const strategy of strategies) {
      const h = { ...early, optimizer: { strategy, targetBracketRate: 0.24 as const } };
      const schedule = buildConversionSchedule(h);
      expect(schedule.slice(0, 2), strategy).toEqual([0, 0]);
      expect(schedule.slice(2).some((v) => v > 0), strategy).toBe(true);
    }
  });

  it("the default even split starts at retirement", () => {
    const h: Household = { ...early, optimizer: { strategy: "manual" } };
    const schedule = buildConversionSchedule(h);
    expect(schedule.slice(0, 2)).toEqual([0, 0]);
    expect(schedule[2]).toBeGreaterThan(0);
  });

  it("a manual schedule keeps what the user typed before retirement", () => {
    const h: Household = {
      ...early,
      optimizer: { strategy: "manual", manualSchedule: [10_000, 20_000, 30_000] },
    };
    expect(buildConversionSchedule(h).slice(0, 3)).toEqual([10_000, 20_000, 30_000]);
  });
});

describe("typed pre-retirement conversions over the convertible total", () => {
  const early: Household = {
    filingStatus: "single",
    residenceState: "FL",
    people: [{ id: "p", name: "P", birthYear: 1968, retirementYear: 2030 }],
    accounts: [
      { id: "ira", label: "IRA", ownerId: "p", kind: "retirementTaxable", balance: 800_000, growthRate: 0.05 },
      { id: "roth", label: "Roth", ownerId: "p", kind: "rothTaxFree", balance: 0, growthRate: 0.05 },
    ],
    incomes: [],
    realEstate: [],
    expenses: [],
    // The plan starts in 2028; the strategy starts at retirement (2030).
    assumptions: { expenseGrowth: 0.02, finalAge: 90, startYear: 2028 },
    optimizer: { strategy: "even" },
  } as Household;
  const typed = [
    { year: 2027, amount: 300_000 },
    { year: 2028, amount: 200_000 },
  ];

  for (const strategy of ["even", "fillBracket", "irmaa", "depleteByRmd", "immediate"] as const) {
    it(`${strategy}: keeps the typed years and trims from the latest year`, () => {
      const plain: Household = {
        ...early,
        optimizer: { strategy, targetBracketRate: 0.24 },
      };
      const withTyped: Household = {
        ...plain,
        optimizer: { ...plain.optimizer, earlyConversions: typed },
      };
      const before = buildConversionSchedule(plain);
      const after = buildConversionSchedule(withTyped);
      // 2028 is index 0 of the plan; 2027 is before the plan starts.
      expect(after[0]).toBe(200_000);
      expect(after[1]).toBe(0);
      const convertible = convertibleTotal(withTyped);
      const total = 300_000 + after.reduce((sum, v) => sum + v, 0);
      expect(total).toBeLessThanOrEqual(convertible + 0.01);
      // Never above the strategy's own amount for a year (its limit).
      for (let i = 2; i < after.length; i++) {
        expect(after[i]).toBeLessThanOrEqual(before[i] + 0.001);
      }
      // Trimmed from the end: once a year is cut, every later year is 0.
      const firstCut = after.findIndex((v, i) => i >= 2 && v < before[i] - 0.001);
      if (firstCut >= 0) {
        expect(after.slice(firstCut + 1).every((v) => v === 0)).toBe(true);
      }
      // Even converts everything, so it must be trimmed: it schedules only
      // what the IRA still holds and empties it.
      if (strategy === "even") {
        expect(firstCut).toBeGreaterThanOrEqual(2);
        const rows = runRothScenario(withTyped, after, "Roth").rows;
        const converted = rows.reduce((sum, row) => sum + row.conversion, 0);
        expect(total).toBeCloseTo(300_000 + converted, 1);
        expect(rows[rows.length - 1].balances.ira).toBeLessThan(0.01);
      }
    });
  }

  it("leaves a manual schedule and over-convertible plans as entered", () => {
    const manual: Household = {
      ...early,
      optimizer: { strategy: "manual", manualSchedule: [0, 0, 900_000], earlyConversions: typed },
    };
    expect(buildConversionSchedule(manual).slice(0, 3)).toEqual([200_000, 0, 900_000]);
    const over: Household = {
      ...early,
      optimizer: { strategy: "even", allowOverConvertible: true, earlyConversions: typed },
    };
    const plainOver = buildConversionSchedule({ ...over, optimizer: { strategy: "even", allowOverConvertible: true } });
    expect(buildConversionSchedule(over).slice(2)).toEqual(plainOver.slice(2));
  });
});

describe("buildConversionSchedule fits each year to the balance left", () => {
  // A couple with a pension and Social Security and about $570k to convert:
  // filling the 22% bracket asks for about $200k a year, so the accounts
  // run dry in a few years. The later years used to keep their targets and
  // the scheduled total read about $2.6 million.
  const couple = {
    filingStatus: "mfj",
    residenceState: "FL",
    people: [
      { id: "a", name: "A", birthYear: 1964, retirementYear: 2033 },
      { id: "b", name: "B", birthYear: 1970, retirementYear: 2033 },
    ],
    accounts: [
      {
        id: "drop",
        label: "",
        ownerId: "b",
        kind: "retirementTaxable",
        balance: 457_721,
        growthRate: 0.06,
        retirementType: "drop",
        deposits: [],
      },
      {
        id: "403b",
        label: "403(b)",
        ownerId: "b",
        kind: "retirementTaxable",
        balance: 112_182,
        growthRate: 0.06,
        retirementType: "403b",
        deposits: [
          { id: "d", label: "", amount: 500, frequency: "monthly", startYear: 2026, endYear: 2033 },
        ],
      },
    ],
    incomes: [
      { id: "pen", label: "Pension", ownerId: "b", kind: "pension", monthlyAmount: 4_471, growthRate: 0.02, taxability: "full" },
      { id: "ssb", label: "SS B", ownerId: "b", kind: "socialSecurity", monthlyAmount: 2_500, growthRate: 0.02, taxability: "full", startYear: 2033 },
      { id: "ssa", label: "SS A", ownerId: "a", kind: "socialSecurity", monthlyAmount: 2_500, growthRate: 0.02, taxability: "full" },
    ],
    realEstate: [],
    expenses: [{ id: "e", label: "All", amount: 2_500, frequency: "monthly", growthRate: 0.02 }],
    assumptions: { expenseGrowth: 0.02, finalAge: 90 },
    optimizer: { strategy: "fillBracket", targetBracketRate: 0.22, allowOverConvertible: false },
  } as unknown as Household;

  for (const strategy of ["fillBracket", "irmaa", "immediate", "minTax", "even", "depleteByRmd"] as const) {
    it(`${strategy}: schedules only what the projection converts`, () => {
      const h: Household = { ...couple, optimizer: { ...couple.optimizer, strategy } };
      const schedule = buildConversionSchedule(h);
      const rows = projectScenario(h, schedule);
      rows.forEach((row, i) => {
        expect(schedule[i]).toBeCloseTo(row.conversion, 1);
      });
      const total = schedule.reduce((sum, v) => sum + v, 0);
      expect(total).toBeLessThanOrEqual(convertibleTotal(h) + 0.01);
    });
  }

  it("fillBracket stops once the accounts are empty", () => {
    const schedule = buildConversionSchedule(couple);
    const total = schedule.reduce((sum, v) => sum + v, 0);
    expect(total).toBeLessThan(800_000);
    const lastConversion = schedule.findLastIndex((v) => v > 0);
    expect(schedule.slice(lastConversion + 1).every((v) => v === 0)).toBe(true);
    expect(lastConversion).toBeLessThan(5);
  });

  it("leaves an over-convertible plan as the strategy set it", () => {
    const h: Household = {
      ...couple,
      optimizer: { ...couple.optimizer, allowOverConvertible: true },
    };
    const total = buildConversionSchedule(h).reduce((sum, v) => sum + v, 0);
    expect(total).toBeGreaterThan(2_000_000);
  });
});
