# 2395. The default recipes run gauge, fine, docs and the Sonnet Tasters at lower effort

Date: 2026-12-28 · Status: Accepted · Amends [2308](2308-the-security-tasters-run-at-moderate-and-the-seven-lens-taster-at-small.md) (correctness and acceptance no longer keep `larger`, security goes on to `small`, and Deep-brew's `gauge`, `fine` and `docs` leave the setting its list gave them), [0352](0352-nip-s-correctness-acceptance-and-security-tasters-run-at-high-effort-without-the-rules-read.md) (Pint's four Tasters run at `small`), [0397](0397-recipe-steps-name-a-model-level-and-an-effort-of-foedrum-s-own-which-models-jsonc-translates-for-the-agent.md) (these steps no longer run at the effort it carried over), [0366](0366-deep-brew-builds-a-change-that-can-reach-a-lot-through-every-diff-lens-and-a-blocking-brett-step.md) (the effort of Deep-brew's `gauge` and `fine`), [0971](0971-a-documentation-step-at-the-end-of-the-build-writes-the-docs-the-change-made-stale.md) (the `docs` step runs at `moderate` in Deep-brew, Pint, Infection check and Nip), [1510](1510-dry-hop-polishes-an-order-that-keeps-what-the-code-does.md) (Dry-hop's three Tasters run at `small`) and [1732](1732-a-claimed-bug-report-is-brewed-by-the-infection-check-recipe-in-one-batch.md) (Infection check's `fine` runs at `moderate` and its four Tasters at `small`)

## Context
The maintainer asked for the token use to come down in every default recipe.

**The steps that build.** A merged Deep-brew batch costs about 19% more tokens on Sonnet 5.6 than on 5.5: a median of 52.1M over 32 batches against 43.8M over 12, ordered from 16 December 2026 ([#2395](https://github.com/EdwinBekaert/foedrum/issues/2395)).
The rise sits in four steps, in tokens per batch: `gauge` (12.6M to 16.9M), `docs` (under 1.5M to 6.2M), `fine` (4.4M to 5.2M) and `map` (1.8M to 2.9M).
`implement` (22.3M to 18.4M) and `taste` (6.0M to 2.9M) got cheaper.
The rise was counted in Deep-brew only; for Pint, Infection check and Nip it is derived from there, since the same brewers do the same work.

The evidence for a lower effort of these steps is thin.
No test measures `gauge`, `docs` or `fine` at a lower effort on Foedrum's own orders.
On the ten demo orders of the Flights, brewed through Pint, one run each, `gauge` on 5.6 at `small` used about 20% fewer tokens per session than at `larger` (0.128M against 0.161M), with the same hidden-test passes; its whole step fell only about 6% (1.67M against 1.77M), because `small` took 13 sessions against 11; `moderate` itself was not run.
`docs` and `fine` are not measured at all.

**The Sonnet Tasters** were measured, on the escaped defects: 12 real changes with 44 known defects, tasted by Pint's four Tasters, all four at one effort.

| Setting | Runs | Defects found, of 44 | Tokens of a run |
| --- | --- | --- | --- |
| Sonnet 5.6 `small` | 3 | 21, 20, 24 | 34M to 39M |
| Sonnet 5.6 `moderate` | 3 | 25, 22, 20 | 39M to 47M |
| Sonnet 5.6 `larger` | 3 | 30, 24, 26 | 61M to 64M |
| Sonnet 5.5 `larger` | 1 | 12 | 27M |

So `small` costs about 40% fewer tokens than `larger` and finds about 19% fewer defects, and it finds about 80% more than Sonnet 5.5 did at `larger`.
The test sets one effort for all four Tasters, so a setting per lens was not measured.
Only 4 of the 44 defects are security ones, all minor, so the set says little about serious security defects.

## Decision
- **`gauge`, `fine` and `docs` run at `moderate`** instead of `larger`: all three in Deep-brew and Pint, `fine` and `docs` in Infection check, which has no `gauge`, and `docs` in Nip.
- **The Sonnet Tasters of a change run at `small`:** `correctness`, `acceptance`, `security` and `design-conformance` in Pint and Infection check, and `acceptance`, `test-design` and `design-conformance` in Dry-hop.
- **This sets ADR 2308's reason aside for the budget.** It kept `correctness` and `acceptance` at `larger` because they found clearly more there; they still do, and the tokens now weigh more.
- Nothing else changes: every model level, `implement`, the Tasters of the Gauger's tests (`taste-tests`), the Opus `taste` of Deep-brew and Guest tasting, and every other step and recipe keep their settings.
- [The design page](../design/claude-5-6.md#a-setting-for-every-step) marks each changed step: Pint's four Tasters as measured, Infection check's four and Dry-hop's `acceptance` and `design-conformance` as derived from Pint, `gauge` as measured by a Flight only, and Dry-hop's `test-design` and every `fine` and `docs` as not measured.

## Consequences
- The review of a change in Pint, Infection check and Dry-hop finds fewer defects: in the test, about one in five of those found at `larger` is missed.
- Pint saves less than the 40%, since its security and design conformance Tasters already ran at `moderate`: about 22% of its Tasters' cost at list prices.
- How much a batch saves is not known until merged batches on the new settings are counted.
- Weaker tests from `gauge` could send a batch back more often, which would cost more than the lower effort saves; in Pint the review of the tests and the final review stand behind it, and in Deep-brew the mutants too.
- `tasting-compare --escaped` without `--effort` tastes as Pint ships, so its next runs named `shipped` cannot be compared with earlier ones; the same holds for the `nip` and `apart7` setups of `--real`.

## Existing Brewery
Nothing by hand: serve reads the recipes when it starts, so the change reaches batches after the next start.
A Brewery's own copy of `deep-brew.jsonc`, `pint.jsonc`, `infection-check.jsonc`, `nip.jsonc` or `dry-hop.jsonc` keeps the efforts it names.

## Alternatives considered
- **Leave the efforts until they are measured on Foedrum's own orders:** no such test exists yet for the steps that build, and the token use has to come down now.
- **`small` for `gauge`, the effort the Flight ran:** the demo orders are small, and every later step rests on the Gauger's tests, so it goes down one level only.
- **`moderate` for the Sonnet Tasters:** it found 67 of 132 over its three runs against 65 at `small`, no real difference, for more tokens.
- **Lower `implement` too:** it already got cheaper on 5.6, and [#2026](https://github.com/EdwinBekaert/foedrum/issues/2026) compares its settings.
