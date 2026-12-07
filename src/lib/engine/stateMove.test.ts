import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Account, Household, RealEstate } from "@/lib/domain/types";
import { calculate } from "@/lib/calculate";
import { CREDITOR_PROTECTION } from "@/lib/config/creditorProtection";
import { US_STATE_CODES } from "@/lib/config/stateTax";
import {
  compareStateMove,
  exposedAmount,
  protectableAssets,
  protectionFor,
  stateMoveDestination,
} from "@/lib/engine/stateMove";

const here = path.dirname(fileURLToPath(import.meta.url));
/** The golden case's plan, moved back home to Florida. */
const floridaPlan = (): Household => {
  const raw = JSON.parse(
    fs.readFileSync(path.join(here, "golden/cases/state-move-nc.json"), "utf8"),
  ) as { household: Household };
  return { ...raw.household, residenceState: "FL" };
};

const account = (patch: Partial<Account>): Account =>
  ({ id: "a", label: "A", ownerId: "p", kind: "retirementTaxable", balance: 100_000, growthRate: 0.06, deposits: [], ...patch }) as Account;

const home = (patch: Partial<RealEstate> = {}): RealEstate =>
  ({
    id: "home",
    label: "Home",
    purchaseYear: 2010,
    purchasePrice: 300_000,
    marketValue: 600_000,
    appreciationRate: 0.03,
    depreciationYears: 27.5,
    use: "homestead",
    loans: [{ id: "m", kind: "mortgage", label: "Mortgage", balance: 100_000, rate: 0.05 }],
    ...patch,
  }) as RealEstate;

const plan = (patch: Partial<Household>): Household =>
  ({ ...floridaPlan(), accounts: [], realEstate: [], insurance: [], businesses: [], ...patch }) as Household;

describe("state move: creditor protection", () => {
  it("has rules for every state and DC", () => {
    for (const code of US_STATE_CODES) expect(CREDITOR_PROTECTION[code]).toBeDefined();
  });

  it("counts limited protection as exposed and caps the rest", () => {
    expect(exposedAmount(50_000, { level: "full" })).toBe(0);
    expect(exposedAmount(50_000, { level: "capped", cap: 20_000 })).toBe(30_000);
    expect(exposedAmount(50_000, { level: "capped", cap: 80_000 })).toBe(0);
    expect(exposedAmount(50_000, { level: "limited", note: "x" })).toBe(50_000);
    expect(exposedAmount(50_000, { level: "none" })).toBe(50_000);
  });

  it("groups accounts, home equity and cash value", () => {
    const h = plan({
      accounts: [
        account({ id: "ira", retirementType: "ira" }),
        account({ id: "k", retirementType: "401k" }),
        account({ id: "drop", retirementType: "drop" }),
        account({ id: "roth", kind: "rothTaxFree" }),
        account({ id: "brk", kind: "investment" }),
        account({ id: "ann", kind: "annuity" }),
      ],
      realEstate: [home()],
      insurance: [{ id: "life", kind: "life", label: "Whole life", insuredId: "p", policyType: "permanent", faceAmount: 500_000, cashValue: 40_000 }] as Household["insurance"],
    });
    expect(protectableAssets(h).map((a) => [a.id, a.category, a.value])).toEqual([
      ["ira", "ira", 100_000],
      ["k", "erisaPlan", 100_000],
      ["drop", "governmentPlan", 100_000],
      ["roth", "roth", 100_000],
      ["brk", "taxable", 100_000],
      ["ann", "annuity", 100_000],
      ["home", "homestead", 500_000],
      ["life", "lifeCashValue", 40_000],
    ]);
  });

  it("Florida protects everything but the brokerage; Georgia caps the home", () => {
    const h = plan({
      accounts: [account({ id: "ira", retirementType: "ira" }), account({ id: "brk", kind: "investment" }), account({ id: "ann", kind: "annuity" })],
      realEstate: [home()],
    });
    const fl = protectionFor(h, "FL");
    expect(fl.total).toBe(800_000);
    expect(fl.exposed).toBe(100_000);
    const ga = protectionFor(h, "GA");
    // Brokerage $100k, annuity $100k (support only), home $500k over $21,500.
    expect(ga.exposed).toBe(100_000 + 100_000 + 478_500);
    expect(ga.protectedShare).toBeCloseTo(121_500 / 800_000, 10);
  });

  it("shares one IRA cap between the IRA and the Roth (Nevada, $500k)", () => {
    const h = plan({
      accounts: [
        account({ id: "ira", retirementType: "ira", balance: 400_000 }),
        account({ id: "roth", kind: "rothTaxFree", balance: 300_000 }),
      ],
    });
    const nv = protectionFor(h, "NV");
    expect(nv.rows.map((r) => r.exposed)).toEqual([0, 200_000]);
  });
});

describe("state move: taxes", () => {
  it("a Florida pension plan moved to North Carolina pays NC tax every year and leaves less", () => {
    const h = floridaPlan();
    const from = calculate(h);
    const to = calculate({ ...h, residenceState: "NC" });
    const r = compareStateMove(h, "NC", from, to);
    expect(r.fromState).toBe("FL");
    expect(from.roth.totals.stateTaxesTotal).toBe(0);
    const stateTax = r.taxes.roth.find((m) => m.key === "stateTaxesTotal")!;
    expect(stateTax.to).toBeCloseTo(to.roth.totals.stateTaxesTotal, 6);
    expect(stateTax.difference).toBeGreaterThan(0);
    // The year table adds up to the lifetime difference.
    const sum = r.byYear.roth.reduce((s, y) => s + y.difference, 0);
    expect(sum).toBeCloseTo(stateTax.difference, 4);
    expect(r.byYear.roth.every((y) => y.from === 0 && y.to > 0)).toBe(true);
    const inheritance = r.taxes.roth.find((m) => m.key === "inheritanceFinal")!;
    expect(inheritance.difference).toBeLessThan(0);
    // Governmental plans and the Roth IRA are protected in both states.
    expect(r.protection.from.exposed).toBe(0);
    expect(r.protection.to.exposed).toBe(0);
  });

  it("opens on the saved destination, else Texas (Florida from Texas)", () => {
    expect(stateMoveDestination(plan({}))).toBe("TX");
    expect(stateMoveDestination(plan({ residenceState: "TX" }))).toBe("FL");
    expect(stateMoveDestination(plan({ stateMove: { toState: "NC" } }))).toBe("NC");
    expect(stateMoveDestination(plan({ stateMove: { toState: "FL" } }))).toBe("TX");
  });
});
