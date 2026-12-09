"use client";

import type { LeftoverInvestment, LeftoverStart } from "@/lib/domain/types";
import { LEFTOVER_INVESTMENT_RATE } from "@/lib/config/defaults";
import { formatPercent } from "@/lib/format";
import { usePlanAccess } from "@/components/plan/usePlanAccess";
import { useHousehold, useScenario } from "@/store/useScenario";

const OPTIONS: { key: LeftoverInvestment | "none"; label: string; help: string }[] = [
  {
    key: "none",
    label: "Not invested",
    help: "Income left over after expenses isn't saved, so it's not in the assets or the inheritance.",
  },
  {
    key: "sp500",
    label: `S&P 500 · ${formatPercent(LEFTOVER_INVESTMENT_RATE.sp500)}`,
    help: "Each year's leftover money is added to one S&P 500 account growing 8% a year. A year that spends more than its income draws it, and the gain sold is taxed. Gains left at death aren't taxed.",
  },
  {
    key: "moneyMarket",
    label: `Money market · ${formatPercent(LEFTOVER_INVESTMENT_RATE.moneyMarket)}`,
    help: "Each year's leftover money is added to one money market account paying 3.3% a year. The interest is taxed every year. A year that spends more than its income draws it.",
  },
];

const START_OPTIONS: { key: LeftoverStart; label: string; help: string }[] = [
  {
    key: "planStart",
    label: "Plan start",
    help: "Leftover money is saved from the first year of the plan.",
  },
  {
    key: "retirement",
    label: "Retirement",
    help: "Leftover money is saved from the first retirement year. Years before it aren't saved.",
  },
];

const segmentClass = (active: boolean) =>
  `h-[30px] whitespace-nowrap rounded-[7px] px-3 text-[12.5px] font-bold transition disabled:cursor-not-allowed ${
    active ? "bg-white text-foreground shadow-sm" : "bg-transparent text-muted-2"
  }`;

/** Where the plan saves each year's leftover money (income above expenses). */
export function LeftoverToggle() {
  // Missing reads as not invested, which is what the engine does with it.
  const assumptions = useHousehold().assumptions;
  const choice = assumptions.leftoverInvestment ?? "none";
  // Missing reads as the plan start, which is what the engine does with it.
  const start = assumptions.leftoverStart ?? "planStart";
  const setAssumptions = useScenario((s) => s.setAssumptions);
  const { readOnly } = usePlanAccess();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-[12.5px] font-semibold text-muted-2">Leftover money</span>
      <div role="group" aria-label="Leftover money" className="inline-flex rounded-[9px] bg-segment p-[3px]">
        {OPTIONS.map(({ key, label, help }) => (
          <button
            key={key}
            type="button"
            title={help}
            disabled={readOnly}
            aria-pressed={choice === key}
            onClick={() => setAssumptions({ leftoverInvestment: key })}
            className={segmentClass(choice === key)}
          >
            {label}
          </button>
        ))}
      </div>
      {choice !== "none" && (
        <>
          <span className="text-[12.5px] font-semibold text-muted-2">starts at</span>
          <div
            role="group"
            aria-label="Leftover money starts at"
            className="inline-flex rounded-[9px] bg-segment p-[3px]"
          >
            {START_OPTIONS.map(({ key, label, help }) => (
              <button
                key={key}
                type="button"
                title={help}
                disabled={readOnly}
                aria-pressed={start === key}
                onClick={() => setAssumptions({ leftoverStart: key })}
                className={segmentClass(start === key)}
              >
                {label}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
