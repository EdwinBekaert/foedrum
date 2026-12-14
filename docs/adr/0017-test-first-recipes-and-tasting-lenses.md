# 0017. Test-first recipes and tasting lenses

Date: 2026-10-13 · Status: Accepted, amended by [0022](0022-five-default-lenses.md) (five default lenses), [0034](0034-brett-mutants-as-structured-line-edits.md) (mutants as one-line edits), [0040](0040-brett-covers-scripts-and-kills-need-a-failing-test.md) (what kills a mutant), [0078](0078-the-red-proof-reads-the-test-report-and-testsunchanged-compares-lines.md) (how the red proof and testsUnchanged read), [0094](0094-reviewers-show-their-evidence-and-mark-pre-existing-defects.md) (evidence, and pre-existing findings), [0134](0134-the-red-proof-runs-once-the-review-drops-its-coverage-delta-and-property-and-chaos-run-on-one-leg-per-pull-request.md), [0143](0143-lenses-in-two-folders-diff-and-plan.md), [0161](0161-lens-steps-run-a-taster-whose-findings-are-advisory-unless-the-step-blocks.md), [0166](0166-the-finer-simplifies-a-batch-s-change-before-green.md), [0168](0168-a-parallel-group-runs-its-lens-steps-side-by-side.md), [0170](0170-the-red-proof-accepts-the-regression-tests-a-gauger-names.md), [0220](0220-a-taster-s-step-can-run-several-lenses-together.md), [0224](0224-the-default-recipes-taste-apart-or-together-as-a-seeded-comparison-measured.md), [0274](0274-the-red-proof-reads-line-coverage-of-the-change-and-a-test-map-not-test-names.md), [0297](0297-the-red-proof-reads-a-test-map-only-and-a-test-first-batch-with-none-is-stuck-before-its-first-step.md), [0313](0313-the-engine-runs-brett-s-mutants-in-scratch-trees-against-a-fresh-baseline.md), [0319](0319-brett-s-survivors-are-listed-where-findings-are-and-a-blocking-brett-step-sends-them-back.md), [0358](0358-an-older-test-changes-only-in-the-gauger-s-red-commit.md), [0376](0376-foedrum-init-writes-a-test-line-that-saves-its-reports-and-doctor-and-the-maltster-read-it.md) and [1681](1681-the-cellarman-s-wrong-test-finding-goes-back-to-the-gauger-three-rounds-in-deep-brew-and-nip.md) · Amends [0015](0015-house-yeast.md) (optional `lens` scope)

## Context
When one agent writes both the tests and the code, it tends to write tests that fit the code it already has in mind. The tests pass, but they prove little. Telling the agent to work "test-first" does not change this: whether it did is not observable, and the engine must not depend on a model choosing to follow advice. Likewise, a single broad review ("review this diff") finds less than several focused reviews, and passing tests say nothing about whether the tests would notice a bug.

The same applies to developing Foedrum itself.

## Decision

### Test-first is a recipe structure, not an instruction
- Recipes declare **`testFirst`** (default `true` for recipes that write code). The router may switch it off for an order whose change cannot be expressed as a failing test (documentation-only, pure refactoring) and records why in the status comment.
- A new default brewer, the **Gauger**, writes failing tests from the order and the plan, and commits them. It may add minimal stubs (a function that throws "not implemented") so the tests compile and fail on assertions, but no implementation. The red proof enforces this: if the Gauger's commit already makes its tests pass, the red proof fails.
- In bug-fix recipes the **Microbiologist**'s reproducing test is the failing test; no Gauger step is needed.
- A gravity reading with **`"expect": "fail"`** and **`"of": "<step id>"`** is the **red proof**. It passes only when the tests committed by that step fail because the behaviour is missing (a failed assertion or an error thrown by the code under test, such as a "not implemented" stub), and no load, compile, import or collection error occurred. When it fails, the batch goes back to that step once (`onFail`), then becomes Stuck.
- Red proof needs a **structured test report**, not an exit code. Each repository declares how its tests report (`testReport`: TAP or JUnit XML, and where to find it). A recipe that needs red proof on a repository without a test report stops at the start of the batch as Stuck (`environment`), with the fix named.
- **Cellarman** makes the failing tests pass. The **`testsUnchanged`** guard rejects an attempt that changes or removes the test declarations or assertions committed by the step named in the red proof's `of`. Helpers, fixtures, imports and new tests may change.
- When Cellarman believes a test is wrong, it reports `blocked` + `findings`. The step's **`onBlocked`** routing sends the findings back to the Gauger as an in-doc (one round by default); after that, the batch becomes Stuck for a human.

