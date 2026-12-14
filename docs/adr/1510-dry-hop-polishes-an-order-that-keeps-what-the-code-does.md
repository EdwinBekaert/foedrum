# 1510. Dry-hop polishes an order that keeps what the code does

Date: 2026-12-06 · Status: Accepted · Amends [0166](0166-the-finer-simplifies-a-batch-s-change-before-green.md) (the Finer's file is `finer-fine.md`, the Finer gets a second file, `finer-polish.md`, and Dry-hop, whose polish is its Finer step, has no `fine` step), [0358](0358-an-older-test-changes-only-in-the-gauger-s-red-commit.md) (in Dry-hop, which has no red proof, the polish changes older test files) and [0395](0395-the-maltster-maps-the-code-an-order-touches-before-the-gauger-on-the-explorer-alias.md) (the Maltster's map also runs before Dry-hop's polish) · Amended by [1564](1564-a-dry-hop-pull-request-shows-the-polish-s-sections-and-removed-checks.md) and [1565](1565-dry-hop-sends-a-conflict-with-main-to-the-blender.md)

## Context
Every default recipe that writes code is test-first: the Gauger writes failing tests, red proves they fail, then Cellarman makes them pass.
Some orders have nothing that can fail first, because the change keeps what the code does: moving or rewriting tests (integration tests to unit tests on fakes, the pieces of #1419), shared test helpers and builders, comments and docs inside the code, doc-only changes.
Such an order stops at red ("No failing test can be written"), and Cellarman may not do it either: he may not change or remove a test file the base holds (`testsUnchanged`, ADR 0358).
These orders went to hand sessions, which did them in one session plus a review (#1494).
The Finer's promise, "simplifies the change without changing what it does", is the same these orders make; but the Finer worked only on a batch's own diff after Cellarman, could not touch older tests, and took "nothing to simplify" as a good answer.

## Decision
- **The Finer is split as the Maltster is** (ADR 0395): one persona, one brewer file per job.
  `defaults/brewers/finer.md` becomes `finer-fine.md`, name `finer-fine`, unchanged otherwise; Nip's and Deep-brew's `fine` steps name it.
- **`defaults/brewers/finer-polish.md`** does an order that keeps what the code does: it reads the order and the Maltster's map, does the order's list, and may change, move and delete tests, their helpers and fixtures, comments and docs, test files the base holds included.
  It changes no behaviour, error message, output format or public interface; an item that needs one ends the attempt `blocked`, and so does an order with nothing to do.
  It has the guards `requiresOutDoc` and `requiresCommits` and `checksBeforeEnd`, as the fine has, and no `testsUnchanged`: the tests guard binds an attempt only when its brewer names it and its recipe has a red proof, and Dry-hop has neither.
- **Its out doc schema is `polishing`**: `changes`, at least one and at most 100 of `{ file, line, why, removed }`, `removed` marking a change that took away a check, by deleting or rewriting a test, and `removed`, at most 100 of `{ check, heldBy, why }`, each check the change took away with the test that holds it now, as #1495's table did.
  A `done` with no change, or with a change marked `removed` and no row in `removed`, is refused.
- **`defaults/recipes/dry-hop.jsonc`**, of type `brew`, `testFirst: false`: `map` (the Maltster's map, `light`), `polish` (`finer-polish`, `strong`, `moderate`), `green` (`build`, `typecheck`, `lint`, `format`, `test`, back to `polish` twice at most), a parallel `taste` through `diff/acceptance`, `diff/test-design` (every round) and `diff/design-conformance`, every finding back to `polish` three times at most in each run (ADR 0354), and the pull request, a failed one back to `polish` twice at most.
  No survey, Gauger, red proof, test-design Taster of the Gauger's tests, fine or Brett.
  Its guidance, which the Innkeeper, the Brewmaster and `plan/recipe-fit` read (ADR 0375): choose it when no test can fail before the change, because the order moves, rewrites or shares tests or cleans up comments or docs and changes nothing the code does; not when it fixes a bug, adds or changes behaviour, adds a seam to the code, or refactors `src`.
- **The polish reads the batch's whole change** (the input `change`, as the fine does): on a round back, after a check, a review or the pull request sent the batch to it again, its out doc still lists every round's changes and removed checks, since the Tasters read only its latest out doc.
- **The polish disposes of each Taster finding** a round back brings, as Cellarman does (ADR 0191): `fixed`, `dismissed` or `pre-existing` with a `why`, and a round that dismisses every finding ends done with no commit.
- **The Taster asks for the input `polish`** (`step:polish`): the polish's out doc, which a recipe with no `polish` step leaves out.
  The test-design lens checks each removed check against its holder: a removed check with no holder, a holder that asserts less, and a deleted test the table leaves out are each a finding.

## Consequences
- An order that keeps what the code does can be brewed: the Innkeeper offers Dry-hop beside Nip and Deep-brew, and a plan's sub-order may name it.
- In Dry-hop the polish changes older test files, which ADR 0358 kept to the Gauger's red commit; the test-design Taster, which runs every round, is what reads whether a removed check is still held.
- The Finer's name changes from `finer` to `finer-fine`: a Brewery whose recipe names `finer` names a brewer that is no longer there, which loading the recipes refuses with its line. Foedrum has no users yet, so nothing keeps the old name (#977).

- Dry-hop has no correctness or security Taster: the order names its three lenses, and its changes are to tests, comments and docs. A polish that changed what the code does anyway is a finding of acceptance and design conformance, the sensitive paths still mark the pull request, and a person merges it.

## Existing Brewery
A Brewery's own recipe that names the brewer `finer` must name `finer-fine`, since loading it is refused otherwise; a Brewery on Foedrum's defaults needs nothing, and Dry-hop is offered after serve's next start.

## Alternatives considered
- **An engine guard that compares the table with the test files the attempt deleted** (`removedChecksListed`): the out doc's table is the brewer's own word, and the engine knows the attempt's changed paths and the test map's test areas. It is left out: a new safeguard needs an observed failure or a concrete path first (CLAUDE.md, Security), and the test-design Taster reads the table and the files the change deletes, which covers it until a batch shows otherwise.
- **Let the Finer's fine do these orders:** its promise is the same, but it works after Cellarman on a batch's own diff and its prompt keeps it to simplifications; one file for both jobs would hold two sets of rules at once.
- **A test-first recipe with a Gauger that writes regression tests first:** a regression test passes at once, so the red proof has nothing to prove, and the order's own work, moving the tests, is still nobody's.
