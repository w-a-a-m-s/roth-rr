import { describe, it, expect } from "vitest";
import type {
  Account,
  Deposit,
  Expense,
  Household,
  IncomeSource,
  RealEstate,
} from "@/lib/domain/types";
import { migrateHousehold } from "@/store/useScenario";
import { taxIndexingRate } from "@/lib/engine/taxIndexing";
import { propertyLandShare, propertyPurchaseMonth } from "@/lib/domain/household";

function account(partial: Partial<Account> & Pick<Account, "id" | "kind">): Account {
  return {
    label: partial.id,
    ownerId: "p1",
    balance: 100000,
    growthRate: 0.05,
    ...partial,
  };
}

function income(
  partial: Partial<IncomeSource> & Pick<IncomeSource, "id" | "kind">,
): IncomeSource {
  return {
    label: partial.id,
    ownerId: "p1",
    monthlyAmount: 1000,
    growthRate: 0,
    taxability: "full",
    ...partial,
  };
}

function household(accounts: Account[], incomes: IncomeSource[]): Household {
  return {
    filingStatus: "single",
    people: [{ id: "p1", name: "P", birthYear: 1960, retirementYear: 2026 }],
    accounts,
    incomes,
    realEstate: [],
    expenses: [],
    assumptions: { expenseGrowth: 0.02, finalAge: 85 },
    optimizer: { strategy: "manual" },
  };
}

describe("migrateHousehold: strip legacy RMD assumptions", () => {
  it("removes rmdAge from assumptions", () => {
    const h = household([], []);
    (h.assumptions as { rmdAge?: number }).rmdAge = 73;
    const out = migrateHousehold(h);
    expect(out.assumptions).not.toHaveProperty("rmdAge");
    expect(out.assumptions.finalAge).toBe(85);
  });

  it("removes rmdRate now that the IRS table sets the amount", () => {
    const h = household([], []);
    (h.assumptions as { rmdRate?: number }).rmdRate = 0.05;
    const out = migrateHousehold(h);
    expect(out.assumptions).not.toHaveProperty("rmdRate");
    expect(out.assumptions.expenseGrowth).toBe(0.02);
    expect(out.assumptions.finalAge).toBe(85);
  });

  it("is idempotent on a plan that never had either field", () => {
    const out = migrateHousehold(migrateHousehold(household([], [])));
    expect(out.assumptions).not.toHaveProperty("rmdAge");
    expect(out.assumptions).not.toHaveProperty("rmdRate");
    expect(out.assumptions.finalAge).toBe(85);
  });
});

describe("migrateHousehold: tax indexing", () => {
  it("leaves an old plan without it on the 2% default", () => {
    const out = migrateHousehold(household([], []));
    expect(out.assumptions).not.toHaveProperty("taxIndexing");
    expect(taxIndexingRate(out)).toBe(0.02);
  });

  it("keeps a rate the plan set, including 0", () => {
    const h = household([], []);
    h.assumptions.taxIndexing = 0;
    expect(migrateHousehold(h).assumptions.taxIndexing).toBe(0);
    h.assumptions.taxIndexing = 0.03;
    expect(migrateHousehold(h).assumptions.taxIndexing).toBe(0.03);
  });

  it("drops a value that isn't a usable rate", () => {
    for (const bad of [Number.NaN, -0.01, "2%" as unknown as number]) {
      const h = household([], []);
      h.assumptions.taxIndexing = bad;
      const out = migrateHousehold(h);
      expect(out.assumptions).not.toHaveProperty("taxIndexing");
      expect(taxIndexingRate(out)).toBe(0.02);
    }
  });
});

describe("migrateHousehold: depreciation land share and month", () => {
  const property = (over: Partial<RealEstate>): RealEstate => ({
    id: "re",
    label: "Rental",
    purchaseYear: 2015,
    purchasePrice: 250_000,
    marketValue: 500_000,
    appreciationRate: 0.03,
    depreciationYears: 27.5,
    loans: [],
    ...over,
  });

  it("leaves an older property without them on the defaults (20%, January)", () => {
    const h = household([], []);
    h.realEstate = [property({})];
    const [re] = migrateHousehold(h).realEstate;
    expect(re).not.toHaveProperty("landShare");
    expect(re).not.toHaveProperty("purchaseMonth");
    expect(propertyLandShare(re)).toBe(0.2);
    expect(propertyPurchaseMonth(re)).toBe(1);
  });

  it("keeps values that make sense, including 0% land", () => {
    const h = household([], []);
    h.realEstate = [property({ landShare: 0, purchaseMonth: 7 })];
    const [re] = migrateHousehold(h).realEstate;
    expect(re.landShare).toBe(0);
    expect(re.purchaseMonth).toBe(7);
  });

  it("drops values that don't", () => {
    const h = household([], []);
    h.realEstate = [property({ landShare: 1.5, purchaseMonth: 13 })];
    const [re] = migrateHousehold(h).realEstate;
    expect(re).not.toHaveProperty("landShare");
    expect(re).not.toHaveProperty("purchaseMonth");
  });
});

describe("migrateHousehold: costs from other steps switch", () => {
  it("is off for an older plan and keeps a real on/off", () => {
    expect(migrateHousehold(household([], []))).not.toHaveProperty("includeOtherExpenses");
    const on = household([], []);
    on.includeOtherExpenses = true;
    expect(migrateHousehold(on).includeOtherExpenses).toBe(true);
  });

  it("drops a value that isn't on or off", () => {
    const h = household([], []);
    (h as { includeOtherExpenses?: unknown }).includeOtherExpenses = "yes";
    expect(migrateHousehold(h)).not.toHaveProperty("includeOtherExpenses");
  });
});

describe("migrateHousehold: conversions in RMD years switch", () => {
  it("is off for an older plan, keeps a real on/off, drops anything else", () => {
    expect(migrateHousehold(household([], [])).optimizer).not.toHaveProperty(
      "allowConversionsInRmdYears",
    );
    const on = household([], []);
    on.optimizer.allowConversionsInRmdYears = true;
    expect(migrateHousehold(on).optimizer.allowConversionsInRmdYears).toBe(true);
    const bad = household([], []);
    (bad.optimizer as { allowConversionsInRmdYears?: unknown }).allowConversionsInRmdYears = 1;
    expect(migrateHousehold(bad).optimizer).not.toHaveProperty("allowConversionsInRmdYears");
  });
});

describe("migrateHousehold: income growth start", () => {
  it("keeps today, and drops anything that isn't a growth start", () => {
    const h = household([], [
      { id: "a", label: "A", ownerId: "p1", kind: "pension", monthlyAmount: 1, growthRate: 0, taxability: "full", growthFrom: "today" },
      { id: "b", label: "B", ownerId: "p1", kind: "pension", monthlyAmount: 1, growthRate: 0, taxability: "full", growthFrom: "later" as never },
      { id: "c", label: "C", ownerId: "p1", kind: "pension", monthlyAmount: 1, growthRate: 0, taxability: "full" },
    ]);
    const [a, b, c] = migrateHousehold(h).incomes;
    expect(a.growthFrom).toBe("today");
    expect(b).not.toHaveProperty("growthFrom");
    expect(c).not.toHaveProperty("growthFrom");
  });
});

