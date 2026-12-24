# 1876. The shipped recipe `nip` is renamed `pint`, and a brewer's test finds its brewer by its file

Date: 2026-12-15 · Status: Accepted · Amends [0366](0366-deep-brew-builds-a-change-that-can-reach-a-lot-through-every-diff-lens-and-a-blocking-brett-step.md), [0100](0100-nip-ships-with-a-default-cellarman-and-the-default-brewers-name-the-builder-alias.md), [0157](0157-nip-s-green-step-runs-the-typecheck.md), [0197](0197-acceptance-ships-as-a-default-diff-lens-and-nip-tastes-through-it-beside-correctness.md), [0264](0264-nip-s-correctness-taster-blocks-and-sends-its-findings-back-to-cellarman.md), [0306](0306-nip-tastes-through-the-security-lens-beside-correctness-and-acceptance.md), [0343](0343-nip-tastes-through-design-conformance-as-a-fourth-advisory-lens.md), [0352](0352-nip-s-correctness-acceptance-and-security-tasters-run-at-high-effort-without-the-rules-read.md), [0479](0479-green-gets-two-rounds-back-to-cellarman-and-the-taster-three-in-deep-brew-and-nip.md) and [1681](1681-the-cellarman-s-wrong-test-finding-goes-back-to-the-gauger-three-rounds-in-deep-brew-and-nip.md) (the shipped recipe each names as `nip` is named `pint`) · Amended by [1877](1877-nip-builds-a-change-that-stays-inside-its-code-in-one-step-and-lists-the-findings-its-review-left.md)

## Context
`nip` was meant as the light recipe, but runs the whole test-first cycle: the Maltster's survey and map, the Gauger's failing tests and their red proof, the test-design Taster, the Cellarman, the Finer, the Blender, green and a diff tasting.
[ADR 0366](0366-deep-brew-builds-a-change-that-can-reach-a-lot-through-every-diff-lens-and-a-blocking-brett-step.md) removed the size-named recipes `half-pint`, `pint` and `growler`: a recipe follows what a change can reach, not its size.
The word `nip` meant three things in `test/`: the shipped recipe itself, a way to reach a brewer (`loaded.brewers.find('nip', 'implement')` finds the Cellarman through a step of the shipped recipe), and a sample name in a test's own recipe.
A test of a brewer's file that goes through `nip` is about the brewer yet breaks when the recipe's steps change. A lighter `nip` is the next issue (#1877), which needs the name.

## Decision
- **The shipped recipe is named `pint`** (`defaults/recipes/pint.jsonc`), with the same steps and guidance as `nip` had. Its choice stays by what a change can reach, as [ADR 0366](0366-deep-brew-builds-a-change-that-can-reach-a-lot-through-every-diff-lens-and-a-blocking-brett-step.md) set: its guidance, and that of `deep-brew` and `infection-check`, names `pint`.
- **The tasted record of the Cellarman in `defaults/models.jsonc` names `pint`**, the recipe it was measured on, so a new `nip` does not inherit it.
- **A test of a brewer's file finds the brewer by its file**, `shippedBrewer('cellarman')` in `test/helpers/shipped-brewer.ts`, never through a recipe's step. Only a test of the shipped recipe itself names `pint`, and its files are named for it.
- **A sample name in a test's own recipe stays**: it reads no shipped file.
- **The design pages, milestone pages, README and demo and Flight commands that mean the shipped recipe say `pint`; decision records stay as written.** The setups of `tasting-compare --real` and the demo recipe `nip-parallel` keep their names, since they name a setup and a demo, not the shipped recipe.

## Consequences
- **An existing Brewery:** a Brewery's own `recipes/nip.jsonc` no longer replaces a default and is its own recipe `nip`; a Brewery that replaced the default copies it to `recipes/pint.jsonc`. The label `recipe:pint` is added beside `recipe:nip` by hand. No batch may brew on `nip` when this merges.
- A change to a recipe's steps no longer breaks the tests of a brewer's file.
