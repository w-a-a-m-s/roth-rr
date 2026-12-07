"use client";

import { useMemo, useState, type ReactNode } from "react";
import type { Household, UsStateCode } from "@/lib/domain/types";
import type { Comparison } from "@/lib/engine/types";
import type { ReferenceData } from "@/lib/externalData/types";
import { calculate } from "@/lib/calculate";
import {
  ASSET_CATEGORY_LABELS,
  compareStateMove,
  protectionFor,
  stateMoveDestination,
  type StateMoveMetric,
  type StateMoveResult,
  type StateProtection,
  type StateTaxYear,
} from "@/lib/engine/stateMove";
import {
  CREDITOR_PROTECTION,
  CREDITOR_PROTECTION_REVIEWED_AT,
  WAGE_SHIELD_LABELS,
  type Shield,
} from "@/lib/config/creditorProtection";
import { US_STATE_CODES, US_STATE_LABELS } from "@/lib/config/stateTax";
import {
  STATE_RETIREMENT_EXCLUSIONS,
  STATE_RETIREMENT_EXCLUSIONS_REVIEWED_AT,
} from "@/lib/config/stateRetirementExclusions";
import { Select } from "@/components/ui/inputs";
import { DualScroll } from "@/components/results/DualScroll";
import { formatCurrency, formatPercent } from "@/lib/format";
import { useScenario } from "@/store/useScenario";

const CELL = "border-b border-border-subtle px-3 py-1.5 text-right tabular-nums";
const LEFT = "border-b border-border-subtle px-3 py-1.5 text-left";
const HEAD = "bg-[#1B365D] px-3 py-2 text-right text-[12px] font-bold text-white";
const GREEN = "text-[#1C8A5B]";

type ScenarioKey = "baseline" | "roth";
const SCENARIO_LABELS: Record<ScenarioKey, string> = {
  baseline: "No conversion",
  roth: "With conversion",
};

const METRIC_LABELS: Record<StateMoveMetric["key"], string> = {
  stateTaxesTotal: "Lifetime state income tax",
  taxesTotal: "Lifetime taxes (federal + state)",
  afterTaxAssetsAtRmd: "After-tax assets at the RMD age",
  inheritanceFinal: "Inheritance (final year, after tax)",
};

/** True for the metrics where less is better (taxes). */
const LOWER_IS_BETTER: Record<StateMoveMetric["key"], boolean> = {
  stateTaxesTotal: true,
  taxesTotal: true,
  afterTaxAssetsAtRmd: false,
  inheritanceFinal: false,
};

const STATE_OPTIONS = US_STATE_CODES.map((code) => ({ value: code, label: US_STATE_LABELS[code] }));

/** A signed difference, green when it's good for the client. */
function Diff({ value, lowerIsBetter }: { value: number; lowerIsBetter: boolean }) {
  if (Math.abs(value) < 0.5) return <span>$0</span>;
  const good = lowerIsBetter ? value < 0 : value > 0;
  return (
    <span className={good ? GREEN : "text-danger"}>
      {value > 0 ? "+" : "-"}
      {formatCurrency(Math.abs(value))}
    </span>
  );
}

function shieldLabel(shield: Shield): string {
  if (shield.level === "full") return "Protected in full";
  if (shield.level === "capped") return `Protected up to ${formatCurrency(shield.cap ?? 0)}`;
  if (shield.level === "limited") return "Limited";
  return "Not protected";
}

function ShieldCell({ shield }: { shield: Shield }) {
  const color =
    shield.level === "full" ? GREEN : shield.level === "capped" ? "text-[#B7791F]" : "text-danger";
  return (
    <span>
      <span className={`font-semibold ${color}`}>{shieldLabel(shield)}</span>
      {shield.note ? <span className="block text-[11px] text-muted">{shield.note}</span> : null}
    </span>
  );
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-border bg-white px-5 py-4">
      <h3 className="m-0 text-[14.5px] font-bold text-foreground">{title}</h3>
      {children}
    </div>
  );
}

