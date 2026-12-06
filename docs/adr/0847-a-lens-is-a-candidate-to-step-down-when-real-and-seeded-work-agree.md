# 0847. A lens is a candidate to step down when real and seeded work agree

Date: 2026-12-06 · Status: Accepted · Amends [0221](0221-foedrum-lenses-reports-each-lens-s-findings-their-ends-and-its-tokens.md) (`foedrum lenses` splits each lens by model) and [0224](0224-the-default-recipes-taste-apart-or-together-as-a-seeded-comparison-measured.md) (the seeded table gains a line per planted defect); follows [1455](1455-a-new-adr-takes-the-number-of-the-issue-it-closes.md)

## Context
Foedrum ships lenses and adds more, and nothing takes one away. Each lens costs a Taster's tokens and time on every batch that runs it. A quiet lens is no proof: no findings can mean the model no longer makes that mistake, that another lens already catches it, or that the lens has gone blind (#847).

`foedrum lenses` counts each lens's rounds, findings and tokens with all models mixed, though every attempt records the model it ran (the init event's `model`). The seeded comparison's score already knows whether a planted defect was found by its own lens or by another (`ownLens`), but its table shows totals per setup only.

## Decision
- **`foedrum lenses` splits each lens by model.** After ADR 0221's report, a `By model:` section lists each lens that ran, under each model its attempts recorded, as the full id and never the family, with that model's rounds, findings by severity and end, what no event recorded (as the report prints it), and tokens as the report prints them. An attempt with no recorded model counts under `model not recorded`, listed last. The lens steps the recipe files no longer have (ADR 0059) are split the same way, apart. A lens with no round and no tokens, and a Brewery with no store, add no section.
- **A finding counts once, under the model of the round that raised it first,** with its latest severity and its end, so the models add up to the lens's own totals. An attempt's tokens count under its own model, also when it did not review, but an attempt that made no round and reported no usage counts under none. A round counts for each lens of a step of lenses together, as ADR 0220 counts it, and the tokens of such a step stay on their shared row, which the section lists after the lenses with its rounds and tokens per model.
- **The seeded table gains a second table, a line per planted defect,** under the first: per setup, in how many of its scored runs the defect was found by a finding that names its own lens (`own`), found by other lenses only (`other`), and not found (`none`); `-` where the setup has no scored run or does not plant the defect. Own is what ADR 0224's `ownLens` already counts. The plan mode's table is unchanged. Nothing new runs: each run's record already holds the findings.
- **The rule is in [lens cost](../design/lens-cost.md):** a lens is a candidate only when both measures agree, that nobody acts on its real findings on that model and that another lens finds its planted defect. A security lens needs a higher bar, since its misses cost most and are rare. The step down is one of a shorter lens, a lens folded into another, a lens run only on a sensitive path (#525), or a retired lens. A person decides, and the seeded run repeats on each new model. Nothing removes or changes a lens by itself.

## Consequences
- A person sees, at no cost, which lens a model's findings come from and what each model's rounds cost, and which lens finds each planted defect in a seeded run.
- `foedrum lenses` prints more lines; a script that read its whole output now meets the `By model:` section after it.
- Attempts recorded before the init event's model was kept count under `model not recorded`.
- The seeded table's second table is read by a person, as the first is.

## Alternatives considered
- **Group by model family.** A family hides a model that behaves differently from its sibling, and the measure repeats on each new model.
- **A flag that splits by model.** The split costs nothing to compute and the command has no other flag; a default section is what a person finds.
- **Split the receipt's `models` instead of the init event's.** An attempt may name several models there; the init event names the one it ran.
- **A lens that removes itself under a measure.** A quiet lens may be blind; a person judges, as ADR 0221 leaves the lens's worth to the maintainer.
