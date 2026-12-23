# 1681. The Cellarman's wrong-test finding goes back to the Gauger three rounds, in Deep-brew and Nip

Date: 2026-12-09 · Status: Accepted · Amends [0017](0017-test-first-recipes-and-tasting-lenses.md) (the Cellarman's finding about an older test goes back to the Gauger "one round by default"; in Deep-brew and Nip it has three) and [0479](0479-green-gets-two-rounds-back-to-cellarman-and-the-taster-three-in-deep-brew-and-nip.md) (which kept this route at one round) · Amended by [1876](1876-the-shipped-recipe-nip-is-renamed-pint-and-a-brewer-s-test-finds-its-brewer-by-its-file.md)

## Context
The implement step's `onBlocked` route sends the Cellarman's `findings` blocker back to the Gauger, with `maxRounds` 1, in Deep-brew and Nip. The Cellarman is not a Taster, so the route counts its rounds per pass: the count starts again each time a later step's route brings the batch back through `implement` ([ADR 0461](0461-an-on-fail-route-counts-its-rounds-per-pass-and-a-conflict-at-a-check-step-s-base-merge-goes-back-along-it.md), [recipes design](../design/recipes/recipes.md)), within the run's own count ([ADR 0369](0369-a-recipe-s-routes-count-their-rounds-per-run-an-open-pull-request-s-over-the-batch-s-life.md)). When its round is used the batch is Stuck with `roundsOut: { rounds: 1 }` ([ADR 0192](0192-a-findings-route-that-runs-out-of-rounds-goes-stuck-with-the-open-findings.md)).

The Gauger cannot see every older test the Cellarman's code breaks: the code is not on the Gauger's tree, so the Gauger fixes the tests the Cellarman named, and the Cellarman's next round runs more tests and names new ones. On 2026-12-08 and 2026-12-09, Brewery batches #243, #248 and #254 were Stuck this way, each with new tests in the second round and not the same ones, and a person rewound each to the Gauger with a note. On #248 the Gauger's fix for round 1 caused round 2's failures. After each rewind the batch went on to green.

## Decision
- In Deep-brew and Nip, the implement step's `onBlocked` `findings` route to `gauge` has `maxRounds` 3, counted per pass ([ADR 0461](0461-an-on-fail-route-counts-its-rounds-per-pass-and-a-conflict-at-a-check-step-s-base-merge-goes-back-along-it.md)): a later step's route back through `implement` starts the count again.
- A fourth block in one pass is Stuck with `roundsOut.rounds` 3 and the open findings, as before.
- The other routes keep their rounds, Brett's survivors back to the Gauger included.
- `docs/design/recipes/recipes.md` shows the new default, and the recipes' tests pin the count and the fourth block.

## Consequences
- A batch whose Cellarman finds new older tests in a second or third round goes back to the Gauger with no person; each round costs the tokens of a Gauger, the `red` check, the `taste-tests` Taster and a Cellarman round.
- A pass allowed one Gauger round and now allows three, so the most this route can take in one run is three times the number of passes through `implement`; the other routes' own limits cap the passes.
- A Cellarman that names the same tests every round now uses three rounds before it is Stuck; his findings have no frontmatter key, so the engine cannot tell the same tests from new ones.
- **Existing Brewery:** a Brewery that keeps its own `nip.jsonc` or `deep-brew.jsonc` replaces the default of that name; it changes `"onBlocked": { "findings": { "goto": "gauge", "maxRounds": 1 } }` on its `implement` step to `maxRounds` 3 by hand. None is owed before the first publish (M7).

## Alternatives considered
- **A Gauger round that runs the older tests against the Cellarman's blocked code:** it would find every broken older test in one round, but it needs the blocked attempt's commits kept for the Gauger, and the task tree is not where they live ([ADR 0502](0502-the-round-a-failed-check-of-green-sends-back-starts-with-a-base-merge.md), [ADR 1626](1626-the-gauger-s-round-after-a-guard-hand-over-starts-as-the-refused-round-did.md)). It waits for its own issue.
- **Leave one round and rewind by hand:** three batches in two days show the cost of that.
- **Raise every route:** only this route was shown to run out of rounds on a pattern the next round can fix; the others keep theirs.
