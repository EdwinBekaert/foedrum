# 2308. The security Tasters run at moderate and the seven-lens Taster at small

Date: 2026-12-25 · Status: Accepted · Amends [0352](0352-nip-s-correctness-acceptance-and-security-tasters-run-at-high-effort-without-the-rules-read.md) (Pint's security Taster runs at `moderate`), [0366](0366-deep-brew-builds-a-change-that-can-reach-a-lot-through-every-diff-lens-and-a-blocking-brett-step.md) (Deep-brew's one Taster runs at `small`) and [1517](1517-a-strong-step-runs-at-moderate-effort-in-the-default-recipes.md) (two `strong` steps run at `small`)

## Context
Every model and effort setting of the default recipes was chosen on models older than Opus 5.6 and Sonnet 5.6.
On 25 December the escaped defects, 12 real changes with 44 known defects, were tasted on 5.6 at several settings, three runs each ([Claude 5.6](../design/claude-5-6.md)).
The security Taster found 10 of the known defects at `moderate` and 11 at `larger`; Pint's four Tasters together find 80 of 132 with it at `moderate` and 79 at `larger`, for about 6% less.
One Taster through all seven diff lenses on Opus found 63 of 132 at `small` and 60 at `moderate`, for about 5% less.
Runs of one setting differ by a few defects, so both are ties.
Only 4 of the 44 defects are security ones, all minor, so the set says little about serious security defects.

## Decision
- **On a tie, the cheaper setting wins.**
- **`security` in Pint and Infection check runs at `moderate`.** Correctness and acceptance keep `larger`, where they found clearly more.
- **`taste` in Deep-brew and Guest tasting, the one Taster of all seven diff lenses, runs on `strong` at `small`.** Every other `strong` step keeps `moderate`.
- **Every default step's setting is listed on the design page** with what it rests on: measured, derived from another recipe's measurement, or not measured.
- The levels test holds the two `strong` steps at `small` and every other one at `moderate`.

## Consequences
- The saving is small: about 1% of a Deep-brew batch.
- Infection check and Guest tasting were not measured themselves; they take the result of the same Taster in Pint and Deep-brew.
- Most settings of the steps that build are not measured on 5.6; #2026 compares `implement`.

## Existing Brewery
Nothing by hand: serve reads the recipes when it starts.
A Brewery's own copy of one of these recipes keeps the effort it names.

## Alternatives considered
- **Pint's four Sonnet Tasters in Deep-brew:** they found 80 of 132 against 63 at `small`, for about a third more cost, but they also write more other findings, and how many batches those send back is not known. Left for real orders to show.
- **Deep-brew's Taster on Sonnet at `larger`:** stopped after three runs on one change, where it cost more than Opus at `moderate` and took over three times as long.
- **`moderate` for all of Pint's Tasters:** saves about 19% of their cost and loses about 15% of the defects they find.
