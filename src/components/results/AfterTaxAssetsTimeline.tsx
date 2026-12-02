"use client";

import { useRef, useState } from "react";
import type { Household } from "@/lib/domain/types";
import { primaryRmdAge } from "@/lib/domain/rmd";
import {
  formatAxisCurrency,
  formatSignedAxisCurrency,
} from "@/components/results/chartUtils";
import { afterTaxAssets, preTaxAssets } from "@/lib/engine/runScenario";
import type { ProjectionRow } from "@/lib/engine/types";
import type { ReferenceData } from "@/lib/externalData/types";
import { formatCurrency, formatSignedCurrency } from "@/lib/format";
import { DualScroll } from "@/components/results/DualScroll";
import { Select } from "@/components/ui/inputs";
import { careMonthly } from "@/components/results/incomeLabels";
import { CARE_SHADE_COLOR } from "@/components/results/chartUtils";

/** Long-term care years: purple year and age cells, a light purple tint on the amounts. */
const CARE_HEAD = "bg-[#6B4C9A] text-white";
const CARE_CELL = "bg-[#EFEAF6]";

const STICKY_LABEL =
  "sticky left-0 z-10 min-w-[7.75rem] whitespace-nowrap bg-white px-2 py-1 text-left text-[11px] font-bold text-muted-3";

export type AfterTaxAssetsTimelinePoint = {
  year: number;
  age: number;
  withConversion: number;
  noConversion: number;
  delta: number;
  preTaxWithConversion: number;
  preTaxNoConversion: number;
  preTaxDelta: number;
  isRmd: boolean;
  /** Someone is in long-term care this year (the Long-term care analysis). */
  isCare: boolean;
};

export function buildAfterTaxAssetsTimelinePoints(
  household: Household,
  rothRows: ProjectionRow[],
  baselineRows: ProjectionRow[],
  refs: ReferenceData,
  primaryId: string,
): AfterTaxAssetsTimelinePoint[] {
  const rmdAge = primaryRmdAge(household);
  const baselineByYear = new Map(
    baselineRows.map((row) => [row.calendarYear, row]),
  );
  return rothRows.flatMap((row) => {
    const baseline = baselineByYear.get(row.calendarYear);
    if (!baseline) return [];
    const withConversion = afterTaxAssets(row);
    const noConversion = afterTaxAssets(baseline);
    const preTaxWithConversion = preTaxAssets(row);
    const preTaxNoConversion = preTaxAssets(baseline);
    return [
      {
        year: row.calendarYear,
        age: row.ages[primaryId],
        withConversion,
        noConversion,
        delta: withConversion - noConversion,
        preTaxWithConversion,
        preTaxNoConversion,
        preTaxDelta: preTaxWithConversion - preTaxNoConversion,
        isRmd: rmdAge != null && row.ages[primaryId] === rmdAge,
        isCare: careMonthly(baseline.expenseMonthly) > 0,
      },
    ];
  });
}

/** "Jump to" value for the first long-term care year. */
const JUMP_CARE = "ltc";

/**
 * The table's Jump to menu: "Long-term care" first when the plan has care
 * years, then every year with the main person's age (care years say so).
 */
export function jumpOptions(
  points: Pick<AfterTaxAssetsTimelinePoint, "year" | "age" | "isCare">[],
): { value: string; label: string }[] {
  const firstCare = points.find((p) => p.isCare);
  const years = points.map((p) => {
    const age = Number.isFinite(p.age) ? ` · age ${p.age}` : "";
    return { value: String(p.year), label: `${p.year}${age}${p.isCare ? " · care" : ""}` };
  });
  if (!firstCare) return years;
  return [{ value: JUMP_CARE, label: `Long-term care · ${firstCare.year}` }, ...years];
}

