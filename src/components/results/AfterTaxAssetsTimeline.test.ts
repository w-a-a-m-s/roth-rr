import { describe, expect, it } from "vitest";
import { SAMPLE_HOUSEHOLD } from "@/lib/config/sampleData";
import { calculate } from "@/lib/calculate";
import { primaryRmdAge } from "@/lib/domain/rmd";
import { primaryPersonId } from "@/lib/engine/project";
import { FALLBACK_REFERENCE_DATA } from "@/lib/externalData/fallback";
import {
  buildAfterTaxAssetsTimelinePoints,
  jumpOptions,
  jumpYear,
} from "./AfterTaxAssetsTimeline";

describe("buildAfterTaxAssetsTimelinePoints", () => {
  it("pairs with-conversion, no-conversion, and delta for each year", () => {
    const household = SAMPLE_HOUSEHOLD;
    const comparison = calculate(household);
    const primaryId = primaryPersonId(household);
    const rmdAge = primaryRmdAge(household);
    const points = buildAfterTaxAssetsTimelinePoints(
      household,
      comparison.roth.rows,
      comparison.baseline.rows,
      FALLBACK_REFERENCE_DATA,
      primaryId,
    );

    expect(points.length).toBe(comparison.roth.rows.length);
    for (const point of points) {
      expect(point.delta).toBeCloseTo(
        point.withConversion - point.noConversion,
        6,
      );
      expect(point.preTaxDelta).toBeCloseTo(
        point.preTaxWithConversion - point.preTaxNoConversion,
        6,
      );
    }

    const rmdPoint = points.find((point) => point.isRmd);
    expect(rmdPoint).toBeDefined();
    expect(rmdPoint!.age).toBe(rmdAge);
    expect(rmdPoint!.withConversion).toBeCloseTo(
      comparison.roth.totals.afterTaxAssetsAtRmd,
      6,
    );
    expect(rmdPoint!.noConversion).toBeCloseTo(
      comparison.baseline.totals.afterTaxAssetsAtRmd,
      6,
    );
    expect(rmdPoint!.delta).toBeCloseTo(
      comparison.deltas.afterTaxAssetsAtRmd,
      6,
    );
    expect(rmdPoint!.preTaxWithConversion).toBeCloseTo(
      comparison.roth.totals.preTaxAssetsAtRmd,
      6,
    );
    expect(rmdPoint!.preTaxNoConversion).toBeCloseTo(
      comparison.baseline.totals.preTaxAssetsAtRmd,
      6,
    );
  });

  it("marks the long-term care years", () => {
    const household = SAMPLE_HOUSEHOLD;
    const primaryId = primaryPersonId(household);
    const person = household.people.find((p) => p.id === primaryId)!;
    const startAge = 80;
    const comparison = calculate(household, undefined, {
      longTermCare: {
        who: "one",
        personId: primaryId,
        careType: "home",
        inflation: 0.03,
        periods: [{ personId: primaryId, startAge, years: 2 }],
      },
    });
    const points = buildAfterTaxAssetsTimelinePoints(
      household,
      comparison.roth.rows,
      comparison.baseline.rows,
      FALLBACK_REFERENCE_DATA,
      primaryId,
    );
    const first = person.birthYear! + startAge;
    expect(points.filter((p) => p.isCare).map((p) => p.year)).toEqual([first, first + 1]);
    const plain = buildAfterTaxAssetsTimelinePoints(
      household,
      calculate(household).roth.rows,
      calculate(household).baseline.rows,
      FALLBACK_REFERENCE_DATA,
      primaryId,
    );
    expect(plain.some((p) => p.isCare)).toBe(false);
  });
});

describe("Jump to", () => {
  const points = [
    { year: 2041, age: 84, isCare: false },
    { year: 2042, age: 85, isCare: true },
    { year: 2043, age: 86, isCare: true },
  ];

  it("puts Long-term care first and marks the care years", () => {
    expect(jumpOptions(points)).toEqual([
      { value: "ltc", label: "Long-term care · 2042" },
      { value: "2041", label: "2041 · age 84" },
      { value: "2042", label: "2042 · age 85 · care" },
      { value: "2043", label: "2043 · age 86 · care" },
    ]);
    expect(jumpYear("ltc", points)).toBe(2042);
    expect(jumpYear("2043", points)).toBe(2043);
  });

  it("lists only the years with no care", () => {
    const plain = points.map((p) => ({ ...p, isCare: false }));
    expect(jumpOptions(plain).map((o) => o.value)).toEqual(["2041", "2042", "2043"]);
    expect(jumpYear("ltc", plain)).toBeUndefined();
  });
});
