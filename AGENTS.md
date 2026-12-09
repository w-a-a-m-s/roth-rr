<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes. APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

# Agent instructions

Read the Workspace Guide first:

- [.cursor/rules/workspace-guide.mdc](.cursor/rules/workspace-guide.mdc)

It holds the global standards and which feature guide to open. The rest of
this file is the calculator: what it does, and how the engine is shaped.

## Shipping to main

Pushes on `claude/**` merge into `main` after 20 seconds of quiet. Each new
push on that branch cancels the in-progress wait and the 20 seconds start
over. The workflow then runs tests and merges that commit into `main`. See
`.github/workflows/auto-merge-claude.yml`.

## Tell the user when a push is live

Main deploys to production on Vercel (`https://roth-rr.vercel.app`). A push
isn't done until it's live there, so after every push, follow it through and
tell the user:

1. Find the "Auto-merge Claude branches" run for the pushed commit and wait
   for it to finish. If it fails, say so with the failing step and stop.
2. Read the new head of `main`. That's the commit Vercel builds.
3. Poll `https://roth-rr.vercel.app/api/version` (every 15 seconds or so, for
   up to 10 minutes) until its `buildId` equals that commit's sha. Run the
   poll as one background command so the session is woken when it ends.
4. Tell the user in one line that the change is live, with the short sha. If
   the poll times out, or the host can't be reached, say exactly that rather
   than guessing it deployed.

# What this system does

This is a **Roth conversion planner**. A US retiree (or married couple) holds
money in tax-deferred accounts (401k, IRA, DROP, TSP...). Those balances are
taxed when withdrawn, and once the owner hits their RMD age (73 or 75 by
birth year under SECURE / SECURE 2.0) the IRS forces taxable withdrawals
(RMDs). Converting some of that money to a Roth account earlier, paying tax
now at today's bracket, can mean lower lifetime taxes,
lower Medicare premiums, and a larger after-tax inheritance.

The app lets a user describe a household (people, accounts, income, real estate,
business equity, assumptions, and a conversion strategy), then **projects their
finances year by year** and **compares two scenarios**: doing nothing vs. running Roth
conversions. The headline outputs are lifetime taxes, Medicare cost, and after-tax
assets at the RMD age, and final inheritance.

Auth and plan persistence are server-backed in one MongoDB
(`MONGODB_DB`): Auth.js users and sessions, invites, and plans are
collections in that database. Config is in `src/lib/auth`, mounted at
`/api/auth`. Env and legal versioning are in the workspace guide.

The projection engine itself is still pure client-side (React + Zustand).

## RMDs are set by law, not by the user

Both halves of an RMD come from the IRS, so neither is a plan assumption:

- **When** they start: 72 / 73 / 75 from the owner's birth year (SECURE /
  SECURE 2.0), in `src/lib/domain/rmd.ts`.
- **How much**: the balance as of **December 31 of the preceding year** divided
  by the owner's applicable denominator from the Uniform Lifetime Table, in
  `src/lib/config/rmdTable.ts`. At 75 that's 1/24.6, about 4.07%.