/**
 * State move analysis: what moving the household to another state does to
 * its taxes (the plan run in both states, both scenarios) and to its creditor
 * protection (today's assets under each state's rules). It doesn't change the
 * plan.
 */
export function StateMoveAnalysis({
  household,
  refs,
  comparison,
}: {
  household: Household;
  refs: ReferenceData;
  comparison: Comparison;
}) {
  const setStateMove = useScenario((s) => s.setStateMove);
  const fromState = household.residenceState ?? "FL";
  const toState = stateMoveDestination(household);
  const result = useMemo(() => {
    const moved = calculate({ ...household, residenceState: toState }, refs);
    return compareStateMove(household, toState, comparison, moved);
  }, [household, refs, comparison, toState]);
  const [scenario, setScenario] = useState<ScenarioKey>("roth");
  const options = STATE_OPTIONS.filter((o) => o.value !== fromState);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 rounded-2xl border border-border bg-white px-5 py-4">
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-[13px] font-semibold text-foreground">
            Moving from {US_STATE_LABELS[fromState]} to
          </span>
          <div className="w-[220px]">
            <Select<UsStateCode>
              id="state-move-to"
              value={toState}
              onChange={(code) => setStateMove({ toState: code })}
              options={options}
            />
          </div>
        </div>
        <p className="m-0 max-w-[760px] text-[13px] leading-relaxed text-muted">
          We run the whole plan again as if you lived in the new state from the first plan year,
          with the same conversions, and compare the state income tax it pays and what it leaves
          behind. Then we check how much of what you own today each state&apos;s creditor rules
          protect from a lawsuit or a judgment. This doesn&apos;t change your plan.
        </p>
      </div>
      <StateMoveSummary household={household} result={result} />
      <TaxTable result={result} />
      <ProtectionTable result={result} />
      <RulesTable fromState={fromState} toState={toState} />
      <YearTable
        years={result.byYear[scenario]}
        result={result}
        scenario={scenario}
        onScenario={setScenario}
      />
      <EveryState household={household} refs={refs} comparison={comparison} fromState={fromState} onPick={(code) => setStateMove({ toState: code })} />
      <p className="m-0 max-w-[820px] px-1 text-[11.5px] leading-relaxed text-muted-2">
        State income tax uses each state&apos;s {refs.stateIncomeTax.year} brackets, deductions and
        Social Security rule, and its pension and retirement income exclusion (headline rules,
        reviewed {STATE_RETIREMENT_EXCLUSIONS_REVIEWED_AT}). Exclusions only for a state&apos;s own
        or federal pensions, and credits, aren&apos;t counted. Property, sales and estate taxes
        aren&apos;t included. Creditor protection is a general guide to each state&apos;s headline
        rules outside bankruptcy, last reviewed {CREDITOR_PROTECTION_REVIEWED_AT}; amounts are
        rounded and many rules depend on how long you&apos;ve held the asset and who the
        beneficiary is. It isn&apos;t legal advice: check with an attorney in the new state
        before moving assets.
      </p>
    </div>
  );
}

