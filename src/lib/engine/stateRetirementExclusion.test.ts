import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Household } from "@/lib/domain/types";
import { calculate } from "@/lib/calculate";
import { STATE_RETIREMENT_EXCLUSIONS } from "@/lib/config/stateRetirementExclusions";
import { stateRetirementExclusion } from "@/lib/engine/stateRetirementExclusion";

const person = (age: number, pension = 0, distributions = 0, socialSecurity = 0) => ({
  age,
  pension,
  distributions,
  socialSecurity,
});

describe("stateRetirementExclusion", () => {
  it("no rule excludes nothing", () => {
    expect(stateRetirementExclusion(undefined, [person(70, 40_000)], 0, "single")).toBe(0);
  });

  it("Illinois excludes every pension and distribution dollar", () => {
    const il = STATE_RETIREMENT_EXCLUSIONS.IL;
    expect(stateRetirementExclusion(il, [person(50, 40_000, 100_000)], 500_000, "single")).toBe(140_000);
  });

  it("Georgia's limit steps up with age and is shared across both kinds", () => {
    const ga = STATE_RETIREMENT_EXCLUSIONS.GA;
    expect(stateRetirementExclusion(ga, [person(61, 40_000, 40_000)], 0, "single")).toBe(0);
    expect(stateRetirementExclusion(ga, [person(63, 40_000, 40_000)], 0, "single")).toBe(35_000);
    expect(stateRetirementExclusion(ga, [person(66, 40_000, 40_000)], 0, "single")).toBe(65_000);
    // Per person: a couple at 66 each gets their own $65,000.
    expect(
      stateRetirementExclusion(ga, [person(66, 40_000, 40_000), person(66, 0, 30_000)], 0, "mfj"),
    ).toBe(95_000);
  });

  it("Alabama exempts the pension in full and $6,000 of distributions at 65+", () => {
    const al = STATE_RETIREMENT_EXCLUSIONS.AL;
    expect(stateRetirementExclusion(al, [person(64, 40_000, 50_000)], 0, "single")).toBe(40_000);
    expect(stateRetirementExclusion(al, [person(65, 40_000, 50_000)], 0, "single")).toBe(46_000);
  });

  it("Maine's limit shrinks by Social Security", () => {
    const me = STATE_RETIREMENT_EXCLUSIONS.ME;
    expect(stateRetirementExclusion(me, [person(70, 40_000, 0, 20_000)], 0, "single")).toBe(15_000);
    expect(stateRetirementExclusion(me, [person(70, 40_000, 0, 40_000)], 0, "single")).toBe(0);
  });

  it("New Jersey caps a couple at $150,000 and phases out from $100,000 to $150,000", () => {
    const nj = STATE_RETIREMENT_EXCLUSIONS.NJ;
    const couple = [person(65, 90_000), person(65, 90_000)];
    expect(stateRetirementExclusion(nj, couple, 90_000, "mfj")).toBe(150_000);
    expect(stateRetirementExclusion(nj, couple, 125_000, "mfj")).toBe(75_000);
    expect(stateRetirementExclusion(nj, couple, 150_000, "mfj")).toBe(0);
  });

  it("Virginia's age deduction is cut dollar for dollar above $50,000 single", () => {
    const va = STATE_RETIREMENT_EXCLUSIONS.VA;
    expect(stateRetirementExclusion(va, [person(66, 30_000)], 50_000, "single")).toBe(12_000);
    expect(stateRetirementExclusion(va, [person(66, 30_000)], 56_000, "single")).toBe(6_000);
    expect(stateRetirementExclusion(va, [person(66, 30_000)], 70_000, "single")).toBe(0);
  });
});

const here = path.dirname(fileURLToPath(import.meta.url));
const plan = (state: Household["residenceState"]): Household => {
  const raw = JSON.parse(
    fs.readFileSync(path.join(here, "golden/cases/state-move-nc.json"), "utf8"),
  ) as { household: Household };
  return { ...raw.household, residenceState: state };
};

describe("projection: state retirement exclusion", () => {
  it("Illinois leaves the pension and conversions out of state income", () => {
    const c = calculate(plan("IL"));
    const row = c.roth.rows[0];
    const pension = 3_353 * 12;
    expect(row.stateRetirementExclusion).toBeCloseTo(pension + row.conversion, 2);
    // Only the rental income is left (Illinois doesn't tax Social Security).
    expect(row.stateGrossTaxableIncome).toBeCloseTo(554 * 12, 2);
  });

  it("North Carolina has no exclusion, so nothing changes there", () => {
    const c = calculate(plan("NC"));
    expect(c.roth.rows.every((r) => r.stateRetirementExclusion === 0)).toBe(true);
  });

  it("an exclusion lowers lifetime state tax against the same plan without one", () => {
    const il = calculate(plan("IL")).roth.totals.stateTaxesTotal;
    const nc = calculate(plan("NC")).roth.totals.stateTaxesTotal;
    expect(il).toBeLessThan(nc / 3);
  });

  it("Alabama excludes the pension and $6,000 of the conversion at 65+", () => {
    const row = calculate(plan("AL")).roth.rows[0];
    expect(row.ages[Object.keys(row.ages)[0]]).toBeGreaterThanOrEqual(65);
    expect(row.stateRetirementExclusion).toBeCloseTo(3_353 * 12 + Math.min(6_000, row.conversion), 2);
  });
});