/** The calendar year a Jump to value stands for. */
export function jumpYear(
  value: string,
  points: Pick<AfterTaxAssetsTimelinePoint, "year" | "isCare">[],
): number | undefined {
  if (value === JUMP_CARE) return points.find((p) => p.isCare)?.year;
  const year = Number(value);
  return Number.isFinite(year) ? year : undefined;
}

export function AfterTaxAssetsTimeline({
  rothRows,
  baselineRows,
  household,
  refs,
  primaryId,
  single = false,
}: {
  rothRows: ProjectionRow[];
  baselineRows: ProjectionRow[];
  household: Household;
  refs: ReferenceData;
  primaryId: string;
  /** Only the no-conversion row (no With conversion or Impact rows). */
  single?: boolean;
}) {
  const primaryName =
    household.people.find((p) => p.id === primaryId)?.name?.trim() || "Age";
  const points = buildAfterTaxAssetsTimelinePoints(
    household,
    rothRows,
    baselineRows,
    refs,
    primaryId,
  );

  const tableRef = useRef<HTMLTableElement>(null);
  const [jump, setJump] = useState<string>(String(points[0]?.year ?? ""));
  const [scrollLeft, setScrollLeft] = useState<number | undefined>(undefined);

  if (points.length === 0) return null;
  const options = jumpOptions(points);
  const value = options.some((o) => o.value === jump) ? jump : options[0].value;

  const onJump = (next: string) => {
    setJump(next);
    const year = jumpYear(next, points);
    const table = tableRef.current;
    if (year == null || !table) return;
    const cell = table.querySelector<HTMLElement>(`[data-year="${year}"]`);
    const label = table.querySelector<HTMLElement>("th");
    if (!cell) return;
    // Put the year right after the sticky label column.
    setScrollLeft(Math.max(0, cell.offsetLeft - (label?.offsetWidth ?? 0)));
  };

  return (
    <div className="rounded-2xl border border-border bg-white px-5 py-[18px]">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h3 className="m-0 text-[14.5px] font-bold text-foreground">
          Assets after and before tax
        </h3>
        <div className="flex items-center gap-2 text-[12.5px] font-semibold text-muted-2">
          <label htmlFor="after-tax-jump">Jump to</label>
          <span className="w-[230px]">
            <Select id="after-tax-jump" value={value} onChange={onJump} options={options} />
          </span>
        </div>
      </div>
      {points.some((p) => p.isCare) ? (
        <p className="m-0 mb-2 inline-flex items-center gap-1.5 text-[11.5px] text-muted">
          <span
            className="h-2.5 w-2.5 shrink-0 rounded-sm"
            style={{ backgroundColor: CARE_SHADE_COLOR }}
            aria-hidden
          />
          Long-term care years
        </p>
      ) : null}
      <DualScroll className="pb-1" scrollLeft={scrollLeft}>
        <table ref={tableRef} className="border-collapse text-center text-sm">
          <tbody>
            <tr>
              <th className={STICKY_LABEL} title={primaryName}>
                {primaryName}
              </th>
              {points.map((point) => (
                <td
                  key={`age-${point.year}`}
                  className={`min-w-[76px] px-1 py-1 text-[10.5px] font-semibold tabular-nums ${
                    point.isCare
                      ? CARE_HEAD
                      : point.isRmd
                        ? "bg-warning-bg text-warning-rmd-text"
                        : "text-muted-2"
                  }`}
                >
                  {point.age}
                </td>
              ))}
            </tr>
            <tr>
              <th className={STICKY_LABEL}>Year</th>
              {points.map((point) => (
                <td
                  key={`year-${point.year}`}
                  data-year={point.year}
                  className={`min-w-[76px] px-1 py-1 text-[11px] font-bold tabular-nums ${
                    point.isCare
                      ? CARE_HEAD
                      : point.isRmd
                        ? "bg-warning-bg text-warning-rmd-text"
                        : "text-muted-3"
                  }`}
                  title={`${point.year} (${primaryName} age ${point.age})`}
                >
                  {point.year}
                </td>
              ))}
            </tr>
            <AssetRows
              heading="After tax"
              points={points}
              primaryName={primaryName}
              single={single}
              withConversion={(point) => point.withConversion}
              noConversion={(point) => point.noConversion}
              delta={(point) => point.delta}
            />
            <AssetRows
              heading="Before tax"
              points={points}
              primaryName={primaryName}
              single={single}
              withConversion={(point) => point.preTaxWithConversion}
              noConversion={(point) => point.preTaxNoConversion}
              delta={(point) => point.preTaxDelta}
            />
          </tbody>
        </table>
      </DualScroll>
    </div>
  );
}

