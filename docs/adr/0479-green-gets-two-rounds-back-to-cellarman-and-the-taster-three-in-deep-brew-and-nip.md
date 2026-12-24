# 0479. Green gets two rounds back to Cellarman, and the Taster three, in Deep-brew and Nip

Date: 2026-11-30 · Status: Accepted · Amends [0100](0100-nip-ships-with-a-default-cellarman-and-the-default-brewers-name-the-builder-alias.md) (a failed green check goes back to Cellarman twice, not once), [0157](0157-nip-s-green-step-runs-the-typecheck.md) (green's `onFail` route back to Cellarman has two rounds, not one), [0264](0264-nip-s-correctness-taster-blocks-and-sends-its-findings-back-to-cellarman.md) (the Tasters' route has three rounds, not two, and green's has two, not one), [0354](0354-every-finding-of-a-taster-goes-back-along-one-on-findings-route.md) (the example's `maxRounds` of the Tasters' route back to Cellarman is 3) and [0366](0366-deep-brew-builds-a-change-that-can-reach-a-lot-through-every-diff-lens-and-a-blocking-brett-step.md) (green's failure goes back to Cellarman twice, the Taster's findings three times) · Amended by [1681](1681-the-cellarman-s-wrong-test-finding-goes-back-to-the-gauger-three-rounds-in-deep-brew-and-nip.md) and [1876](1876-the-shipped-recipe-nip-is-renamed-pint-and-a-brewer-s-test-finds-its-brewer-by-its-file.md)

## Context
Green's `onFail` route back to `implement` had one round and the Taster's `onFindings` route two, in Deep-brew and Nip. When a round is used up the batch is Stuck, and the way on is a hand fix and a rewind.

On 2026-11-28, seven of the consultant's 11 hand fixes on six batches came from a used-up round, not from work the brewers could not do: green found one changed line no test runs after its round was spent (Brewery #41, #47, #48), and the Taster's two rounds ended with a finding left (#44, #46). In the same batches the brewers had fixed findings of the same kind themselves in earlier rounds.

## Decision
- In Deep-brew and Nip, green's `onFail` route back to `implement` has `maxRounds` 2, counted per pass through green (ADR 0461).
- In both, the Taster's `onFindings` route back to `implement` has `maxRounds` 3, counted per run (ADR 0369): Deep-brew's `taste` step and Nip's `taste` group.
- The other routes keep their rounds: the Maltster's check, the red proof and the test-design Taster back to the Gauger, Brett's survivors back to the Gauger in Deep-brew, Cellarman's blocked finding back to the Gauger, and the pull request's check back to Cellarman.
- The default-recipes tests pin the numbers, and the recipes' design pages say them.

## Consequences
- A batch goes Stuck on a used-up round less often, and costs more tokens whenever a round is used; the receipts show it.
- **Migration:** none for a Brewery on the default recipes. A Brewery that keeps its own `nip.jsonc` or `deep-brew.jsonc` replaces the default of that name and changes its copy by hand. None is owed before the first publish (M7).

## Alternatives considered
- **Leave the rounds and fix by hand when one is used up:** the consultant's seven hand fixes show the cost of that.
- **Raise every route:** the other routes were not shown to run out of rounds; they keep theirs.
