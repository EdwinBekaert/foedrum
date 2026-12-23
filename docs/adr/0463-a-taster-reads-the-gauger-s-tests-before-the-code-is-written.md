# 0463. A Taster reads the Gauger's tests before the code is written

Date: 2026-11-28 · Status: Accepted · Amends [0366](0366-deep-brew-builds-a-change-that-can-reach-a-lot-through-every-diff-lens-and-a-blocking-brett-step.md) (where Deep-brew reviews the Gauger's tests) · Amended by [0493](0493-a-taster-of-the-gauger-s-tests-judges-them-against-the-order-and-lets-a-red-test-stand.md), [2025b](2025b-the-gauger-keeps-one-test-a-behaviour-and-the-taster-of-its-tests-flags-a-duplicate.md) and [2127](2127-a-batch-gets-one-mutants-send-back-and-nothing-in-its-round-sends-it-back-again.md)

## Context
Deep-brew and Nip write the tests first (`gauge`, proven by `red`), then the code (`implement`), and review everything once at the end. Nothing reviews the Gauger's tests before Cellarman builds on them. A finding on such a test arrives after the code, at Cellarman, who may not change a test the batch's base holds (ADR 0358) and can only send it back to the Gauger, once.
On 2026-11-27 the Foedrum Brewery's batch for #1204 showed it: the Taster found that the merge-base fakes of the tests guard, the mutants and the Taster ignore the head they are asked about; the finding stayed open through both rounds and the pull request merged with it.

## Decision
- Deep-brew and Nip run a step `taste-tests` between `red` and `implement`: a Taster through `diff/test-design` alone, on the commits of the Gauger, at the model level `standard` and the Taster's own `moderate` effort, as every Taster step but Nip's three keeps it. It runs only when the recipe is test-first, as the Gauger does.
- Its findings go back to the Gauger (`onFindings`), twice at most in each run, then the batch is Stuck with them open (ADR 0354, ADR 0369). The red proof runs again on the Gauger's new commit, and Cellarman starts only on tests the Taster approved.
- The final Taster of Deep-brew keeps `diff/test-design`, for the tests Cellarman adds. Nip's four Tasters after green stay as they are.
- The Gauger's prompt says that findings in `{route}` from this Taster are about its own tests.

## Consequences
- A wrong test is changed by the brewer who wrote it, before any code stands on it.
- One more Taster run in each batch of both recipes, on one lens and a diff of tests only.
- **Migration:** none for the defaults. A Brewery that keeps its own `nip.jsonc` or `deep-brew.jsonc` replaces the default of that name ([defaults](../design/recipes/defaults.md)) and so gets no `taste-tests` step: it adds the step by hand, between `red` and `implement`, or goes without.

## Alternatives considered
- **Review the tests in the final Taster only (as before):** the finding arrives after the code, where only a round to the Gauger can act on it.
- **Make `taste-tests` a member of a group with the final Tasters:** the group runs after green, which is the position the order moves away from.