type PointValue = (point: AfterTaxAssetsTimelinePoint) => number;

/** One block of rows (after or before tax) under its own heading. */
function AssetRows({
  heading,
  points,
  primaryName,
  single,
  withConversion,
  noConversion,
  delta,
}: {
  heading: string;
  points: AfterTaxAssetsTimelinePoint[];
  primaryName: string;
  single: boolean;
  withConversion: PointValue;
  noConversion: PointValue;
  delta: PointValue;
}) {
  const lower = heading.toLowerCase();
  return (
    <>
      <tr>
        <th
          className="sticky left-0 z-10 whitespace-nowrap bg-white px-2 pt-3 pb-1 text-left text-[11px] font-extrabold uppercase tracking-[0.04em] text-foreground"
        >
          {heading}
        </th>
        <td colSpan={points.length} className="border-b border-border-subtle" />
      </tr>
      {single ? null : (
        <AmountRow
          label="With conversion"
          points={points}
          value={withConversion}
          format={formatAxisCurrency}
          title={(point) =>
            cellTitle(primaryName, point, `With conversion, ${lower}`, withConversion(point))
          }
        />
      )}
      <AmountRow
        label="No conversion"
        points={points}
        value={noConversion}
        format={formatAxisCurrency}
        title={(point) =>
          cellTitle(primaryName, point, `No conversion, ${lower}`, noConversion(point))
        }
      />
      {single ? null : (
        <AmountRow
          label="Impact"
          points={points}
          value={delta}
          format={formatSignedAxisCurrency}
          title={(point) =>
            cellTitle(primaryName, point, `Impact, ${lower}`, delta(point), formatSignedCurrency)
          }
          colorClass={(point) => deltaColor(delta(point))}
        />
      )}
    </>
  );
}

function AmountRow({
  label,
  points,
  value,
  format,
  title,
  colorClass,
}: {
  label: string;
  points: AfterTaxAssetsTimelinePoint[];
  value: (point: AfterTaxAssetsTimelinePoint) => number;
  format: (amount: number) => string;
  title: (point: AfterTaxAssetsTimelinePoint) => string;
  colorClass?: (point: AfterTaxAssetsTimelinePoint) => string;
}) {
  return (
    <tr>
      <th className={STICKY_LABEL}>{label}</th>
      {points.map((point) => {
        const amount = value(point);
        const tone = colorClass?.(point);
        return (
          <td
            key={`${label}-${point.year}`}
            className={`min-w-[76px] px-1 py-1 text-[12px] font-semibold tabular-nums ${
              point.isCare ? CARE_CELL : point.isRmd ? "bg-warning-bg" : ""
            } ${tone ?? (point.isRmd && !point.isCare ? "text-warning-rmd-text" : "text-foreground")}`}
            title={title(point)}
          >
            {format(amount)}
          </td>
        );
      })}
    </tr>
  );
}

function cellTitle(
  primaryName: string,
  point: AfterTaxAssetsTimelinePoint,
  label: string,
  amount: number,
  format: (value: number) => string = formatCurrency,
): string {
  return `${point.year} (${primaryName} age ${point.age}): ${label} ${format(amount)}`;
}

function deltaColor(delta: number): string {
  if (Math.abs(delta) < 1) return "text-muted-3";
  return delta > 0 ? "text-success" : "text-danger";
}