/** Plain-language bottom line: taxes, then protection. */
function StateMoveSummary({ household, result }: { household: Household; result: StateMoveResult }) {
  const from = US_STATE_LABELS[result.fromState];
  const to = US_STATE_LABELS[result.toState];
  const roth = Object.fromEntries(result.taxes.roth.map((m) => [m.key, m])) as Record<StateMoveMetric["key"], StateMoveMetric>;
  const base = Object.fromEntries(result.taxes.baseline.map((m) => [m.key, m])) as Record<StateMoveMetric["key"], StateMoveMetric>;
  const years = result.byYear.roth.length;
  const stateDiff = roth.stateTaxesTotal.difference;
  const perYear = years > 0 ? stateDiff / years : 0;
  const pFrom = result.protection.from;
  const pTo = result.protection.to;
  const exposedDiff = pTo.exposed - pFrom.exposed;
  const hasHome = household.realEstate.some((p) => p.use === "homestead");

  const taxLine =
    Math.abs(stateDiff) < 1
      ? `State income tax doesn't change: neither state taxes this plan's income.`
      : stateDiff > 0
        ? `${to} adds ${formatCurrency(stateDiff)} of state income tax over the plan with conversion (about ${formatCurrency(perYear)} a year), ${formatCurrency(Math.max(0, base.stateTaxesTotal.difference))} without.`
        : `${to} saves ${formatCurrency(-stateDiff)} of state income tax over the plan with conversion (about ${formatCurrency(-perYear)} a year), ${formatCurrency(Math.max(0, -base.stateTaxesTotal.difference))} without.`;
  const inheritDiff = roth.inheritanceFinal.difference;
  const inheritLine =
    Math.abs(inheritDiff) < 1
      ? `The inheritance comes out the same.`
      : `The inheritance ends ${formatCurrency(Math.abs(inheritDiff))} ${inheritDiff > 0 ? "higher" : "lower"} with conversion (${formatCurrency(Math.abs(base.inheritanceFinal.difference))} ${base.inheritanceFinal.difference > 0 ? "higher" : "lower"} without), since every tax dollar also stops growing.`;
  const protectLine =
    Math.abs(exposedDiff) < 1
      ? `Creditor protection is the same for what you own today: ${formatCurrency(pTo.protected)} of ${formatCurrency(pTo.total)} protected in both states.`
      : exposedDiff > 0
        ? `${to} protects less of what you own today: ${formatCurrency(pTo.exposed)} would be exposed to creditors, against ${formatCurrency(pFrom.exposed)} in ${from}.`
        : `${to} protects more of what you own today: ${formatCurrency(pTo.exposed)} exposed to creditors, against ${formatCurrency(pFrom.exposed)} in ${from}.`;
  const homeFrom = CREDITOR_PROTECTION[result.fromState].homestead;
  const homeTo = CREDITOR_PROTECTION[result.toState].homestead;
  const homeLine = hasHome
    ? null
    : `No home is entered. If you own one, ${from}'s homestead rule is ${shieldLabel(homeFrom).toLowerCase()} and ${to}'s is ${shieldLabel(homeTo).toLowerCase()}.`;

  return (
    <Card title="Summary">
      <div className="grid gap-3 sm:grid-cols-3">
        <Metric label="Lifetime state income tax" value={<Diff value={stateDiff} lowerIsBetter />} sub={`With conversion, ${to} vs ${from}`} />
        <Metric label="Inheritance" value={<Diff value={inheritDiff} lowerIsBetter={false} />} sub="With conversion, after tax" />
        <Metric
          label="Assets exposed to creditors"
          value={<Diff value={exposedDiff} lowerIsBetter />}
          sub={`${formatPercent(pTo.protectedShare)} protected in ${to}, ${formatPercent(pFrom.protectedShare)} in ${from}`}
        />
      </div>
      <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-[13px] leading-relaxed text-foreground">
        <li>{taxLine}</li>
        <li>{inheritLine}</li>
        <li>{protectLine}</li>
        {homeLine ? <li>{homeLine}</li> : null}
      </ul>
    </Card>
  );
}

function Metric({ label, value, sub }: { label: string; value: ReactNode; sub: string }) {
  return (
    <div className="rounded-xl border border-border-subtle bg-[#F7F9FC] px-4 py-3">
      <p className="m-0 text-[12px] font-semibold text-muted">{label}</p>
      <p className="m-0 mt-1 text-[20px] font-bold tabular-nums">{value}</p>
      <p className="m-0 mt-0.5 text-[11.5px] text-muted">{sub}</p>
    </div>
  );
}

