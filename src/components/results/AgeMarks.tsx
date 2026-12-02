import type { Person } from "@/lib/domain/types";
import { personRmdAge } from "@/lib/domain/rmd";
import { careExpenseKey } from "@/lib/domain/longTermCare";

export type AgeMark = "retires" | "rmd" | "both" | "care";

/**
 * Retirement year in green, first RMD year in the RMD amber, both in amber
 * with a green rule, and each long-term care year in purple.
 */
export const MARK_CELL: Record<AgeMark, string> = {
  retires: "bg-[#2F7D57] text-white",
  rmd: "bg-[#F2C14E] text-[#14243D]",
  both: "bg-[#F2C14E] text-[#14243D] shadow-[inset_0_-4px_0_#2F7D57]",
  care: "bg-[#6B4C9A] text-white",
};

export const MARK_LABEL: Record<AgeMark, string> = {
  retires: "Retires",
  rmd: "1st RMD",
  both: "Retires · 1st RMD",
  care: "In care",
};

/** Calendar year of a person's first RMD (birth year + RMD age), if known. */
export function firstRmdYear(person: Pick<Person, "birthYear">): number | undefined {
  const age = personRmdAge(person);
  if (age == null || person.birthYear == null) return undefined;
  return person.birthYear + age;
}

/** Years a person is in long-term care in these rows (they carry a care cost). */
export function careYears(
  rows: { calendarYear: number; expenseMonthly: Record<string, number> }[],
  personId: string,
): number[] {
  const key = careExpenseKey(personId);
  return rows.filter((r) => (r.expenseMonthly[key] ?? 0) > 0).map((r) => r.calendarYear);
}

/**
 * Whether a person is in long-term care, retires or takes a first RMD in
 * `year`. Care wins: it marks every year of the stay.
 */
export function ageMark(
  marks: { retireYear?: number; rmdYear?: number; careYears?: number[] },
  year: number,
): AgeMark | null {
  if (marks.careYears?.includes(year)) return "care";
  const retires = marks.retireYear === year;
  const rmd = marks.rmdYear === year;
  if (retires && rmd) return "both";
  if (retires) return "retires";
  if (rmd) return "rmd";
  return null;
}

/** Small tag under a highlighted age. */
export function MarkTag({ mark }: { mark: AgeMark }) {
  return (
    <span className="block text-[10.5px] font-semibold uppercase tracking-wide">
      {MARK_LABEL[mark]}
    </span>
  );
}

export function MarkLegend({ className = "", care = false }: { className?: string; care?: boolean }) {
  return (
    <div
      className={`flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] font-semibold text-[#1B365D] ${className}`}
    >
      <span className="inline-flex items-center gap-1.5">
        <span aria-hidden className="inline-block h-3 w-3 rounded-sm bg-[#2F7D57]" />
        Retirement year
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span aria-hidden className="inline-block h-3 w-3 rounded-sm bg-[#F2C14E]" />
        First RMD year
      </span>
      {care ? (
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="inline-block h-3 w-3 rounded-sm bg-[#6B4C9A]" />
          Long-term care
        </span>
      ) : null}
    </div>
  );
}