describe("migrateHousehold: expense growth start", () => {
  it("keeps today, and drops anything that isn't a growth start", () => {
    const h = household([], []);
    h.expenses = [
      { id: "a", label: "A", amount: 1, frequency: "monthly", growthRate: 0, growthFrom: "today" },
      { id: "b", label: "B", amount: 1, frequency: "monthly", growthRate: 0, growthFrom: "soon" as never },
    ];
    const [a, b] = migrateHousehold(h).expenses;
    expect(a.growthFrom).toBe("today");
    expect(b).not.toHaveProperty("growthFrom");
  });
});

describe("migrateHousehold: Medicare premiums switch", () => {
  it("turns on the IRMAA extra for a plan that never set it, keeps on/off", () => {
    const older = migrateHousehold(household([], []));
    expect(older.includeMedicarePremiums).toBe(true);
    expect(older.medicareExpense).toBe("irmaaOnly");
    const on = household([], []);
    on.includeMedicarePremiums = true;
    const keptOn = migrateHousehold(on);
    expect(keptOn.includeMedicarePremiums).toBe(true);
    expect(keptOn).not.toHaveProperty("medicareExpense"); // the full premium
    const off = household([], []);
    off.includeMedicarePremiums = false;
    expect(migrateHousehold(off).includeMedicarePremiums).toBe(false);
    const bad = household([], []);
    (bad as { includeMedicarePremiums?: unknown }).includeMedicarePremiums = "on";
    expect(migrateHousehold(bad).medicareExpense).toBe("irmaaOnly");
  });

  it("keeps what the switch counts, drops anything else", () => {
    const full = household([], []);
    full.includeMedicarePremiums = true;
    full.medicareExpense = "full";
    expect(migrateHousehold(full).medicareExpense).toBe("full");
    const bad = household([], []);
    bad.includeMedicarePremiums = true;
    (bad as { medicareExpense?: unknown }).medicareExpense = "some";
    expect(migrateHousehold(bad)).not.toHaveProperty("medicareExpense");
  });
});

describe("migrateHousehold: market history returns", () => {
  it("keeps a real return mode and start year, drops anything else", () => {
    const h = household([], []);
    h.assumptions.rothReturnMode = "history";
    h.assumptions.historyStartYear = 1989;
    const out = migrateHousehold(h);
    expect(out.assumptions.rothReturnMode).toBe("history");
    expect(out.assumptions).not.toHaveProperty("retirementReturnMode");
    expect(out.assumptions.historyStartYear).toBe(1989);
    const bad = household([], []);
    (bad.assumptions as { investmentReturnMode?: unknown }).investmentReturnMode = "monte";
    (bad.assumptions as { returnMode?: unknown }).returnMode = "monte";
    (bad.assumptions as { historyStartYear?: unknown }).historyStartYear = 1989.5;
    const healed = migrateHousehold(bad);
    expect(healed.assumptions).not.toHaveProperty("investmentReturnMode");
    expect(healed.assumptions).not.toHaveProperty("returnMode");
    expect(healed.assumptions).not.toHaveProperty("retirementReturnMode");
    expect(healed.assumptions).not.toHaveProperty("historyStartYear");
  });

  it("turns an older plan's one Returns into all three groups", () => {
    const h = household([], []);
    (h.assumptions as { returnMode?: unknown }).returnMode = "history";
    const out = migrateHousehold(h);
    expect(out.assumptions).not.toHaveProperty("returnMode");
    expect(out.assumptions.retirementReturnMode).toBe("history");
    expect(out.assumptions.rothReturnMode).toBe("history");
    expect(out.assumptions.investmentReturnMode).toBe("history");
    const fixed = household([], []);
    (fixed.assumptions as { returnMode?: unknown }).returnMode = "fixed";
    const fixedOut = migrateHousehold(fixed);
    expect(fixedOut.assumptions).not.toHaveProperty("returnMode");
    expect(fixedOut.assumptions).not.toHaveProperty("retirementReturnMode");
  });
});

describe("migrateHousehold: 50 / 50 history and account returns", () => {
  it("keeps the 50 / 50 mode and a real account tag, drops anything else", () => {
    const h = household([], []);
    (h.assumptions as { returnMode?: unknown }).returnMode = "balanced";
    h.accounts = [
      { id: "a", label: "IRA", ownerId: "p1", kind: "retirementTaxable", balance: 1, growthRate: 0.05, returnSource: "balanced" },
      { id: "b", label: "Roth", ownerId: "p1", kind: "rothTaxFree", balance: 1, growthRate: 0.05 },
    ];
    (h.accounts[1] as { returnSource?: unknown }).returnSource = "crypto";
    const out = migrateHousehold(h);
    expect(out.assumptions.retirementReturnMode).toBe("balanced");
    expect(out.assumptions.rothReturnMode).toBe("balanced");
    expect(out.assumptions.investmentReturnMode).toBe("balanced");
    expect(out.accounts[0].returnSource).toBe("balanced");
    // An old plan's accounts have no tag: they follow the plan's Returns.
    expect(out.accounts[1]).not.toHaveProperty("returnSource");
  });
});

describe("migrateHousehold: leftover money", () => {
  it("puts a plan with no choice in the money market, keeps a real choice", () => {
    // Money market is the default for every plan (user's request), old ones
    // included; Not invested stays only when it was picked.
    expect(migrateHousehold(household([], [])).assumptions.leftoverInvestment).toBe("moneyMarket");
    for (const choice of ["sp500", "moneyMarket", "none"] as const) {
      const h = household([], []);
      h.assumptions.leftoverInvestment = choice;
      expect(migrateHousehold(h).assumptions.leftoverInvestment).toBe(choice);
    }
    const bad = household([], []);
    (bad.assumptions as { leftoverInvestment?: unknown }).leftoverInvestment = "bonds";
    expect(migrateHousehold(bad).assumptions.leftoverInvestment).toBe("moneyMarket");
  });
});