function TaxTable({ result }: { result: StateMoveResult }) {
  const from = US_STATE_LABELS[result.fromState];
  const to = US_STATE_LABELS[result.toState];
  return (
    <Card title="Taxes and what's left">
      <DualScroll>
        <table className="w-full min-w-[860px] border-collapse text-[12.5px]">
          <thead>
            <tr>
              <th className={`${HEAD} text-left`} rowSpan={2}>Lifetime</th>
              {(["baseline", "roth"] as const).map((key) => (
                <th key={key} className={`${HEAD} text-center`} colSpan={3}>
                  {SCENARIO_LABELS[key]}
                </th>
              ))}
            </tr>
            <tr>
              {(["baseline", "roth"] as const).flatMap((key) => [
                <th key={`${key}-f`} className={HEAD}>{from}</th>,
                <th key={`${key}-t`} className={HEAD}>{to}</th>,
                <th key={`${key}-d`} className={HEAD}>Difference</th>,
              ])}
            </tr>
          </thead>
          <tbody>
            {result.taxes.baseline.map((metric, i) => {
              const roth = result.taxes.roth[i];
              return (
                <tr key={metric.key}>
                  <td className={`${LEFT} font-semibold`}>{METRIC_LABELS[metric.key]}</td>
                  {[metric, roth].flatMap((m, j) => [
                    <td key={`${j}-f`} className={CELL}>{formatCurrency(m.from)}</td>,
                    <td key={`${j}-t`} className={CELL}>{formatCurrency(m.to)}</td>,
                    <td key={`${j}-d`} className={`${CELL} font-semibold`}>
                      <Diff value={m.difference} lowerIsBetter={LOWER_IS_BETTER[m.key]} />
                    </td>,
                  ])}
                </tr>
              );
            })}
          </tbody>
        </table>
      </DualScroll>
      <p className="m-0 text-[12px] text-muted">
        Difference is {to} minus {from}. Green is better for you: less tax, or more left over.
      </p>
      <ul className="m-0 flex list-disc flex-col gap-0.5 pl-5 text-[12px] text-muted">
        {[result.fromState, result.toState].map((code) => (
          <li key={code}>
            <span className="font-semibold text-foreground">{US_STATE_LABELS[code]} retirement income: </span>
            {STATE_RETIREMENT_EXCLUSIONS[code]?.note ?? "No pension or retirement distribution exclusion."}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function ProtectionTable({ result }: { result: StateMoveResult }) {
  const { from, to } = result.protection;
  const fromLabel = US_STATE_LABELS[result.fromState];
  const toLabel = US_STATE_LABELS[result.toState];
  return (
    <Card title="Creditor protection for what you own today">
      {from.rows.length === 0 ? (
        <p className="m-0 text-[13px] text-muted">No accounts, property or cash value entered yet.</p>
      ) : (
        <DualScroll>
          <table className="w-full min-w-[900px] border-collapse text-[12.5px]">
            <thead>
              <tr>
                <th className={`${HEAD} text-left`}>Asset</th>
                <th className={`${HEAD} text-left`}>Kind</th>
                <th className={HEAD}>Value today</th>
                <th className={`${HEAD} text-left`}>{fromLabel}</th>
                <th className={HEAD}>Exposed</th>
                <th className={`${HEAD} text-left`}>{toLabel}</th>
                <th className={HEAD}>Exposed</th>
              </tr>
            </thead>
            <tbody>
              {from.rows.map((row, i) => {
                const moved = to.rows[i];
                return (
                  <tr key={row.asset.id}>
                    <td className={`${LEFT} font-semibold`}>{row.asset.label}</td>
                    <td className={LEFT}>{ASSET_CATEGORY_LABELS[row.asset.category]}</td>
                    <td className={CELL}>{formatCurrency(row.asset.value)}</td>
                    <td className={LEFT}><ShieldCell shield={row.shield} /></td>
                    <td className={CELL}>{formatCurrency(row.exposed)}</td>
                    <td className={LEFT}><ShieldCell shield={moved.shield} /></td>
                    <td className={CELL}>{formatCurrency(moved.exposed)}</td>
                  </tr>
                );
              })}
              <ProtectionTotals from={from} to={to} />
            </tbody>
          </table>
        </DualScroll>
      )}
      <p className="m-0 text-[12px] text-muted">
        Exposed is what a creditor with a judgment could reach. &quot;Limited&quot; protection
        (only what&apos;s needed for support, or only with the right beneficiary) counts as exposed,
        to be safe. 401(k), 403(b) and TSP money is protected by federal law in every state, and
        457(b), DROP and state pension money by every state&apos;s public retirement laws, so a
        move doesn&apos;t change them.
      </p>
    </Card>
  );
}

function ProtectionTotals({ from, to }: { from: StateProtection; to: StateProtection }) {
  return (
    <tr className="bg-[#F7F9FC] font-bold">
      <td className={LEFT} colSpan={2}>Total</td>
      <td className={CELL}>{formatCurrency(from.total)}</td>
      <td className={LEFT}>{formatPercent(from.protectedShare)} protected</td>
      <td className={CELL}>{formatCurrency(from.exposed)}</td>
      <td className={LEFT}>{formatPercent(to.protectedShare)} protected</td>
      <td className={CELL}>{formatCurrency(to.exposed)}</td>
    </tr>
  );
}

const RULE_ROWS: { label: string; pick: (code: UsStateCode) => ReactNode }[] = [
  { label: "Home (homestead)", pick: (c) => <ShieldCell shield={CREDITOR_PROTECTION[c].homestead} /> },
  { label: "IRA and Roth IRA", pick: (c) => <ShieldCell shield={CREDITOR_PROTECTION[c].ira} /> },
  { label: "Inherited IRA", pick: (c) => (CREDITOR_PROTECTION[c].inheritedIra ? <span className={`font-semibold ${GREEN}`}>Protected by state law</span> : <span className="font-semibold text-danger">Not protected</span>) },
  { label: "Annuities", pick: (c) => <ShieldCell shield={CREDITOR_PROTECTION[c].annuity} /> },
  { label: "Life insurance cash value", pick: (c) => <ShieldCell shield={CREDITOR_PROTECTION[c].lifeCashValue} /> },
  {
    label: "Wages",
    pick: (c) => (
      <span>
        {WAGE_SHIELD_LABELS[CREDITOR_PROTECTION[c].wages]}
        {CREDITOR_PROTECTION[c].wagesNote ? (
          <span className="block text-[11px] text-muted">{CREDITOR_PROTECTION[c].wagesNote}</span>
        ) : null}
      </span>
    ),
  },
  { label: "Tenancy by the entirety (married couples)", pick: (c) => (CREDITOR_PROTECTION[c].tenancyByEntirety ? "Yes" : "No") },
  { label: "401(k), 403(b), TSP, pensions, 457(b), Social Security", pick: () => <span className={`font-semibold ${GREEN}`}>Protected in full</span> },
];

function RulesTable({ fromState, toState }: { fromState: UsStateCode; toState: UsStateCode }) {
  return (
    <Card title="The rules side by side">
      <DualScroll>
        <table className="w-full min-w-[720px] border-collapse text-[12.5px]">
          <thead>
            <tr>
              <th className={`${HEAD} text-left`}>Protects</th>
              <th className={`${HEAD} text-left`}>{US_STATE_LABELS[fromState]}</th>
              <th className={`${HEAD} text-left`}>{US_STATE_LABELS[toState]}</th>
            </tr>
          </thead>
          <tbody>
            {RULE_ROWS.map((row) => (
              <tr key={row.label}>
                <td className={`${LEFT} font-semibold`}>{row.label}</td>
                <td className={LEFT}>{row.pick(fromState)}</td>
                <td className={LEFT}>{row.pick(toState)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </DualScroll>
      <p className="m-0 text-[12px] text-muted">
        Amounts are for one person. In bankruptcy, federal law also protects IRAs up to about
        $1.7 million in every state, and a home bought within about 3 1/3 years of filing can be
        capped in the unlimited states.
      </p>
    </Card>
  );
}

function YearTable({
  years,
  result,
  scenario,
  onScenario,
}: {
  years: StateTaxYear[];
  result: StateMoveResult;
  scenario: ScenarioKey;
  onScenario: (s: ScenarioKey) => void;
}) {
  const fromLabel = US_STATE_LABELS[result.fromState];
  const toLabel = US_STATE_LABELS[result.toState];
  const running = years.reduce<number[]>((acc, y) => [...acc, (acc.at(-1) ?? 0) + y.difference], []);
  return (
    <Card title="State income tax by year">
      <div className="w-[200px]">
        <Select<ScenarioKey>
          id="state-move-scenario"
          value={scenario}
          onChange={onScenario}
          options={[
            { value: "roth", label: SCENARIO_LABELS.roth },
            { value: "baseline", label: SCENARIO_LABELS.baseline },
          ]}
        />
      </div>
      <DualScroll>
        <table className="w-full min-w-[640px] border-collapse text-[12.5px]">
          <thead>
            <tr>
              <th className={`${HEAD} text-left`}>Year</th>
              <th className={HEAD}>{fromLabel}</th>
              <th className={HEAD}>{toLabel}</th>
              <th className={HEAD}>Difference</th>
              <th className={HEAD}>Running difference</th>
            </tr>
          </thead>
          <tbody>
            {years.map((y, i) => {
              return (
                <tr key={y.calendarYear}>
                  <td className={`${LEFT} font-semibold`}>{y.calendarYear}</td>
                  <td className={CELL}>{formatCurrency(y.from)}</td>
                  <td className={CELL}>{formatCurrency(y.to)}</td>
                  <td className={CELL}><Diff value={y.difference} lowerIsBetter /></td>
                  <td className={CELL}><Diff value={running[i]} lowerIsBetter /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </DualScroll>
    </Card>
  );
}

interface StateRank {
  state: UsStateCode;
  stateTax: number;
  inheritanceDiff: number;
  exposed: number;
}

/** Every state ranked by lifetime state income tax, with conversion. Runs on demand. */
function EveryState({
  household,
  refs,
  comparison,
  fromState,
  onPick,
}: {
  household: Household;
  refs: ReferenceData;
  comparison: Comparison;
  fromState: UsStateCode;
  onPick: (code: UsStateCode) => void;
}) {
  const [open, setOpen] = useState(false);
  const ranks = useMemo<StateRank[]>(() => {
    if (!open) return [];
    return US_STATE_CODES.map((state) => {
      const run = state === fromState ? comparison : calculate({ ...household, residenceState: state }, refs);
      return {
        state,
        stateTax: run.roth.totals.stateTaxesTotal,
        inheritanceDiff: run.roth.totals.inheritanceFinal - comparison.roth.totals.inheritanceFinal,
        exposed: protectionFor(household, state).exposed,
      };
    }).sort((a, b) => a.stateTax - b.stateTax || a.exposed - b.exposed);
  }, [open, household, refs, comparison, fromState]);

  return (
    <Card title="Every state at a glance">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="self-start rounded px-1 text-[14px] font-semibold text-accent underline-offset-4 transition hover:underline"
      >
        {open ? "Hide every state" : "Compare every state"}
      </button>
      {open ? (
        <>
          <DualScroll>
            <table className="w-full min-w-[720px] border-collapse text-[12.5px]">
              <thead>
                <tr>
                  <th className={`${HEAD} text-left`}>State</th>
                  <th className={HEAD}>Lifetime state income tax</th>
                  <th className={HEAD}>Inheritance vs {US_STATE_LABELS[fromState]}</th>
                  <th className={HEAD}>Assets exposed to creditors</th>
                </tr>
              </thead>
              <tbody>
                {ranks.map((r) => (
                  <tr key={r.state} className={r.state === fromState ? "bg-[#E8F0FE]" : undefined}>
                    <td className={LEFT}>
                      {r.state === fromState ? (
                        <span className="font-semibold">{US_STATE_LABELS[r.state]} (today)</span>
                      ) : (
                        <button type="button" onClick={() => onPick(r.state)} className="font-semibold text-accent hover:underline">
                          {US_STATE_LABELS[r.state]}
                        </button>
                      )}
                    </td>
                    <td className={CELL}>{formatCurrency(r.stateTax)}</td>
                    <td className={CELL}><Diff value={r.inheritanceDiff} lowerIsBetter={false} /></td>
                    <td className={CELL}>{formatCurrency(r.exposed)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DualScroll>
          <p className="m-0 text-[12px] text-muted">
            With conversion, sorted by state income tax. Pick a state to see it in full above.
          </p>
        </>
      ) : null}
    </Card>
  );
}
