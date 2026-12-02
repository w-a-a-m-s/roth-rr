# What's changed in the Roth conversion planner

Everything added to the app since it first went live on September 27, 2026,
newest first.

## December 2026

Changes
- Income table (RILA): withdrawals are guaranteed lifetime income that keeps paying after the account is empty, using the Single Life immediate payout column
- New "Income table (by age) FIA" choice: Level Income rate, account grows 4.875%, also guaranteed
- Long-term care years highlighted everywhere: purple "In care" on each person's age row, shaded years on every Graphic view chart, purple years in the Assets after and before tax table
- Summary: Jump to menu on the assets table; Long-term care drops the metric cards and its Jump to starts with "Long-term care"

## Late November 2026

Changes
- Leftover money: new plans (and old plans without a choice) save their surplus in a money market by default
- Leftover money switch now also on Summary and Main in detail analysis
- Leftover S&P 500 pays taxed dividends every year, shown on their own line
- An income can withdraw from the leftover money ("Withdraw from leftover money" in the income Type menu)
- After-tax assets priced on the year's own tax return, so both scenarios compare fairly
- Total impact card removed from Summary
- Strategy menu shows lifetime taxes and assets at the RMD age for each strategy
- "Fill 22%" (word "bracket" dropped) and "No shortfall allowed" (replaces "Max $1,000/mo short")
- Red alert when conversion tax withheld before 59½ owes the 10% penalty
- Medicare Part B premiums start at 65
- IRMAA surcharge counted as an expense in every plan, on its own cash-flow line on Main
- IRMAA strategy counts taxable Social Security and keeps a $1,000 margin under the tier
- One-time depreciation moved to its own plan step, with a plan-wide Show / Hide
- Conversion step shows what is really left to convert
- LTC rider reworked: Level Income table rate, doubled for up to 5 care years, 4.875% growth, starts at care start and replaces the account's own draws; one checkbox per account; its own name and color in the results; the Long-term care cards show what it paid
- Federal bracket rows show each year's bracket limit, with the year on the 10% label

Bug Fixes
- Strategy schedules are trimmed to what the accounts can actually convert
- The implicit Roth grows at the Roth group's Fixed return

## Early November 2026

Changes
- Monte Carlo analysis: success rates, outcome ranges and an accounts-left chart across 1,000 random markets
- Pay off from retirement analysis, with plain-language column definitions
- Car loan analysis, and a lump sum payoff option for mortgages
- Car analysis renamed to Lease vs finance
- College analysis: out of pocket vs 529, with what you put in and growth split before and during college
- Reverse mortgage analysis: take a HECM and invest the proceeds
- Medicare analysis: monthly premiums, household premium highlighted, a guide to every column
- Assets and inheritance cards and table show before and after tax
- New accounts default to 6% growth (8% for Roth); article renamed "Taxable retirement 6%, Roth 8%"

## Late October 2026

Changes
- Market history returns: S&P 500 by year from a chosen start, plus a 50/50 (stocks and Treasuries) option
- Returns set per account group (retirement, Roth, investment) with a fixed rate box per group, and a Returns choice on every account
- Leftover money switch: save each year's surplus in the S&P 500 or a money market; short years draw it
- "No conversion" button next to Conversion strategy
- Income table withdrawals: take the amount from an age-based payout table, with a pop-up of the full table
- Long-term care: individual expense shares (70% at home, 0% in a nursing home), start year next to start age, asset drop and gap to no care above Main's tables, whether cash flow covers the care years and the year savings run out
- LTC rider on the accounts you pick, doubling income while the owner is in care
- Income lines shaded by source (RMDs apart from regular withdrawals) in both results tables
- Events name their account income by analysis
- Articles: "See the income table" and "Generated income definitions" pop-ups
- Pension survivorship is now an on/off switch

Bug Fixes
- Fill-bracket conversions never go past the target bracket
- The first year only draws the rest of the year from today's balance
- Scheduled retirement draws count toward the account's RMD

## Mid October 2026

Changes
- Taxes made more accurate: brackets and standard deduction grow with inflation, extra deduction at 65+, senior deduction phases out gradually, Social Security taxed by provisional income, 3.8% net investment income tax, Social Security and Medicare tax on salary and business income
- 10% penalty on withdrawals before 59½, blocked unless allowed
- After-tax accounts step up to full value at death (annuities excepted)
- Property loans paid down from today to the plan start
- Rentals depreciated mid-month, building only
- Convert in RMD years (after each year's RMD) and Convert in working years switches, for every strategy
- Switches to count costs from other steps, and Medicare Part B, as expenses
- Each income and expense can grow from today or from its start year
- Retirement and first RMD year marked for each person in the results tables
- Social Security analysis: breakeven and crossover year by claiming age, up to two other ages
- Car analysis: lease, pay cash or finance, with mileage charges
- Medicare analysis: Part B premiums and IRMAA by year, link to the full IRMAA tables
- Pay off or invest and Spending capacity analyses
- Long-term care: each spouse's own care type and expense share
- Total monthly income row on the Assets, Income & Taxes table
- After-tax accounts grouped and shaded by type
- From today / From milestone toggle on Main, Graphic view, the year-by-year table and Disability
- Summary leads with lifetime taxes; the before / after RMD age split is behind a link
- After a death or long-term care event the household lives off the accounts with a fixed lifetime income; deposits stop at retirement or death
- DPP / MLP account type, with return of capital recaptured as income
- Medicare Part B starts at 67 or retirement, whichever is later (later changed to 65)
- One-time 100% depreciation entries, with Show / Hide and who's eligible
- Conversions can start in the current year or before the plan starts; Surplus / Shortfall label by sign

Bug Fixes
- Minimum taxes respects the working-years switch
- Taxes until the RMD age count from retirement, not the plan start
- Strategies never convert before the first retirement year

## Early October 2026

Changes
- Results tabs: Main, Summary, Graphic view and Main in detail analysis
- Assets, Income & Taxes tables for both scenarios, scrolling through every year, with visible top and bottom scrollbars
- Retirement analysis charts, including Analysis Results with deposits in the need
- Minimum taxes conversion strategy, and a $1,000 monthly shortfall limit
- Analyses: Survivorship (with Social Security step-up and pre-retirement death), Long-term care, Disability
- Pension life only / survivorship payout; disability insurance income
- Growth starts toggle (plan start or retirement) on accounts, real estate and businesses
- Business equity: its own step, purchase price, value, appreciation, linked income
- Conversion tax paid from income or from assets, with its own Cash flow section
- Insurance step, life insurance summary table, policies used in the analyses
- Mortgage analysis with an amortization table; any number of mortgages and lines of credit per property; homestead vs investment property
- Any projection start year; Jump to any year
- Federal bracket dollar ranges in the year-by-year table
- First-year growth prorated from today's date; DROP accounts listed first, sick days last
- Results open on the no-conversion scenario

Bug Fixes
- A homestead's loan payments stay out of income; investment property loan payments show as an expense