describe("migrateHousehold: soft-delete trash arrays", () => {
  it("defaults missing deleted* arrays to empty lists", () => {
    const h = household([], []);
    // Simulate a plan saved before soft-delete existed.
    delete (h as { deletedPeople?: unknown }).deletedPeople;
    delete (h as { deletedAccounts?: unknown }).deletedAccounts;
    delete (h as { deletedIncomes?: unknown }).deletedIncomes;
    delete (h as { deletedRealEstate?: unknown }).deletedRealEstate;
    delete (h as { deletedExpenses?: unknown }).deletedExpenses;

    const out = migrateHousehold(h);
    expect(out.deletedPeople).toEqual([]);
    expect(out.deletedAccounts).toEqual([]);
    expect(out.deletedIncomes).toEqual([]);
    expect(out.deletedRealEstate).toEqual([]);
    expect(out.deletedExpenses).toEqual([]);
  });

  it("wraps legacy bare deleted items as { item, deletedAt }", () => {
    const h = household([], []);
    const bare = account({ id: "old", kind: "retirementTaxable", label: "Old IRA" });
    (h as { deletedAccounts: unknown }).deletedAccounts = [bare];

    const out = migrateHousehold(h);
    expect(out.deletedAccounts).toHaveLength(1);
    expect(out.deletedAccounts![0].item).toMatchObject({ id: "old", label: "Old IRA" });
    expect(out.deletedAccounts![0].deletedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });
});

describe("migrateHousehold: heal sourceless withdrawal incomes", () => {
  it("backfills drawsFromAccountId when exactly one eligible account exists", () => {
    const h = household(
      [account({ id: "ret", kind: "retirementTaxable" })],
      [income({ id: "draw", kind: "retirementDraw" })],
    );
    const out = migrateHousehold(h);
    expect(out.incomes[0].drawsFromAccountId).toBe("ret");
  });

  it("leaves it unset when multiple eligible accounts exist (ambiguous)", () => {
    const h = household(
      [
        account({ id: "ret-a", kind: "retirementTaxable" }),
        account({ id: "ret-b", kind: "retirementTaxable" }),
      ],
      [income({ id: "draw", kind: "retirementDraw" })],
    );
    const out = migrateHousehold(h);
    expect(out.incomes[0].drawsFromAccountId).toBeUndefined();
  });

  it("leaves it unset when no eligible account exists", () => {
    const h = household(
      [account({ id: "roth", kind: "rothTaxFree" })],
      [income({ id: "draw", kind: "retirementDraw" })],
    );
    const out = migrateHousehold(h);
    expect(out.incomes[0].drawsFromAccountId).toBeUndefined();
  });

  it("does not match a withdrawal to the wrong account kind", () => {
    // A rothWithdrawal must only link to a rothTaxFree account, never the IRA.
    const h = household(
      [
        account({ id: "ret", kind: "retirementTaxable" }),
        account({ id: "roth", kind: "rothTaxFree" }),
      ],
      [income({ id: "rdraw", kind: "rothWithdrawal", taxability: "taxFree" })],
    );
    const out = migrateHousehold(h);
    expect(out.incomes[0].drawsFromAccountId).toBe("roth");
  });

  it("preserves an existing valid link", () => {
    const h = household(
      [
        account({ id: "ret-a", kind: "retirementTaxable" }),
        account({ id: "ret-b", kind: "retirementTaxable" }),
      ],
      [income({ id: "draw", kind: "retirementDraw", drawsFromAccountId: "ret-b" })],
    );
    const out = migrateHousehold(h);
    expect(out.incomes[0].drawsFromAccountId).toBe("ret-b");
  });
});

describe("migrateHousehold: account deposits", () => {
  it("defaults a missing deposits list to an empty array", () => {
    const h = household([account({ id: "ret", kind: "retirementTaxable" })], []);
    expect(h.accounts[0]).not.toHaveProperty("deposits");
    const out = migrateHousehold(h);
    expect(out.accounts[0].deposits).toEqual([]);
  });

  it("drops deposits the engine could not place in time or size", () => {
    const h = household([account({ id: "ret", kind: "retirementTaxable" })], []);
    h.accounts[0].deposits = [
      {
        id: "good",
        label: "Contribution",
        amount: 500,
        frequency: "monthly",
        startYear: 2026,
      },
      // No start year and no amount: unplaceable, so both are dropped.
      {
        id: "no-year",
        label: "Broken",
        amount: 500,
        frequency: "monthly",
      } as unknown as Deposit,
      {
        id: "no-amount",
        label: "Broken",
        frequency: "monthly",
        startYear: 2026,
      } as unknown as Deposit,
    ];
    const out = migrateHousehold(h);
    expect(out.accounts[0].deposits?.map((d) => d.id)).toEqual(["good"]);
  });

  it("heals a deposit missing its frequency", () => {
    const h = household([account({ id: "ret", kind: "retirementTaxable" })], []);
    h.accounts[0].deposits = [
      {
        id: "dep",
        label: "Contribution",
        amount: 500,
        startYear: 2026,
      } as unknown as Deposit,
    ];
    const out = migrateHousehold(h);
    expect(out.accounts[0].deposits?.[0].frequency).toBe("monthly");
  });

  it("drops the growth rate deposits used to escalate by", () => {
    const h = household([account({ id: "ret", kind: "retirementTaxable" })], []);
    h.accounts[0].deposits = [
      {
        id: "dep",
        label: "Contribution",
        amount: 500,
        frequency: "monthly",
        growthRate: 0.03,
        startYear: 2026,
      } as unknown as Deposit,
    ];
    const out = migrateHousehold(h);
    expect(out.accounts[0].deposits?.[0]).not.toHaveProperty("growthRate");
    expect(out.accounts[0].deposits?.[0].amount).toBe(500);
  });

  it("is idempotent", () => {
    const h = household([account({ id: "ret", kind: "retirementTaxable" })], []);
    h.accounts[0].deposits = [
      {
        id: "dep",
        label: "Contribution",
        amount: 500,
        frequency: "yearly",
        startYear: 2026,
        endYear: 2030,
      },
    ];
    const once = migrateHousehold(h);
    const twice = migrateHousehold(once);
    expect(twice.accounts[0].deposits).toEqual(once.accounts[0].deposits);
    expect(twice.accounts[0].deposits?.[0].endYear).toBe(2030);
  });
});

describe("migrateHousehold: joint after-tax accounts", () => {
  it("strips joint from a single-filer plan", () => {
    const h = household(
      [account({ id: "brokerage", kind: "investment", joint: true })],
      [],
    );
    const out = migrateHousehold(h);
    expect(out.accounts[0].joint).toBeUndefined();
  });

  it("strips joint from a retirement account even when MFJ", () => {
    const h = household(
      [account({ id: "ira", kind: "retirementTaxable", joint: true })],
      [],
    );
    h.filingStatus = "mfj";
    h.people = [
      ...h.people,
      { id: "p2", name: "Q", birthYear: 1962, retirementYear: 2028 },
    ];
    const out = migrateHousehold(h);
    expect(out.accounts[0].joint).toBeUndefined();
  });

  it("keeps joint on an after-tax account in an MFJ plan", () => {
    const h = household(
      [account({ id: "brokerage", kind: "investment", joint: true })],
      [],
    );
    h.filingStatus = "mfj";
    h.people = [
      ...h.people,
      { id: "p2", name: "Q", birthYear: 1962, retirementYear: 2028 },
    ];
    const out = migrateHousehold(h);
    expect(out.accounts[0].joint).toBe(true);
  });

  it("strips joint from a deleted account that cannot be joint", () => {
    const h = household([], []);
    h.deletedAccounts = [
      {
        item: account({ id: "ira", kind: "retirementTaxable", joint: true }),
        deletedAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    const out = migrateHousehold(h);
    expect(out.deletedAccounts?.[0].item.joint).toBeUndefined();
  });
});

describe("migrateHousehold: filing status", () => {
  it("heals an unrecognized filing status to single", () => {
    const h = household([], []);
    (h as { filingStatus: string }).filingStatus = "mfs";
    const out = migrateHousehold(h);
    expect(out.filingStatus).toBe("single");
  });

  it("keeps a stored hoh status", () => {
    const h = household([], []);
    h.filingStatus = "hoh";
    const out = migrateHousehold(migrateHousehold(h));
    expect(out.filingStatus).toBe("hoh");
  });
});

describe("migrateHousehold: rental passive-loss flags", () => {
  it("defaults missing activeParticipation to true and realEstateProfessional to false", () => {
    const h = household([], []);
    h.realEstate = [
      {
        id: "re1",
        label: "Rental",
        purchaseYear: 2010,
        purchasePrice: 300_000,
        marketValue: 400_000,
        appreciationRate: 0.03,
        depreciationYears: 27.5,
      },
    ];
    expect(h.realEstate[0]).not.toHaveProperty("activeParticipation");
    expect(h).not.toHaveProperty("realEstateProfessional");
    const out = migrateHousehold(h);
    expect(out.realEstate[0].activeParticipation).toBe(true);
    expect(out.realEstateProfessional).toBe(false);
  });

  it("preserves explicit flags and is idempotent", () => {
    const h = household([], []);
    h.realEstateProfessional = true;
    h.realEstate = [
      {
        id: "re1",
        label: "Rental",
        purchaseYear: 2010,
        purchasePrice: 300_000,
        marketValue: 400_000,
        appreciationRate: 0.03,
        depreciationYears: 27.5,
        activeParticipation: false,
      },
    ];
    const once = migrateHousehold(h);
    const twice = migrateHousehold(once);
    expect(twice.realEstateProfessional).toBe(true);
    expect(twice.realEstate[0].activeParticipation).toBe(false);
  });

  it("defaults activeParticipation on a deleted property", () => {
    const h = household([], []);
    h.deletedRealEstate = [
      {
        item: {
          id: "re-old",
          label: "Old rental",
          purchaseYear: 2000,
          purchasePrice: 200_000,
          marketValue: 250_000,
          appreciationRate: 0.03,
          depreciationYears: 27.5,
        },
        deletedAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    const out = migrateHousehold(h);
    expect(out.deletedRealEstate?.[0].item.activeParticipation).toBe(true);
  });
});

describe("migrateHousehold: allowOverConvertible default", () => {
  it("defaults missing allowOverConvertible to false", () => {
    const h = household([], []);
    expect(h.optimizer).not.toHaveProperty("allowOverConvertible");
    const out = migrateHousehold(h);
    expect(out.optimizer.allowOverConvertible).toBe(false);
  });

  it("preserves an explicit true value", () => {
    const h = household([], []);
    h.optimizer.allowOverConvertible = true;
    const out = migrateHousehold(h);
    expect(out.optimizer.allowOverConvertible).toBe(true);
  });
});

describe("migrateHousehold: maxMonthlyShortfall", () => {
  it("leaves the cap off on plans that never had it", () => {
    const out = migrateHousehold(household([], []));
    expect(out.optimizer).not.toHaveProperty("maxMonthlyShortfall");
  });

  it("moves a saved cap to no shortfall allowed", () => {
    for (const saved of [1000, 250, 0]) {
      const h = household([], []);
      h.optimizer.maxMonthlyShortfall = saved;
      expect(migrateHousehold(h).optimizer.maxMonthlyShortfall).toBe(0);
    }
  });

  it("drops a cap that isn't a non-negative number", () => {
    const h = household([], []);
    (h.optimizer as { maxMonthlyShortfall?: unknown }).maxMonthlyShortfall = "x";
    expect(migrateHousehold(h).optimizer).not.toHaveProperty("maxMonthlyShortfall");
  });
});

describe("migrateHousehold: conversionTaxPaidFrom", () => {
  it("leaves it unset (paid from income) on plans that never had it", () => {
    const out = migrateHousehold(household([], []));
    expect(out.optimizer).not.toHaveProperty("conversionTaxPaidFrom");
  });

  it("keeps a saved choice", () => {
    const h = household([], []);
    h.optimizer.conversionTaxPaidFrom = "assets";
    expect(migrateHousehold(h).optimizer.conversionTaxPaidFrom).toBe("assets");
  });

  it("drops an unknown value", () => {
    const h = household([], []);
    (h.optimizer as { conversionTaxPaidFrom?: unknown }).conversionTaxPaidFrom =
      "cash";
    expect(migrateHousehold(h).optimizer).not.toHaveProperty(
      "conversionTaxPaidFrom",
    );
  });
});

describe("migrateHousehold: oneTimeDepreciation", () => {
  it("leaves it unset on plans that never had it", () => {
    expect(migrateHousehold(household([], []))).not.toHaveProperty("oneTimeDepreciation");
  });

  it("keeps valid entries and drops broken ones", () => {
    const h = household([], []);
    (h as { oneTimeDepreciation?: unknown }).oneTimeDepreciation = [
      { id: "d1", label: "Truck", amount: 60_000, year: 2027 },
      { id: "d2", label: "Bad", amount: 0, year: 2027 },
      { id: "d3", amount: 5_000, year: 2028 },
      "x",
    ];
    expect(migrateHousehold(h).oneTimeDepreciation).toEqual([
      { id: "d1", label: "Truck", amount: 60_000, year: 2027 },
      { id: "d3", label: "", amount: 5_000, year: 2028 },
    ]);
  });

  it("keeps a hidden flag and drops a broken one", () => {
    const h = household([], []);
    (h as { oneTimeDepreciation?: unknown }).oneTimeDepreciation = [
      { id: "d1", label: "Truck", amount: 60_000, year: 2027, hidden: true },
      { id: "d2", label: "Roof", amount: 5_000, year: 2028, hidden: "yes" },
    ];
    expect(migrateHousehold(h).oneTimeDepreciation).toEqual([
      { id: "d1", label: "Truck", amount: 60_000, year: 2027, hidden: true },
      { id: "d2", label: "Roof", amount: 5_000, year: 2028 },
    ]);
  });

  it("keeps the plan-wide hide switch only when it's on", () => {
    const on = household([], []);
    (on.assumptions as { hideOneTimeDepreciation?: unknown }).hideOneTimeDepreciation = true;
    expect(migrateHousehold(on).assumptions.hideOneTimeDepreciation).toBe(true);
    const broken = household([], []);
    (broken.assumptions as { hideOneTimeDepreciation?: unknown }).hideOneTimeDepreciation = "yes";
    expect(migrateHousehold(broken).assumptions).not.toHaveProperty("hideOneTimeDepreciation");
  });

  it("drops the field when nothing valid is left", () => {
    const h = household([], []);
    (h as { oneTimeDepreciation?: unknown }).oneTimeDepreciation = "x";
    expect(migrateHousehold(h)).not.toHaveProperty("oneTimeDepreciation");
  });
});

describe("migrateHousehold: earlyConversions", () => {
  it("leaves them unset on plans that never had them", () => {
    const out = migrateHousehold(household([], []));
    expect(out.optimizer).not.toHaveProperty("earlyConversions");
  });

  it("keeps saved early conversions", () => {
    const h = household([], []);
    h.optimizer.earlyConversions = [
      { year: 2026, amount: 50_000 },
      { year: 2027, amount: 20_000 },
    ];
    expect(migrateHousehold(h).optimizer.earlyConversions).toEqual([
      { year: 2026, amount: 50_000 },
      { year: 2027, amount: 20_000 },
    ]);
  });

  it("drops entries without a year or a positive amount, and repeats", () => {
    const h = household([], []);
    (h.optimizer as { earlyConversions?: unknown }).earlyConversions = [
      { year: 2026, amount: 0 },
      { amount: 5 },
      "x",
      { year: 2027, amount: 10 },
      { year: 2027, amount: 99 },
    ];
    expect(migrateHousehold(h).optimizer.earlyConversions).toEqual([
      { year: 2027, amount: 10 },
    ]);
  });

  it("drops the field when nothing valid is left", () => {
    const h = household([], []);
    (h.optimizer as { earlyConversions?: unknown }).earlyConversions = "x";
    expect(migrateHousehold(h).optimizer).not.toHaveProperty("earlyConversions");
  });
});

describe("migrateHousehold: conversion strategy", () => {
  it("defaults a missing optimizer to manual", () => {
    const h = household([], []);
    delete (h as { optimizer?: unknown }).optimizer;
    const out = migrateHousehold(h);
    expect(out.optimizer.strategy).toBe("manual");
    expect(out.optimizer.allowOverConvertible).toBe(false);
  });

  it("keeps manual with no schedule as manual", () => {
    const h = household([], []);
    h.optimizer = { strategy: "manual" };
    expect(migrateHousehold(h).optimizer.strategy).toBe("manual");
  });

  it("keeps an explicit manual schedule", () => {
    const h = household([], []);
    h.optimizer = { strategy: "manual", manualSchedule: [10_000, 20_000] };
    const out = migrateHousehold(h);
    expect(out.optimizer.strategy).toBe("manual");
    expect(out.optimizer.manualSchedule).toEqual([10_000, 20_000]);
  });

  it("falls back from an unknown strategy to manual", () => {
    const h = household([], []);
    h.optimizer = { strategy: "maxInheritance" as never };
    expect(migrateHousehold(h).optimizer.strategy).toBe("manual");
  });

  it("defaults a missing fill-bracket rate to 22%", () => {
    const h = household([], []);
    h.optimizer = { strategy: "fillBracket" };
    expect(migrateHousehold(h).optimizer.targetBracketRate).toBe(0.22);
  });
});

describe("migrateHousehold: retirement account type", () => {
  it("defaults a missing taxable-retirement type to DROP", () => {
    const h = household([account({ id: "ira", kind: "retirementTaxable" })], []);
    const out = migrateHousehold(h);
    expect(out.accounts[0].retirementType).toBe("drop");
  });

  it("keeps an explicit type", () => {
    const h = household(
      [account({ id: "ira", kind: "retirementTaxable", retirementType: "ira" })],
      [],
    );
    const out = migrateHousehold(h);
    expect(out.accounts[0].retirementType).toBe("ira");
  });

  it("rewrites an unknown type to DROP", () => {
    const h = household(
      [
        account({
          id: "ira",
          kind: "retirementTaxable",
          retirementType: "sep" as never,
        }),
      ],
      [],
    );
    const out = migrateHousehold(h);
    expect(out.accounts[0].retirementType).toBe("drop");
  });

  it("strips retirementType from a non-retirement account", () => {
    const h = household(
      [
        account({
          id: "brokerage",
          kind: "investment",
          retirementType: "ira",
        }),
      ],
      [],
    );
    const out = migrateHousehold(h);
    expect(out.accounts[0].retirementType).toBeUndefined();
  });

  it("heals deleted taxable-retirement accounts too", () => {
    const h = household([], []);
    h.deletedAccounts = [
      {
        item: account({ id: "old", kind: "retirementTaxable", label: "Old IRA" }),
        deletedAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    const out = migrateHousehold(h);
    expect(out.deletedAccounts?.[0].item.retirementType).toBe("drop");
  });

  it("is idempotent", () => {
    const h = household([account({ id: "ira", kind: "retirementTaxable" })], []);
    const once = migrateHousehold(h);
    const twice = migrateHousehold(once);
    expect(twice.accounts[0].retirementType).toBe("drop");
  });
});

describe("migrateHousehold: real estate growth start", () => {
  it("keeps a valid growth start and drops an unknown one", () => {
    const property = (id: string, growthStart: unknown): RealEstate =>
      ({
        id,
        label: id,
        purchaseYear: 2020,
        purchasePrice: 1,
        marketValue: 1,
        appreciationRate: 0.03,
        depreciationYears: 27.5,
        growthStart,
      }) as RealEstate;
    const h = household([], []);
    h.realEstate = [property("a", "retirement"), property("b", "later")];
    const out = migrateHousehold(h);
    expect(out.realEstate[0].growthStart).toBe("retirement");
    expect(out.realEstate[1].growthStart).toBeUndefined();
  });
});

describe("migrateHousehold: business equity", () => {
  it("gives older plans an empty business list", () => {
    const out = migrateHousehold(household([], []));
    expect(out.businesses).toEqual([]);
    expect(out.deletedBusinesses).toEqual([]);
  });

  it("keeps a business link only on business income", () => {
    const income = (id: string, kind: IncomeSource["kind"]): IncomeSource => ({
      id,
      label: id,
      ownerId: "p1",
      kind,
      monthlyAmount: 1,
      growthRate: 0,
      taxability: "full",
      businessId: "b1",
    });
    const out = migrateHousehold(
      household([], [income("biz", "business"), income("sal", "salary")]),
    );
    expect(out.incomes[0].businessId).toBe("b1");
    expect(out.incomes[1].businessId).toBeUndefined();
  });

  it("keeps a valid business growth start and drops an unknown one", () => {
    const h = household([], []);
    h.businesses = [
      { id: "a", label: "A", value: 1, growthRate: 0, growthStart: "retirement" },
      { id: "b", label: "B", value: 1, growthRate: 0, growthStart: "later" as never },
    ];
    const out = migrateHousehold(h);
    expect(out.businesses![0].growthStart).toBe("retirement");
    expect(out.businesses![1].growthStart).toBeUndefined();
  });

  it("links an unlinked business income when the plan has one business", () => {
    const h = household(
      [],
      [
        {
          id: "biz",
          label: "Biz",
          ownerId: "p1",
          kind: "business",
          monthlyAmount: 1,
          growthRate: 0,
          taxability: "full",
        },
      ],
    );
    h.businesses = [{ id: "b1", label: "Shop", value: 1, growthRate: 0 }];
    expect(migrateHousehold(h).incomes[0].businessId).toBe("b1");
    h.businesses.push({ id: "b2", label: "Other", value: 1, growthRate: 0 });
    h.incomes[0].businessId = undefined;
    expect(migrateHousehold(h).incomes[0].businessId).toBeUndefined();
  });

  it("fills a missing value or growth rate with 0", () => {
    const h = household([], []);
    h.businesses = [
      { id: "b1", label: "Shop", value: NaN, growthRate: undefined as never },
    ];
    const out = migrateHousehold(h);
    expect(out.businesses![0].value).toBe(0);
    expect(out.businesses![0].growthRate).toBe(0);
  });
});

describe("migrateHousehold: growth start", () => {
  it("leaves older plans without a growth start (type default applies)", () => {
    const h = household([account({ id: "ira", kind: "retirementTaxable" })], []);
    const out = migrateHousehold(h);
    expect(out.accounts[0].growthStart).toBeUndefined();
  });

  it("keeps a valid growth start", () => {
    const h = household(
      [account({ id: "b", kind: "investment", growthStart: "retirement" })],
      [],
    );
    expect(migrateHousehold(h).accounts[0].growthStart).toBe("retirement");
  });

  it("renames the old after-retirement growth start to retirement", () => {
    const h = household(
      [account({ id: "b", kind: "investment", growthStart: "afterRetirement" as never })],
      [],
    );
    expect(migrateHousehold(h).accounts[0].growthStart).toBe("retirement");
  });

  it("drops an unknown growth start on live and deleted accounts", () => {
    const h = household(
      [account({ id: "b", kind: "investment", growthStart: "later" as never })],
      [],
    );
    h.deletedAccounts = [
      {
        item: account({ id: "old", kind: "savings", growthStart: "x" as never }),
        deletedAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    const out = migrateHousehold(h);
    expect(out.accounts[0].growthStart).toBeUndefined();
    expect(out.deletedAccounts?.[0].item.growthStart).toBeUndefined();
  });
});

describe("migrateHousehold: expense date range", () => {
  it("leaves open-ended expenses unchanged", () => {
    const h = household([], []);
    h.expenses = [
      {
        id: "living",
        label: "Living",
        amount: 3_000,
        frequency: "monthly",
        growthRate: 0.02,
      },
    ];
    const out = migrateHousehold(h);
    expect(out.expenses[0]).toEqual({
      id: "living",
      label: "Living",
      amount: 3_000,
      frequency: "monthly",
      growthRate: 0.02,
    });
    expect(out.expenses[0]).not.toHaveProperty("startYear");
    expect(out.expenses[0]).not.toHaveProperty("endYear");
  });

  it("keeps a valid from/to window", () => {
    const h = household([], []);
    h.expenses = [
      {
        id: "college",
        label: "College",
        amount: 2_000,
        frequency: "monthly",
        growthRate: 0,
        startYear: 2028,
        endYear: 2032,
      },
    ];
    const out = migrateHousehold(h);
    expect(out.expenses[0].startYear).toBe(2028);
    expect(out.expenses[0].endYear).toBe(2032);
  });

  it("strips non-finite start and end years", () => {
    const h = household([], []);
    h.expenses = [
      {
        id: "bad",
        label: "Bad",
        amount: 500,
        frequency: "monthly",
        growthRate: 0,
        startYear: Number.NaN,
        endYear: Number.POSITIVE_INFINITY,
      } as Expense,
    ];
    const out = migrateHousehold(h);
    expect(out.expenses[0]).not.toHaveProperty("startYear");
    expect(out.expenses[0]).not.toHaveProperty("endYear");
  });

  it("heals years on a deleted expense after wrapping legacy trash", () => {
    const h = household([], []);
    const bare = {
      id: "old",
      label: "Old",
      amount: 100,
      frequency: "monthly" as const,
      growthRate: 0,
      startYear: Number.NaN,
    };
    (h as { deletedExpenses: unknown }).deletedExpenses = [bare];
    const out = migrateHousehold(h);
    expect(out.deletedExpenses?.[0].item).not.toHaveProperty("startYear");
  });
});

describe("migrateHousehold: disability insurance", () => {
  it("keeps valid disability settings", () => {
    const out = migrateHousehold(
      household(
        [],
        [
          income({
            id: "dis",
            kind: "disabilityInsurance",
            disabilityWaitingDays: 180,
            disabilityCoverage: "partial",
          }),
        ],
      ),
    );
    expect(out.incomes[0].disabilityWaitingDays).toBe(180);
    expect(out.incomes[0].disabilityCoverage).toBe("partial");
  });

  it("drops bad values so the defaults apply", () => {
    const out = migrateHousehold(
      household(
        [],
        [
          income({
            id: "dis",
            kind: "disabilityInsurance",
            disabilityWaitingDays: 45 as never,
            disabilityCoverage: "most" as never,
          }),
        ],
      ),
    );
    expect(out.incomes[0]).not.toHaveProperty("disabilityWaitingDays");
    expect(out.incomes[0]).not.toHaveProperty("disabilityCoverage");
  });

  it("strips disability settings from other incomes", () => {
    const out = migrateHousehold(
      household(
        [],
        [
          income({
            id: "sal",
            kind: "salary",
            disabilityWaitingDays: 90,
            disabilityCoverage: "full",
          }),
        ],
      ),
    );
    expect(out.incomes[0]).not.toHaveProperty("disabilityWaitingDays");
    expect(out.incomes[0]).not.toHaveProperty("disabilityCoverage");
  });
});

describe("migrateHousehold: pension payout", () => {
  it("leaves an older pension without a payout, which reads as life only", () => {
    const out = migrateHousehold(household([], [income({ id: "pen", kind: "pension" })]));
    expect(out.incomes[0]).not.toHaveProperty("pensionPayout");
  });

  it("keeps a survivorship choice on pensions and military pensions", () => {
    const out = migrateHousehold(
      household(
        [],
        [
          income({ id: "pen", kind: "pension", pensionPayout: "survivor" }),
          income({ id: "mil", kind: "militaryPension", pensionPayout: "lifeOnly" }),
        ],
      ),
    );
    expect(out.incomes[0].pensionPayout).toBe("survivor");
    expect(out.incomes[1].pensionPayout).toBe("lifeOnly");
  });

  it("drops a payout from incomes that aren't pensions, and bad values", () => {
    const out = migrateHousehold(
      household(
        [],
        [
          income({ id: "ss", kind: "socialSecurity", pensionPayout: "survivor" }),
          income({
            id: "pen",
            kind: "pension",
            pensionPayout: "joint" as unknown as "survivor",
          }),
        ],
      ),
    );
    expect(out.incomes[0]).not.toHaveProperty("pensionPayout");
    expect(out.incomes[1]).not.toHaveProperty("pensionPayout");
  });
});

describe("migrateHousehold: income table", () => {
  it("keeps a percent-of-value withdrawal and its percent", () => {
    const out = migrateHousehold(
      household(
        [],
        [
          income({
            id: "draw",
            kind: "retirementDraw",
            amountSource: "percentOfBalance",
            withdrawalPercent: 0.045,
          }),
        ],
      ),
    );
    expect(out.incomes[0].amountSource).toBe("percentOfBalance");
    expect(out.incomes[0].withdrawalPercent).toBe(0.045);
  });

  it("drops the percent from anything that isn't a percent-of-value withdrawal, and bad values", () => {
    const out = migrateHousehold(
      household(
        [],
        [
          income({ id: "a", kind: "retirementDraw", withdrawalPercent: 0.05 }),
          income({ id: "b", kind: "pension", amountSource: "percentOfBalance", withdrawalPercent: 0.05 }),
          income({
            id: "c",
            kind: "retirementDraw",
            amountSource: "percentOfBalance",
            withdrawalPercent: -1,
          }),
        ],
      ),
    );
    expect(out.incomes[0]).not.toHaveProperty("withdrawalPercent");
    expect(out.incomes[1]).not.toHaveProperty("amountSource");
    expect(out.incomes[1]).not.toHaveProperty("withdrawalPercent");
    expect(out.incomes[2].amountSource).toBe("percentOfBalance");
    expect(out.incomes[2]).not.toHaveProperty("withdrawalPercent");
  });

  it("keeps an inherited IRA payout on a withdrawal, and drops it from anything else", () => {
    const out = migrateHousehold(
      household(
        [],
        [
          income({ id: "a", kind: "retirementDraw", amountSource: "inheritedIra5" }),
          income({ id: "b", kind: "retirementDraw", amountSource: "inheritedIra10" }),
          income({ id: "c", kind: "pension", amountSource: "inheritedIra10" }),
        ],
      ),
    );
    expect(out.incomes[0].amountSource).toBe("inheritedIra5");
    expect(out.incomes[1].amountSource).toBe("inheritedIra10");
    expect(out.incomes[2]).not.toHaveProperty("amountSource");
  });

  it("keeps the empty-by year only on that inherited IRA payout", () => {
    const out = migrateHousehold(
      household(
        [],
        [
          income({ id: "a", kind: "retirementDraw", amountSource: "inheritedIraByYear", depleteByYear: 2035 }),
          income({ id: "b", kind: "retirementDraw", amountSource: "inheritedIra10", depleteByYear: 2035 }),
          income({ id: "c", kind: "pension", amountSource: "inheritedIraByYear", depleteByYear: 2035 }),
          income({ id: "d", kind: "retirementDraw", amountSource: "inheritedIraByYear", depleteByYear: NaN }),
        ],
      ),
    );
    expect(out.incomes[0].amountSource).toBe("inheritedIraByYear");
    expect(out.incomes[0].depleteByYear).toBe(2035);
    expect(out.incomes[1]).not.toHaveProperty("depleteByYear");
    expect(out.incomes[2]).not.toHaveProperty("amountSource");
    expect(out.incomes[2]).not.toHaveProperty("depleteByYear");
    expect(out.incomes[3].amountSource).toBe("inheritedIraByYear");
    expect(out.incomes[3]).not.toHaveProperty("depleteByYear");
  });

  it("leaves an older withdrawal without a source, which reads as the entered amount", () => {
    const out = migrateHousehold(
      household([], [income({ id: "draw", kind: "retirementDraw" })]),
    );
    expect(out.incomes[0]).not.toHaveProperty("amountSource");
  });

  it("keeps the income table on an account withdrawal", () => {
    const out = migrateHousehold(
      household(
        [],
        [income({ id: "draw", kind: "retirementDraw", amountSource: "incomeTable" })],
      ),
    );
    expect(out.incomes[0].amountSource).toBe("incomeTable");
  });

  it("keeps the FIA income table on an account withdrawal", () => {
    const out = migrateHousehold(
      household(
        [],
        [income({ id: "draw", kind: "retirementDraw", amountSource: "levelIncome" })],
      ),
    );
    expect(out.incomes[0].amountSource).toBe("levelIncome");
  });

  it("drops it from incomes that aren't withdrawals, and bad values", () => {
    const out = migrateHousehold(
      household(
        [],
        [
          income({ id: "pen", kind: "pension", amountSource: "incomeTable" }),
          income({
            id: "draw",
            kind: "retirementDraw",
            amountSource: "table" as unknown as "incomeTable",
          }),
        ],
      ),
    );
    expect(out.incomes[0]).not.toHaveProperty("amountSource");
    expect(out.incomes[1]).not.toHaveProperty("amountSource");
  });
});

describe("migrateHousehold: survivorship setting", () => {
  it("keeps a setting that names someone in the plan", () => {
    const h = household([], []);
    h.survivorship = { personId: "p1", deathAge: 82 };
    expect(migrateHousehold(h).survivorship).toEqual({ personId: "p1", deathAge: 82 });
  });

  it("drops a setting for someone no longer in the plan, or a bad age", () => {
    const gone = household([], []);
    gone.survivorship = { personId: "nobody", deathAge: 82 };
    expect(migrateHousehold(gone)).not.toHaveProperty("survivorship");
    const bad = household([], []);
    bad.survivorship = { personId: "p1", deathAge: Number.NaN };
    expect(migrateHousehold(bad)).not.toHaveProperty("survivorship");
  });

  it("leaves older plans without one", () => {
    expect(migrateHousehold(household([], []))).not.toHaveProperty("survivorship");
  });
});

describe("migrateHousehold: sex and long-term care", () => {
  it("keeps male / female and drops anything else", () => {
    const h = household([], []);
    h.people = [
      { id: "p1", name: "A", sex: "female" },
      { id: "p2", name: "B", sex: "x" as unknown as "male" },
    ];
    const out = migrateHousehold(h);
    expect(out.people[0].sex).toBe("female");
    expect(out.people[1]).not.toHaveProperty("sex");
  });

  it("keeps valid care settings and drops a broken shape", () => {
    const ok = household([], []);
    ok.longTermCare = { who: "both", personId: "p1", careType: "nursing", inflation: 0.03, periods: [] };
    expect(migrateHousehold(ok).longTermCare?.who).toBe("both");
    const bad = household([], []);
    bad.longTermCare = { who: "all" } as unknown as typeof ok.longTermCare;
    expect(migrateHousehold(bad)).not.toHaveProperty("longTermCare");
  });
});

describe("chosen projection start year", () => {
  it("keeps a whole year and drops anything else", () => {
    const h = household([], []);
    expect(migrateHousehold({ ...h, assumptions: { ...h.assumptions, startYear: 2026 } }).assumptions.startYear).toBe(2026);
    expect(migrateHousehold({ ...h, assumptions: { ...h.assumptions, startYear: "soon" as unknown as number } }).assumptions.startYear).toBeUndefined();
  });
});

describe("property type", () => {
  it("keeps homestead and drops an unknown type (investment property)", () => {
    const h = household([], []);
    const re = (use: unknown) => ({ id: "r", label: "R", purchaseYear: 2020, purchasePrice: 1, marketValue: 1, appreciationRate: 0, depreciationYears: 27.5, use }) as unknown as RealEstate;
    expect(migrateHousehold({ ...h, realEstate: [re("homestead")] }).realEstate[0].use).toBe("homestead");
    expect(migrateHousehold({ ...h, realEstate: [re("castle")] }).realEstate[0].use).toBeUndefined();
  });
});

describe("property loans", () => {
  it("moves an older plan's mortgage fields into the loans list", () => {
    const h = household([], []);
    const re = { id: "r", label: "R", purchaseYear: 2020, purchasePrice: 1, marketValue: 1, appreciationRate: 0, depreciationYears: 27.5, mortgageBalance: 100_000, mortgageRate: 0.05, mortgageMonthlyPayment: 900 } as RealEstate;
    const out = migrateHousehold({ ...h, realEstate: [re] }).realEstate[0];
    expect(out.mortgageBalance).toBeUndefined();
    expect(out.loans).toHaveLength(1);
    expect(out.loans![0]).toMatchObject({ kind: "mortgage", balance: 100_000, rate: 0.05, monthlyPayment: 900 });
  });

  it("gives a property without a mortgage an empty list and drops bad loans", () => {
    const h = household([], []);
    const re = { id: "r", label: "R", purchaseYear: 2020, purchasePrice: 1, marketValue: 1, appreciationRate: 0, depreciationYears: 27.5 } as RealEstate;
    expect(migrateHousehold({ ...h, realEstate: [re] }).realEstate[0].loans).toEqual([]);
    const bad = { ...re, loans: [{ id: "x", kind: "boat" }, { id: "y", kind: "lineOfCredit", label: "L", balance: "a", rate: 0.07, drawEndYear: "z" }] } as unknown as RealEstate;
    const loans = migrateHousehold({ ...h, realEstate: [bad] }).realEstate[0].loans!;
    expect(loans.map((l) => l.id)).toEqual(["y"]);
    expect(loans[0].balance).toBe(0);
    expect(loans[0].drawEndYear).toBeUndefined();
  });
});


describe("migrateHousehold: Social Security analysis claims", () => {
  it("keeps well-formed claims for someone in the plan", () => {
    const h = household([], []);
    h.socialSecurityClaims = [{ id: "c1", personId: "p1", age: 70, monthlyAmount: 3800 }];
    expect(migrateHousehold(h).socialSecurityClaims).toEqual([
      { id: "c1", personId: "p1", age: 70, monthlyAmount: 3800 },
    ]);
  });

  it("drops claims for someone gone or with a bad age, and a broken list", () => {
    const h = household([], []);
    h.socialSecurityClaims = [
      { id: "c1", personId: "nobody", age: 70, monthlyAmount: 3800 },
      { id: "c2", personId: "p1", age: Number.NaN, monthlyAmount: 3800 },
      { id: "c3", personId: "p1", age: 67, monthlyAmount: 3000 },
    ];
    expect(migrateHousehold(h).socialSecurityClaims?.map((c) => c.id)).toEqual(["c3"]);
    const broken = household([], []);
    (broken as unknown as Record<string, unknown>).socialSecurityClaims = "x";
    expect(migrateHousehold(broken)).not.toHaveProperty("socialSecurityClaims");
  });

  it("leaves older plans without any", () => {
    expect(migrateHousehold(household([], []))).not.toHaveProperty("socialSecurityClaims");
  });
});

describe("migrateHousehold: car analysis", () => {
  it("keeps saved inputs and drops a broken shape", () => {
    const h = household([], []);
    (h as unknown as Record<string, unknown>).carDecision = { price: 40_000 };
    expect(migrateHousehold(h).carDecision).toEqual({ price: 40_000 });
    const broken = household([], []);
    (broken as unknown as Record<string, unknown>).carDecision = "x";
    expect(migrateHousehold(broken)).not.toHaveProperty("carDecision");
  });
});

describe("migrateHousehold: car loan and lump sums", () => {
  it("leaves older plans without a car loan", () => {
    expect(migrateHousehold(household([], []))).not.toHaveProperty("carLoan");
  });

  it("heals a saved car loan and drops a broken shape", () => {
    const h = household([], []);
    (h as unknown as Record<string, unknown>).carLoan = {
      principalBalance: 30_000,
      interestRate: "x",
      nextPaymentMonth: 2,
      nextPaymentYear: 2027,
      lumpSum: 5_000,
      lumpSumMonth: 13,
      lumpSumYear: 2027,
    };
    const loan = migrateHousehold(h).carLoan!;
    expect(loan).toMatchObject({ label: "", principalBalance: 30_000, interestRate: 0, lumpSum: 5_000 });
    expect(loan).not.toHaveProperty("lumpSumMonth");
    expect(loan).not.toHaveProperty("lumpSumYear");
    const broken = household([], []);
    (broken as unknown as Record<string, unknown>).carLoan = "x";
    expect(migrateHousehold(broken)).not.toHaveProperty("carLoan");
  });
});

describe("migrateHousehold: pay off or invest, and spending capacity", () => {
  it("keeps saved inputs and drops a broken shape", () => {
    const h = household([], []);
    const raw = h as unknown as Record<string, unknown>;
    raw.mortgagePayoff = { investmentReturn: 0.07, taxRate: 0.15 };
    raw.spendingCapacity = { endReserve: 100_000 };
    raw.retirementPayoff = { accountReturn: 0.06, lumpSumTaxRate: 0.32, monthlyTaxRate: 0.22 };
    const out = migrateHousehold(h);
    expect(out.retirementPayoff).toEqual({ accountReturn: 0.06, lumpSumTaxRate: 0.32, monthlyTaxRate: 0.22 });
    expect(out.mortgagePayoff).toEqual({ investmentReturn: 0.07, taxRate: 0.15 });
    expect(out.spendingCapacity).toEqual({ endReserve: 100_000 });
    const broken = household([], []);
    (broken as unknown as Record<string, unknown>).mortgagePayoff = 5;
    (broken as unknown as Record<string, unknown>).spendingCapacity = "x";
    (broken as unknown as Record<string, unknown>).retirementPayoff = 3;
    const healed = migrateHousehold(broken);
    expect(healed).not.toHaveProperty("retirementPayoff");
    expect(healed).not.toHaveProperty("mortgagePayoff");
    expect(healed).not.toHaveProperty("spendingCapacity");
  });
});

describe("migrateHousehold: fixed return by group", () => {
  it("keeps a real rate and drops anything else", () => {
    const h = household([], []);
    h.assumptions.rothFixedRate = 0.06;
    (h.assumptions as { investmentFixedRate?: unknown }).investmentFixedRate = "7%";
    const out = migrateHousehold(h);
    expect(out.assumptions.rothFixedRate).toBe(0.06);
    expect(out.assumptions).not.toHaveProperty("investmentFixedRate");
    expect(out.assumptions).not.toHaveProperty("retirementFixedRate");
  });
});

describe("migrateHousehold: missing account growth rates", () => {
  it("defaults tax-deferred and investment to 6%, Roth to 8%, others to 0", () => {
    const h = household(
      [
        account({ id: "ira", kind: "retirementTaxable", growthRate: undefined as never }),
        account({ id: "brk", kind: "investment", growthRate: undefined as never }),
        account({ id: "roth", kind: "rothTaxFree", growthRate: undefined as never }),
        account({ id: "sav", kind: "savings", growthRate: undefined as never }),
        account({ id: "kept", kind: "retirementTaxable", growthRate: 0.05 }),
      ],
      [],
    );
    const rates = Object.fromEntries(
      migrateHousehold(h).accounts.map((a) => [a.id, a.growthRate]),
    );
    expect(rates).toEqual({ ira: 0.06, brk: 0.06, roth: 0.08, sav: 0, kept: 0.05 });
  });
});

describe("migrateHousehold: college analysis", () => {
  it("keeps saved inputs and drops a broken shape", () => {
    const h = household([], []);
    (h as unknown as Record<string, unknown>).college = { annualCost: 40_000 };
    expect(migrateHousehold(h).college).toEqual({ annualCost: 40_000 });
    const broken = household([], []);
    (broken as unknown as Record<string, unknown>).college = "x";
    expect(migrateHousehold(broken)).not.toHaveProperty("college");
    expect(migrateHousehold(household([], []))).not.toHaveProperty("college");
  });
});

describe("migrateHousehold: state move analysis", () => {
  it("keeps a known destination and drops anything else", () => {
    const h = household([], []);
    (h as unknown as Record<string, unknown>).stateMove = { toState: "NC" };
    expect(migrateHousehold(h).stateMove).toEqual({ toState: "NC" });
    const broken = household([], []);
    (broken as unknown as Record<string, unknown>).stateMove = { toState: "ZZ" };
    expect(migrateHousehold(broken)).not.toHaveProperty("stateMove");
    expect(migrateHousehold(household([], []))).not.toHaveProperty("stateMove");
  });
});

describe("migrateHousehold: reverse mortgage analysis", () => {
  it("keeps saved inputs and drops a broken shape", () => {
    const h = household([], []);
    (h as unknown as Record<string, unknown>).reverseMortgage = { noteRate: 0.07 };
    expect(migrateHousehold(h).reverseMortgage).toEqual({ noteRate: 0.07 });
    const broken = household([], []);
    (broken as unknown as Record<string, unknown>).reverseMortgage = 5;
    expect(migrateHousehold(broken)).not.toHaveProperty("reverseMortgage");
    expect(migrateHousehold(household([], []))).not.toHaveProperty("reverseMortgage");
  });
});