### Tasting is done through lenses
- A recipe step gives the **Taster** a **`lens`** parameter. Default lenses (`defaults/lenses/*.md`): correctness, security, cross-platform, design conformance. A Brewery can add or override lenses.
- Lenses run in a **`parallel`** group. Each child is its own attempt, with its own lease and deadline, and never writes the task tree. The group has an `id`; its **verdict** is `approve` only when every child that returns a verdict approves.
- House yeast gains an optional **lens** scope dimension, so a rule can target one lens (amends [ADR 0015](0015-house-yeast.md)).

### Brett: an advisory mutation check
- A new default brewer, **Brett** (after *Brettanomyces*, the wild yeast that spoils a batch), proposes a small number of **mutants**: plausible bugs in the changed code, each as a one-line structured edit ([ADR 0034](0034-brett-mutants-as-structured-line-edits.md); originally a patch).
- The **engine**, not the model, decides which mutants count: it applies each mutant in a disposable `scratch` tree and runs the gravity reading. A mutant is a **confirmed survivor** only when the tests still pass. Nothing Brett changes is committed.
- Confirmed survivors are listed in the pull request and handed to the Cooper with the lens findings whenever it runs. By default they are **advisory**: they do not affect the group verdict, so equivalent mutants and new mutants each round cannot leave a batch Stuck. A recipe can make Brett blocking (`"blocking": true`).

### Foedrum is developed the same way
Contributions follow red → green → refactor, with a test commit before the implementation commit. A review skill for Foedrum's own pull requests runs red proof, simplification, the lens reviews, a mutation check and a coverage delta, and it reads the same lens files Foedrum ships.

Skills stay available to brewers (`skills` field), for example for a target repository's own conventions, but no default workflow depends on a skill being followed.

## Consequences
- "The tests came first" becomes a verifiable fact recorded in the batch, not a claim in a prompt. Mutation results are evidence about test strength, re-checked by the engine, but advisory by default because model-proposed mutants can be equivalent to the original.
- Repositories need a machine-readable test report for red proof; most test runners can produce TAP or JUnit XML.
- More steps per batch: one extra brewer (Gauger) for every writing recipe, and parallel lens sessions plus Brett for reviews. The model per step stays tunable through `models.jsonc` and blind tasting.
- The lens prompts are exercised on Foedrum's own pull requests before they ship as defaults.

## Alternatives considered
- **A test-first instruction or skill for Cellarman:** cheapest, but unverifiable, and the model decides whether to comply.
- **Red proof from the exit code:** no configuration, but cannot tell a failing assertion from a compile error, or which tests failed.
- **A file-level guard on test files:** simple, but blocks legitimate changes to helpers, fixtures and imports.
- **One broad Taster:** fewer sessions, but less depth per concern and one long context instead of several short ones.
- **Brett as a blocking check:** stricter, but nondeterministic mutants would strand batches.
- **A mutation testing library:** deterministic, but a large, language-specific dependency per target repository; a brewer works in any language and needs no package.
- **Coverage thresholds only:** cheap and kept as a gravity reading where a repository has them, but coverage shows code ran, not that a test would fail on a bug.
