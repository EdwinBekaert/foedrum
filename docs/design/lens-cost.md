# Lens cost: when a lens still earns its tokens

Foedrum ships lenses and adds more, and nothing takes one away.
Each lens costs a Taster's tokens and time on every batch that runs it ([writing a lens](recipes/writing-a-lens.md)).
A quiet lens is no proof that it is not needed: no findings can mean the model no longer makes that mistake, that another lens already catches it, or that the lens has gone blind.
This page says what is measured, and when a lens is a candidate to step down ([ADR 0847](../adr/0847-a-lens-is-a-candidate-to-step-down-when-real-and-seeded-work-agree.md)).
Nothing removes or changes a lens by itself: a person decides.

## Two measures

- **On real work:** `foedrum lenses` splits each lens's rounds, findings (by severity and by how they ended) and tokens by the model each attempt recorded in its init event, as the full model id, never the family.
  An attempt that recorded no model is counted under `model not recorded`.
  A finding raised again on another model counts once, under the model that raised it first, with its latest severity, so the models add up to the lens's own totals.
  A round or finding whose findings no event recorded is counted under its model as `not recorded`, as the report counts it.
  A lens that ran in a step of lenses together has its rounds and findings split too, and its tokens stay on the shared row ([ADR 0220](../adr/0220-a-taster-s-step-can-run-several-lenses-together.md)), which is split by model and listed after the lenses, with its rounds and tokens.
  After those it prints [what the reviews missed](humans/commands.md#what-a-review-missed): how many pull requests were reviewed, how many of them have a miss and each miss with its pull request and issue.
  A miss is of a `foedrum review`, not of a lens, so it takes no part in the rule below.
- **On seeded work:** the seeded comparison ([evaluation](evaluation.md)) plants one defect per default diff lens.
  Under its table it prints a line per planted defect and setup: in how many scored runs the defect was found by its own lens (`own`), by other lenses only (`other`), or not found (`none`).
  Nothing new runs for it: each run's record already holds every finding with the lens it names.

## The rule

A lens is a **candidate** on a model only when both measures agree:

1. on real work, nobody acts on its findings on that model: they are dismissed, or stay open, and few or none are fixed;
2. on seeded work, another lens finds its planted defect on that model: its line says `other` in the runs where `own` is not, and `none` stays at 0.

One measure alone makes no candidate.
Real findings nobody acts on may come from a lens that is blind, and a planted defect another lens finds says nothing of the defects the seeded change does not plant.

A **security lens** needs a higher bar, since its misses cost most and are rare, so a quiet record says little:
more real batches on that model than for another lens, every run of the seeded comparison finding its planted defect through another lens, and a person's reading of what the lens looks for, besides the counts.

## The step down

A candidate steps down in one of four ways, the least drastic that serves:

- a **shorter lens**, when it finds something no other lens does but costs more than it should;
- **folded into another** lens, when another lens already finds what it finds;
- **run only on a sensitive path** (#525), when its findings matter only where the change touches what a Brewery marks sensitive;
- **retired**, when neither measure finds a use for it.

A person decides, and the seeded run is repeated on each new model: a lens that is a candidate on one model is not one on the next until both measures say so again.
