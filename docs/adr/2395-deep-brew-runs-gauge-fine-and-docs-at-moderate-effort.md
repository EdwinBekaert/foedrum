# 2395. Deep-brew runs gauge, fine and docs at moderate effort

Date: 2026-12-28 · Status: Accepted · Amends [2308](2308-the-security-tasters-run-at-moderate-and-the-seven-lens-taster-at-small.md) (three more steps leave the setting its list gave them), [0397](0397-recipe-steps-name-a-model-level-and-an-effort-of-foedrum-s-own-which-models-jsonc-translates-for-the-agent.md) (Deep-brew's `gauge` and `fine` no longer run at `larger`, the effort it carried over), [0366](0366-deep-brew-builds-a-change-that-can-reach-a-lot-through-every-diff-lens-and-a-blocking-brett-step.md) (the effort of Deep-brew's `gauge` and `fine`) and [0971](0971-a-documentation-step-at-the-end-of-the-build-writes-the-docs-the-change-made-stale.md) (Deep-brew's `docs` step runs at `moderate`)

## Context
A merged Deep-brew batch costs about 19% more tokens on Sonnet 5.6 than on 5.5: a median of 52.1M over 32 batches against 43.8M over 12, ordered from 16 December 2026 ([#2395](https://github.com/EdwinBekaert/foedrum/issues/2395)).
The rise sits in four steps, in tokens per batch: `gauge` (12.6M to 16.9M), `docs` (under 1.5M to 6.2M), `fine` (4.4M to 5.2M) and `map` (1.8M to 2.9M).
`implement` (22.3M to 18.4M) and `taste` (6.0M to 2.9M) got cheaper.
The maintainer asked for the token use to come down.

The evidence for a lower effort is thin.
No test measures `gauge`, `docs` or `fine` at a lower effort on Foedrum's own orders.
On the ten demo orders of the Flights, one run each, `gauge` on 5.6 at `small` used about 20% fewer tokens per session than at `larger` (0.128M against 0.161M), with the same hidden-test passes; its whole step fell only about 6% (1.67M against 1.77M), because `small` took 13 sessions against 11; `moderate` itself was not run.
`docs` and `fine` are not measured at all.

## Decision
- **`gauge`, `fine` and `docs` in Deep-brew run at `moderate`**, on the same model level, `standard`.
- Nothing else changes: `implement`, `map` and every Taster in Deep-brew, and every other recipe, keep their settings.
- [The design page](../design/claude-5-6.md#a-setting-for-every-step) marks `gauge` as measured by a Flight only, and `fine` and `docs` as not measured.

## Consequences
- How much this saves is not known until merged batches on the new settings are counted.
- Weaker tests from `gauge` could send a batch back more often, which would cost more than the lower effort saves; the review of the tests, the mutants and the final review still stand behind it.
- The same three brewers now run at another effort in Deep-brew than in Pint, Nip and Infection check.

## Existing Brewery
Nothing by hand: serve reads the recipes when it starts, so the change reaches batches after the next start.
A Brewery's own copy of `deep-brew.jsonc` keeps the efforts it names.

## Alternatives considered
- **Leave the efforts until they are measured on Foedrum's own orders:** no such test exists yet for these steps, and the token use has to come down now.
- **`small` for `gauge`, the effort the Flight ran:** the demo orders are small, and every later step rests on the Gauger's tests, so it goes down one level only.
- **Lower `implement` too:** it already got cheaper on 5.6, and [#2026](https://github.com/EdwinBekaert/foedrum/issues/2026) compares its settings.