Two things follow from the prior year-end base, and both are easy to get wrong.
Growth, scheduled draws, and conversions taken *during* the year don't change
that year's RMD, so `projectScenario` carries a `priorYearEndBalances` snapshot
rather than reading the live balance. And because the base can exceed what's
left in a depleting account, the take is capped at the current balance so a
balance never goes negative. Any distribution from the account in the year counts toward
its RMD, so a scheduled retirement draw (and an event's lifetime income)
comes off the required amount: the `rmd:` line is only what's still owed
above them (`projectScenario` and `convertibleTotal` both do this).

The projection starts at the earliest retirement year by default. A plan can
pick any start year instead (`assumptions.startYear`, "Projection starts" on
the Household step); `projectionStartYear` returns it, `retirementStartYear`
is the default. Moving it re-indexes a manual conversion schedule
(`shiftSchedule`) so amounts stay on their calendar years. Every year, including
year 0, applies a full year of growth *before* withdrawals, conversions, and
RMDs, **except accounts whose Growth starts toggle is Retirement** (DROP's
default): those stay flat until *that owner's* retirement year and first grow
in it (see the retirement account types feature guide). Skipping year-0 growth
on other accounts made an after-tax account that earns about as much as it
distributes look like it was shrinking.

In the app, balances are entered as of **today**, not January 1. The external
data store stamps today's date on the refs (`refs.asOfDate`). **Plan start
means today**: when that date is before the start year, a Plan start account
compounds from today up to January 1 of the start year (`openingBalance` in
`lib/engine/deposits.ts`, using `preStartGrowthYears`: on October 9, 2026 with
a 2040 start, 84/365 of 2026 plus 13 full years). Retirement accounts stay flat
until then. Property loans are paid down month by month over the same gap
(`lib/engine/loanPaydown.ts`): from the month after `asOfDate`, or from a
Mortgage analysis statement's next payment when the loan has one. A statement
also sets the rate, payment and extra principal for every projection year. A
line of credit stays interest only through its draw period, then pays the
level payment fixed that January. When the date falls inside year 0 instead, `projectScenario`
compounds year 0 only for what is left of the year (`firstYearGrowthFraction`:
on October 7, 86 of 365 days). Later years get a full year. Scheduled
draws (retirement, Roth and after-tax withdrawals) take the same share out
of the balance in year 0, since the draws before today are already out of
it, but the year's income and tax still count the whole year's draw.
`convertibleTotal` and Empty by RMD take the same share. With no `asOfDate`
(tests, golden cases) balances are January 1 of the start year and year 0 is a
full year. `convertibleTotal` and the strategies take the same `asOfDate` for
the opening balance, but only the projection prorates year 0.

## State retirement income exclusions

Many states leave some or all pension and retirement distribution income
out of their taxable income. `config/stateRetirementExclusions.ts` holds
each state's headline rule (per person limits by age for pensions, for
tax-deferred distributions, and combined; Social Security offsets; a
couple's cap; an AGI phase-out), and `stateRetirementExclusion`
(`lib/engine/stateRetirementExclusion.ts`) applies it inside `taxForYear`,
so conversion pricing and top-ups see it. Distributions are scheduled
retirement draws, RMDs and conversions per owner; top-ups and the estate's
cash-out (`liquidationTax`) count for the main person. Row
`stateRetirementExclusion` comes off `stateGrossTaxableIncome`. Exclusions
for a state's own or federal pensions and credits aren't modeled.

## Federal brackets are indexed for inflation

The federal table (`refs.federalTax`) is one year's IRS numbers. Every
projection year uses it grown by `assumptions.taxIndexing` a year from the
table's year (default 2%, "Tax brackets grow" on the Household step; 0 keeps
it flat): ordinary brackets, long-term gains brackets, the standard
deduction and its extra amount per person 65+ (`additionalStandardDeduction`,
$1,650 joint / $2,050 single in 2026). The senior deduction and its income limit are fixed dollars in the
law, so they don't move. Always get a year's table through
`federalTaxForYear` (`lib/engine/taxIndexing.ts`), never read
`refs.federalTax` brackets directly: the projection, the inherited-IRA tax in
`runScenario.ts` and the fill-bracket strategy all do. State tables aren't
indexed yet.

## Market history returns

"Returns" on the Household step is set per group of accounts:
`assumptions.retirementReturnMode` (tax-deferred), `rothReturnMode` and
`investmentReturnMode` (brokerage), each `fixed` (the default), `history`
(S&P 500 history) or `balanced` (50/50 history: half S&P 500, half 10-year
Treasury, rebalanced every January). A group in a history mode grows by that
year's actual total return instead of each account's own rate: the plan's first year uses `historyStartYear`,
each later year the next, wrapping to 1950 after the last year
(`lib/engine/marketHistory.ts`, data in `config/data/sp500Returns.json` and
`treasury10yReturns.json`, committed constants in docs/external-data.md).
Plans from before the split had one `returnMode`; `migrateHousehold` copies
it to all three groups.
A group on Fixed return can also set its rate (`retirementFixedRate`,
`rothFixedRate`, `investmentFixedRate`, the box next to Fixed return): the
store's `setGroupFixedRate` writes it as the `growthRate` of every account in
the group and clears their `returnSource`, and new accounts of that kind
start at it. An account's rate changed after keeps its own.
With no Fixed return set, new accounts start at `DEFAULT_ACCOUNT_GROWTH`
(`config/defaults.ts`): 6% for tax-deferred and investment accounts, 8% for
Roth, 0 for the rest. The engine only
ever reads each account's `growthRate`.

Each account can override that with `returnSource` ("Returns" on the
Accounts step): `fixed`, `sp500` or `balanced`, on any kind of account.
Missing follows its group (`accountReturnSource`). The latest change wins:
picking a group's Returns (`setReturnMode` in the store) clears
`returnSource` on that group's accounts, and an account changed after keeps
its own. An account paying an income-table withdrawal grows 8% (RILA) or
4.875% (FIA) from the
income's start whatever its Returns. savings, CDs, annuities,
DPP / MLP keep their own rates unless tagged. Real estate and businesses
always keep their own rates, and years before the plan start always use the
fixed rate. The leftover money's S&P 500 account follows the S&P 500 (not
the mix) in either history mode. Every place that grows an account must go
through `accountGrowthForYear`: `project.ts`, `convertible.ts`,
`depleteByRmd.ts`.

## Estate value: step-up at death

`afterTaxAssets` (`runScenario.ts`: the After tax rows, the after-tax assets
at the RMD age and the final inheritance) is the year's assets before tax
minus row `liquidationTax`. That's the tax the year's own return would add
if the tax-deferred balance left at year end were cashed out that year, on
top of everything else on the return (pensions, Social Security, that year's
conversion) and after its deductions (`projectScenario` step 7b, through
`taxForYear`). One return, one set of brackets: a conversion and the money
it leaves behind never both start from the bottom bracket, so in a
conversion year the two scenarios come out even. Every after-tax account
counts at full value: its basis steps up at death, so the gain is never
taxed. Annuities are the exception: their gain over the basis left (row
`costBasisById`) is ordinary income, cashed out with the tax-deferred
balance. Real-estate and business equity count at full value.

## Leftover money

Each year's surplus (net income above expenses and deposits) is dropped
unless the plan saves it: `assumptions.leftoverInvestment` ("Leftover
money" on the Main results tab, above Jump to) is `sp500` (8% a year) or
`moneyMarket` (3.3% a year), or `none` (Not invested). Money market is
the default for every plan (`DEFAULT_LEFTOVER_INVESTMENT`, user's request):
new plans start on it and `migrateHousehold` fills it into any plan without
a choice, so Not invested stays only when it was picked. The engine itself
treats missing as not invested, so golden cases keep their numbers.
`projectScenario`
adds one after-tax account (`LEFTOVER_ACCOUNT_ID`, a brokerage account for
the S&P 500 so Market history moves it, savings for the money market) and
puts each positive surplus in it at year end, as basis. It saves from the
plan start, or from the first retirement year when
`assumptions.leftoverStart` is `retirement` ("starts at" next to the
Leftover money switch, user's request; `leftoverStartYear`). Missing is
the plan start. The S&P 500 pays
`LEFTOVER_SP500_DIVIDEND_YIELD` (2%) of its January balance as dividends,
part of its 8% and reinvested: qualified dividends (row
`qualifiedDividends`, inside `capitalGainsIncome`, so taxed at the long-term
gains rates, investment income for the 3.8% tax, and in MAGI), and basis.
The rest of its growth is unrealized (it steps up at death). Money market
interest is ordinary income and investment income the year it's earned,
inside `taxForYear`, and becomes basis so it isn't taxed again when drawn. A short year (spending above net
income) draws it to cover the gap, grossed up for the tax on any S&P 500
gain sold, the same way an event's top-up does (`coverShortYear` in
`projectScenario`), until it's empty. It counts in `afterTaxTotal`, so in the after-tax
assets and the inheritance.

An after-tax withdrawal on the Income step can draw from it
(`drawsFromAccountId: LEFTOVER_ACCOUNT_ID`, offered by `withdrawalSources`
when the plan saves its leftover money): the draw is income that year, an
S&P 500 draw realizes its share of the gain, and whatever the year doesn't
spend is saved again at year end. The income table doesn't apply to it.

## Monte Carlo

`lib/engine/monteCarlo.ts` runs the plan in `MONTE_CARLO_RUNS` (1,000)
markets. Each market draws a history year per plan year, with replacement,
from a fixed seed (`MONTE_CARLO_SEED`, so a plan always shows the same
numbers), and is passed as `ProjectionOptions.marketPath`. Both scenarios in
a market see the same path; the conversion schedule is built once. In
`accountGrowthForYear` a path gives accounts on S&P 500 or 50/50 history that
year's return, and tax-deferred, Roth and brokerage accounts on a fixed
return their own rate plus that year's S&P 500 return minus its average
(`SP500_MEAN_RETURN`), so they average their own rate. Savings, CDs,
annuities and DPP / MLP keep their rates; income-table and event accounts
keep their fixed growth (8%, or 4.875% for FIA). Runs use `coverShortfalls`, and a market succeeds when no
year is short by $1 a month or more through the final age. The UI runs the
markets in slices of 50 so the page stays responsive. Retirement runs never
set `marketPath`, so golden cases don't move.

## Taxable Social Security (provisional income)

The federal taxable part of Social Security is 0% to 85% of the benefits from
provisional income (every other income on the return, gains included, plus
half the benefits), per IRC 86 / Pub. 915: `taxableSocialSecurity` in
`lib/engine/socialSecurityTax.ts`, row `socialSecurityTaxable`. Thresholds are
by filing status and not indexed: single and HOH $25k / $34k, joint $32k /
$44k (a survivor switches to single the year after the death). Because it
depends on the rest of the year, it's figured inside `taxForYear`, so
conversions, top-ups and the conversion-tax pricing all move it (the "tax
torpedo"). The $25k rental-loss allowance tests MAGI without it, as 469(i)
does. State tax still uses each state's own `socialSecurityTaxablePct`.

## Income table withdrawals

An account withdrawal on the Income step can take its amount from the income
table (`amountSource: "incomeTable"`): the account's January balance in the
income's first year times the payout rate for the owner's age that year
(`config/lifeInsurancePayout.ts`, Transamerica's Single Life immediate payout
column), fixed for life, and the account grows 8% a year from then on
("Income table (by age) RILA"). "Income table (by age) FIA"
(`"levelIncome"`) takes the LTC rider's Level Income rate instead, never
doubled, and the account grows the rider's 4.875%. Both are guaranteed: they
keep paying after the account is empty. The RILA table also pays Survivorship
/ Long-term care lifetime income and life insurance. Details in the income date range feature guide
(`lib/engine/incomeTable.ts`).

## Net investment income tax (3.8%)

`netInvestmentIncomeTax` (`lib/engine/netInvestmentIncomeTax.ts`, Form 8960):
3.8% of the smaller of net investment income and MAGI over $250k joint /
$200k single and HOH (fixed in the law). Investment income here is realized
gains, DPP / MLP recapture, net rental income after allowed losses (none for
a real-estate professional) and annuity-like life insurance earnings. IRA
draws, RMDs and conversions aren't investment income but raise MAGI. It's in
`federalAnnualTax` (row `netInvestmentIncomeTax`), figured inside
`taxForYear` so conversion pricing sees it.

## Employment tax (Social Security and Medicare)

Salary pays employee FICA and business income pays self-employment tax
(`lib/engine/employmentTax.ts`, row `employmentTax`, inside
`federalAnnualTax`). Only incomes with `taxability: "full"` count. The Social
Security part stops at the wage base per person (wages use it first); the
wage base is in the federal-tax dataset and indexes with the brackets.
Self-employment earnings are 92.35% of profit, and half the SE tax comes off
income before deductions (like a pre-tax deposit, so MAGI drops too). The
additional 0.9% Medicare tax uses combined household earnings over $250k
joint / $200k single, which the law doesn't index. Business income is
treated as self-employment: an S-corp owner's distributions would not owe it.

## Withdrawals before 59½ (10% penalty)

A draw from a tax-deferred or Roth account before 59½ owes the 10%
additional tax (IRC 72(t)). `owesEarlyWithdrawalPenalty`
(`lib/engine/earlyWithdrawal.ts`) decides it per account and year: with birth
years only, the owner is early through the year they turn 59. No penalty from
a 457(b), from a 401(k), 403(b), TSP or DROP once the owner left work in or
after the year they turned 55 (Rule of 55), after the owner's death, or once
the owner is disabled. The Survivorship and Long-term care lifetime income is
exempt too (a lifetime payout). A Roth is treated like an IRA, the whole
draw, because contributions aren't tracked.

`assumptions.allowEarlyWithdrawals` ("Withdrawals before 59½" on the
Household step and the Spending capacity card) is off by default: the
projection never takes a penalized draw, so scheduled draws from those
accounts wait and short years (Spending capacity, event top-ups) skip them.
On, they're taken and 10% of them (row `earlyDistributions`) is added to
`federalAnnualTax` as row `earlyWithdrawalPenalty`, inside `taxForYear`, so
the top-up gross-up pays for it. Conversions never owe it, but tax withheld
from one does: with the conversion tax paid from assets, the withheld
dollars aren't converted, so the part converted out of accounts still early
for their owner (same per-account rules: 457(b) never, Rule of 55, ...) is
an early distribution (row `conversionWithheldEarly`, inside
`earlyDistributions`) and owes the 10% whatever `allowEarlyWithdrawals`
says. The penalty is withheld too, so it owes it as well (`priceYear` in
`projectScenario`). The Retirement results show a red alert
(`EarlyConversionPenaltyAlert`, user's request) naming the years and the
penalty paid.

Conversions stop at an owner's RMD age unless the plan turns on
`optimizer.allowConversionsInRmdYears` ("Convert in RMD years", next to the
conversion strategy). Then every year can convert, but `projectScenario`
figures the year's RMD first (`rmdRequired`) and converts only what's above
it, so the RMD is always taken in full. `conversionYears` becomes the whole
projection and `convertibleTotal` nets out the RMDs along the way.

A second switch, `optimizer.allowConversionsInWorkingYears` ("Convert in
working years"), moves `strategyStartYear` from the first retirement year to
the projection start (and turning it on starts the projection this year), so
strategies can fill working years too. Every strategy reads its window from
`strategyStartYear` and `conversionYears`, so the two switches give four
windows: retirement only, plus working years, plus RMD years, or all three.
Even and the manual default convert one level amount across the window that
empties each IRA by its last convertible year (`levelThroughWindow`); Empty
by RMD empties by the window's end when RMD years are on.

Plans used to carry a flat `assumptions.rmdRate` (default 5%) applied to the
live balance. That overstated RMDs in the early years and understated them in
the late ones, since the table's implied rate crosses 5% around age 80 and keeps
climbing. The field is gone and `migrateHousehold` strips it.

## How the data flows

```
Household (domain input)
  -> buildConversionSchedule()        # optimizer: strategy -> per-year $ amounts
  -> projectScenario()                # engine: year-by-year ProjectionRow[]
  -> runScenario() / compareScenarios()  # totals + baseline-vs-Roth deltas
  -> calculate(household, refs)   # UI entry; refs from hydrate (or fallback)
  -> React components render it
```

External reference data (federal tax today) is hydrated on app boot from
Mongo/`GET /api/external-data` with a 24h browser cache. See
[`docs/external-data.md`](docs/external-data.md).

# Architecture: clean / layered

The code is organized in **layers, and dependencies point inward** (UI depends
on domain/engine, never the reverse). Respect these boundaries when editing.

- **`src/lib/domain/`:** the core model (`types.ts`) and pure domain rules
  (`household.ts`). Plain TypeScript types and functions. No React, no Next.js,
  no I/O, no UI. This is the center of the onion; it imports nothing from the
  outer layers.
- **`src/lib/engine/`:** the pure calculation engine. `project.ts` does the
  year-by-year projection; `runScenario.ts` rolls rows up into totals and the
  baseline-vs-Roth `Comparison`; `tax.ts` is progressive-tax math. **Pure
  functions in, pure data out.** No side effects, no I/O, no React. This is
  what makes the engine unit-testable.
- **`src/lib/optimizer/`:** turns an `OptimizerConfig` strategy (`even`,
  `immediate`, `fillBracket`, `irmaa`, `depleteByRmd`, `manual`) into a concrete
  per-year conversion schedule. Every strategy returns the same `number[]` shape
  so the engine treats them identically. The strategy menu scores each option
  with `scoreConversionStrategies` (one shared baseline, then one Roth run
  each). See the Conversion strategies feature guide.
- **`src/lib/config/`:** app-level constants that are the same for every plan
  (committed fallbacks for federal tax, Medicare/IRMAA tiers, default
  assumptions). Keep these out of the per-household model.
  **Externally changing reference data** (federal tax and medicare today; RMD /
  state tax later) is documented in [`docs/external-data.md`](docs/external-data.md).
  Live values live in Mongo `external_data`, hydrate on app boot (24h cache),
  and are passed into `calculate(household, refs)`. Any feature that needs new
  or differently sourced external data **must update that playbook in the same
  change**, and **must extend `npm run external-data:check`** with that
  dataset's own staleness criteria (`check` is the single source of truth for
  "does something need an update?").
- **`src/lib/auth/`:** Auth.js config, mail, invites, and auth UI. The route
  at `src/app/api/auth/[...nextauth]/route.ts` re-exports `handlers`. Session
  checks use `auth()` from `@/lib/auth/server`.
- **`src/lib/common/`:** shared UI, legal copy, site URLs, and email sending.
- **`src/lib/server/`** + **`src/app/api/`:** plans and external-data APIs.
- **`src/store/`:** Zustand stores. `useScenario.ts` owns editable plans and
  server hydrate/save; `useUI.ts` owns transient UI state. Pending drafts before
  sign-in may briefly use `localStorage`.
- **`src/components/` + `src/app/`:** React/Next.js presentation. Components
  read the active household from the store and call `calculate()`; they should
  **not** reimplement financial logic.

**Guidelines**
- Keep the engine and domain pure and framework-free. Don't import React, the
  store, or I/O into `lib/engine` or `lib/domain`.
- New financial behavior goes in the engine (and gets a test), not in a
  component.
- The UI talks to the engine through `calculate()` / `compareScenarios()`, one
  entry point.
- Use the `@/` path alias for imports.
- Never use a long dash (em dash, `—`) in UI copy, comments, or docs.
- Never use a hyphen (`-`) as a sentence separator (e.g. not
  `themselves - they're`). Prefer a colon, comma, or rephrase. Hyphens inside
  words or compound adjectives are fine (e.g. `year-by-year`).

# Saved plans

Signed-in plans are stored in MongoDB (`plans` collection in the roth DB) via
`/api/plans`. When a plan loads, `migrateHousehold` in `src/store/useScenario.ts`
fills in fields older documents don't have. There is no separate migration
script.

If you rename, remove, or change the meaning of a saved field, update
`migrateHousehold` in the same change so an old plan still opens, and extend
`src/store/migrate.test.ts` from the old shape to the new one. New optional
fields need a safe default there too.

# Code concept: early return (guard clauses)

This codebase prefers **early returns / guard clauses** over nested `if`/`else`.
Handle the edge case or the "skip this item" condition first and `return`/
`continue`/`break`, so the main logic stays at the left margin and is never
buried in indentation.

Examples already in the code:

```8:12:src/lib/engine/tax.ts
export function progressiveTax(
  taxableIncome: number,
  brackets: TaxBracket[],
): number {
  if (taxableIncome <= 0 || brackets.length === 0) return 0;
```

```54:58:src/lib/engine/project.ts
function isIncomeActive(income: IncomeSource, calendarYear: number): boolean {
  if (income.startYear != null && calendarYear < income.startYear) return false;
  if (income.endYear != null && calendarYear > income.endYear) return false;
  return true;
}
```

Inside the projection loop, per-item skips use `continue` rather than wrapping
the body in an `if`:

```360:367:src/lib/engine/project.ts
    for (const income of household.incomes) {
      if (!isWithdrawalIncome(income.kind)) continue;
      if (!isIncomeActive(income, calendarYear)) continue;
      const accId = income.drawsFromAccountId;
      if (!accId || balances[accId] == null) continue;
      const withdraw = incomeAmountForYear(income, i) * 12;
      const balBefore = Math.max(0, balances[accId]);
      const take = Math.min(balBefore, Math.max(0, withdraw));
```

When you write or edit code here:
- Validate inputs and bail out at the top (`if (!ready) return null`).
- In loops, `continue` past items that don't apply instead of nesting.
- Avoid `else` after a `return`; just continue at the same indentation level.

# Golden-master regression is the safety net

This project was built by giving an AI agent the source spreadsheet
(`doc/reference/Example - Aligned.xlsx`) and asking it to build a system matching
it. The golden cases and their pinned results are our **test oracle**. They let
us confirm a code change didn't break the math.

- `src/lib/config/excelPlan.ts` (`EXCEL_HOUSEHOLD`) is a faithful transcription
  of the spreadsheet's inputs, used by the spreadsheet golden case (not shipped
  as a UI sample plan).
- **`src/lib/engine/golden/` is the primary regression net.** It is a set of
  **golden cases, one JSON file per case** in `src/lib/engine/golden/cases/`.
  Each case file holds:
  - `name`: what the plan exercises
  - `strategy`: the conversion strategy it relates to (must match the plan's
    `household.optimizer.strategy`)
  - `commit` / `commitDate`: the git commit the `expected` numbers were last
    verified against, so a discrepancy can be traced to the code changes since
  - `household`: the plan input (same shape the app stores per plan)
  - `expected`: the four comparison metrics (lifetime taxes, Medicare,
    after-tax assets at RMD, inheritance) for the baseline + roth scenarios and
    the deltas.

  The runner `src/lib/engine/golden/golden.test.ts` loads every case, runs the
  real UI entry point `calculate()`, and fails if any number moves, even by a
  cent. The helper + types live in `src/lib/engine/golden/harness.ts`. Cases use
  the `manual` conversion schedule so they stay valid as the optimizer changes.
- `src/lib/engine/engine.test.ts` covers the **mechanical, row-level details**
  (progressive tax, projection spot-checks, real-estate appreciation / mortgage
  amortization / rent) so a regression points at the specific broken behavior,
  not just a moved total.

**This is where fixes live.** When you fix or change a behavior (real estate,
Medicare/IRMAA, RMDs, inheritance, taxes, anything), the corrected/expected
result must be captured here so it can never silently regress:

- Adding/fixing a behavior? Add a golden case (a new `cases/*.json`) and/or a
  row-level case in `engine.test.ts` that exercises it, so the right number is
  pinned to a plan and a commit.
- Found a behavior with no coverage? Add a case now, even if you didn't change it.

**Authoring / blessing golden cases:**

- New case: copy a `cases/*.json`, edit `name`, `strategy`, `note`, and
  `household`, then run `GOLDEN_BLESS=1 npm test` to fill `expected` and stamp
  `commit` / `commitDate`.
- Intentional model change: run `GOLDEN_BLESS=1 npm test`. Only cases whose
  numbers actually moved are rewritten (and re-stamped with the current commit);
  unchanged cases keep their original commit. Call out which metrics moved and
  why in your summary. Never bless blindly, or to "make the test pass".

# Tests are part of every change

Tests are part of the definition of done for **any** development work. On
every change you must:

- **a. Consider tests.** Before and while you code, ask what behavior this
  change touches and which tests cover it. New financial behavior in `domain`,
  `engine`, or `config` should come *with* a test, not after.
- **b. Maintain tests.** Keep existing tests meaningful. If you intentionally
  change the financial model, update the affected `engine.test.ts` expectations
  and re-bless the golden cases (`GOLDEN_BLESS=1 npm test`) **in the same
  change**. Never loosen or delete an assertion just to make a test pass.
- **c. Extend tests when needed.** Every fix and every "make sure this stays
  correct" check goes into a golden case (`src/lib/engine/golden/cases/*.json`)
  and/or `engine.test.ts`: when you add or fix a behavior, edge case, or plan
  shape that nothing currently exercises, add a case that pins the corrected
  result to a plan and a commit.
- **d. Verify nothing broke.** Always run the full suite (and lint) before
  declaring a change done, and report the result:

```bash
npm test      # vitest run: golden regression + engine row-level checks
npm run lint
```

Any movement in the golden cases or `engine.test.ts` expectations must be
**intentional and explained in your summary**. If a number changed and you can't
say why, treat it as a regression, not a case to re-bless.

# Excel: manual testing only

We **no longer analyze or reproduce Excel spreadsheets as part of development**.
The engine is validated by the golden-master and row-level tests above, not by
matching a workbook. Don't build Excel-sync tooling, transcribe workbooks into
plans, or edit/recompute `.xlsx` files as a development task.

Excel may still show up as an **occasional manual sanity-check**, for example a user
eyeballing the four comparison metrics against a spreadsheet by hand. That is a
one-off human activity, not an automated flow and not the source of truth. If a
hand-check turns up a real discrepancy, treat it like any other bug: reproduce it
in the app, fix the code, and **pin the corrected result as a golden case**
(`src/lib/engine/golden/cases/*.json`; see "Golden-master regression is the
safety net" above).

# Results layout (approved by the user, keep it)

The results page layout was signed off by the user. Keep it as is unless the
user asks for a change:

1. Analysis links: **Retirement | Survivorship | Disability | Long-term care |
   Mortgage analysis | Pay off or invest | Pay off from retirement | Reverse mortgage | Social Security analysis |
   Medicare analysis | Lease vs finance | Car loan | College | Spending capacity | Monte Carlo |
   State move**. Survivorship, Disability and Long-term care show their
   own settings card under them. Survivorship also shows the Life insurance
   summary table (the one on the Insurance step) under its card, at the
   user's request. Mortgage analysis (added at the user's
   request) skips the results tabs: it shows statement inputs and an
   amortization table instead. Social Security analysis (also added at the
   user's request) skips them too: claiming-age inputs, a Crossover year
   table, a cumulative benefits chart and a Breakeven by year table.
   Medicare analysis (user's request) skips them too: it reads the
   Retirement run and shows a Lifetime Medicare table and a Medicare by year
   table (premiums, IRMAA tier, room to the next tier). Pay off or invest
   and Spending capacity (user's request) skip them too: one compares paying
   a mortgage off with investing (verdict, summary, year by year), the other
   shows the most the plan can spend so the money lasts, with and without
   conversion, and a year-by-year table at that spending. Lease vs
   finance (user's request, once named Car analysis) skips them as well: lease, cash or finance
   inputs, a summary table, a net cost chart and a year-by-year table.
   Reverse mortgage (user's request) skips them too: a HECM on the home,
   what it pays at closing, and net worth year by year against not taking
   one, with the cash and the freed loan payments invested.
   Car loan (user's request) skips them too: one car loan's statement, more
   every month and / or a lump sum, a comparison of the ways to pay it
   down and the amortization table. College (user's request) skips them
   too: saving out of pocket in a brokerage account versus a 529 for one
   student, a summary table, a balance chart and a year-by-year table.
   Monte Carlo (user's request) skips them too: success rates for both
   scenarios, an outcomes table (10th / median / 90th percentile) and an
   accounts-left range chart across 1,000 random markets.
   State move (user's request) skips them too: the plan run again in another
   state (taxes and what's left, both scenarios, state tax by year) and how
   much of today's assets each state's creditor rules protect, with every
   state ranked on demand.
   Under the links, an **Articles** line (user's request) opens "Taxable
   retirement 6%, Roth 8%", "See S&P 500 returns", "See 50/50
   returns", "See the income table" and "Generated income definitions"
   in pop-ups.
2. Results tabs: **Main | Summary | Graphic view | Main in detail analysis**.
   Each tab shows only its own sections; Main is the default.
   - **Main**: the Assets, Income & Taxes tables (No conversion, then With
     conversion), with the Leftover money switch above Jump to (user's
     request).
   - **Summary**: the Leftover money switch (user's request), the metric
     cards (no Total impact card, the user removed it; lifetime taxes only; taxes
     before and after the RMD age sit behind a "Show taxes before and after"
     link), After-tax assets, with a Jump to menu (user's request). Long-term
     care drops the cards (user's request), and its Jump to starts with
     "Long-term care".
   - **Graphic view**: Retirement Objective, Income Sources, Income Applied
     and Analysis Results charts, then the Assets and Cash flow charts.
   - **Main in detail analysis**: the Year-by-year table (alone, for
     pin-to-top), with the Leftover money switch in its header (user's
     request).

Don't move sections between tabs, rename the tabs, or add sections to a tab
without asking. Details live in the analyses feature guide.

# Year-by-year projection table (frozen behavior)

The year-by-year table in `src/components/results/ProjectionTable.tsx` is a
carefully tuned dense UI. Redesigns may change **colors and typography only**.
Do **not** replace its scroll/pin model with a fixed max-height card, remove
sticky axes, or change scroll-parent assumptions without re-validating against
the main results scroller in `src/app/page.tsx`.

## Why it works this way

The table is wide (many year columns) and tall (many metric rows). Users need
to read it full-screen once they scroll to it, while still keeping year headers
and row labels visible while panning.

## Pin-to-top (fills the viewport)

`usePinToTop` + `findScrollParent`:

1. The table starts at its **natural height** in normal document flow inside the
   results scroll pane (`overflow-y: auto` on the main column in `page.tsx`).
2. On scroll, when the wrapper's top reaches the scroll parent's content top, the
   table **pins** (`sticky top-0`) and its height is set to the remaining
   scroll-parent viewport height.
3. From that point the table scrolls **internally** (`overflow-y-auto`), which is
   what makes sticky headers and section titles engage correctly.

Do not wrap this table in a card with a fixed `max-height` that bypasses pin-to-top.

## Sticky axes

- Year headers: `sticky top-0` (and the corner cell `left-0 top-0` with a higher z-index).
- Row labels (first column): `sticky left-0`.
- Section title rows: `sticky left-0 top-8` so they sit under the year header while
  vertical scrolling inside the pinned table.

RMD years use amber column highlighting. Each person's age row also marks their retirement year (green, "Retires") and first RMD year (amber, "1st RMD"), and every year they are in long-term care (purple, "In care", user's request; it wins over the other two), from `AgeMarks.tsx`; the Assets, Income & Taxes tables on Main mark the same years, with a legend. Rows with children expand/collapse
inline. Keep that interaction model.

## Always-visible horizontal scrollbar

The wrapper uses `overflow-x-scroll` plus the `.scrollbar-visible` class in
`globals.css`. On macOS the only reliable way to get a permanent (non-overlay)
scrollbar is giving `::-webkit-scrollbar` a size. Chrome 121+ throws those
pseudo-elements away the moment `scrollbar-width` or `scrollbar-color` is set
to anything but `auto`, so those two standard properties live inside
`@supports not selector(::-webkit-scrollbar)` and only ever reach Firefox.
Hoisting them back out of that block silently reverts the table to a
fades-away overlay scrollbar.

A second horizontal scrollbar sits above the year header (`useTopScrollbar`,
`data-top-scrollbar`) so users can pan years without scrolling to the bottom.
It mirrors the table's own scroller both ways. The outer wrapper is what pins
(sticky + height); the inner div is the one that scrolls on both axes, so the
sticky headers still stick to it. `usePinToTop` counts the bar's height in the
table's content height.

The hook lives in `useTopScrollbar.ts`. Every other wide results table (the
Assets, Income & Taxes tables, After-tax assets) uses `DualScroll`, which puts
the same synced bar on top. The user asked for visible bars on every
analysis: the `.scrollbar-visible` thumb is deliberately dark and 14px tall.

## Charts

Assets and cash-flow charts (`AssetsChart.tsx`, `CashflowChart.tsx`) keep their
Recharts structure, modes, and series toggles. Redesigns may remap series colors
and chrome only. The idle last-year tooltip is desktop (`lg+`) only; below
`lg` the tooltip opens only when the user taps a point.
In the Long-term care analysis, every chart on Graphic view (these two and the
four retirement analysis charts) shades the years anyone is in care in light
purple with a "Long-term care years" legend entry (user's request;
`careYearSpans` in `chartUtils.ts`, `CareShade.tsx`). The Assets after and
before tax table on Summary marks the same years: purple year and age cells,
a light purple tint on the amounts.
