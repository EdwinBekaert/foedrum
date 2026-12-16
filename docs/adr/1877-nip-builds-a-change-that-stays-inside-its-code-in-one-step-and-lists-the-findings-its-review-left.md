# 1877. Nip builds a change that stays inside its code in one step and lists the findings its review left

Date: 2026-12-16 · Status: Accepted · Amends [0366](0366-deep-brew-builds-a-change-that-can-reach-a-lot-through-every-diff-lens-and-a-blocking-brett-step.md) (a third recipe of that reach, which Pint's and Deep-brew's guidance name) and [1876](1876-the-shipped-recipe-nip-is-renamed-pint-and-a-brewer-s-test-finds-its-brewer-by-its-file.md) (the name `nip` it left free is taken)

## Context
Pint is the full test-first cycle, ten steps and four brewers.
Many orders are small changes that do change behaviour, a timeout from 300 to 600 seconds or the wording of an error, and run all of it.
A hand session works differently: one strong agent works test-first, merges main when it moved, runs one review in a subagent, fixes what it agrees with and opens the pull request.
The diff lenses the Tasters read are in `defaults/lenses/diff/`, so that review needs no second set of rules.

## Decision
- **The recipe `nip` (`defaults/recipes/nip.jsonc`) has four steps: `map`, `nip`, `green` and the pull request.** It is not test-first (`"testFirst": false`), since the loader refuses a test-first recipe without a red proof and its brewer writes its own failing test. Green runs the same checks as Pint's, and a failed one goes back to `nip` twice at most, as does a failing check on the pull request. Foedrum's own checks run as in every recipe: the brewer saying the tests pass is no proof.
- **The brewer is the Nipper (`defaults/brewers/nipper.md`), on `strong` at `moderate`.** It reads the order and the Maltster's map, writes a failing test and sees it fail, writes the change, starts one subagent once with the text of all seven diff lenses, fixes the major and minor findings it agrees with, and answers with the pull request's sections and its `unfixed` findings. It has the Cellarman's write access and git grant and no `testsUnchanged` guard, since it writes its own tests; its tools add the subagent tool (`Agent`) to the Cellarman's.
- **The seven lenses are one brewer input.** A brewer's `"from": "lens:…"` may name several lenses joined by commas, as a Taster step's lenses together already are, and the loader checks each one.
- **Merging main is Foedrum's merge, concluded by the Nipper.** Foedrum merges the base into the worktree when an attempt starts and before green ([ADR 0164](0164-a-batch-merges-its-base-before-its-last-check.md)); the Nipper gets no `git merge` or `git fetch`, and concludes a merge left in progress with `git add` and `git commit`. The recipe has no Blender, so a conflict goes back to `nip` along the route of a failed check.
- **The findings it did not fix are in its out doc and in the pull request.** The out doc schema `nip` holds the sections of the `pullRequest` schema and `unfixed`, at most 100 entries of `file`, `line`, `severity` (`major` or `minor`: a `blocker` is fixed or ends the attempt blocked), `finding` and `why`, each text one line of at most 1,000 characters. The body's `Findings not fixed` section, after How it works, lists the latest attempt's entries, each text through the filters of every model text (secrets, mentions, closing keywords) and cut to 400 characters, at most 8,000 characters in all, then how many more there are. A nip that fixed everything shows no section. The Nipper is the brewer the body names when it wrote no How it works.
- **Guidance chooses it by what a change reaches** ([ADR 0366](0366-deep-brew-builds-a-change-that-can-reach-a-lot-through-every-diff-lens-and-a-blocking-brett-step.md)): Nip for a change whose effect stays inside the code it changes, Pint when separate writers and reviewers are worth their cost, Deep-brew for a change that can reach a lot, Infection check for a bug report nobody has confirmed. Pint's and Deep-brew's guidance name Nip.

## Consequences
- **An existing Brewery** that has its own `recipes/nip.jsonc` keeps it: a Brewery's file replaces the default of the same name, so its batches keep their steps, and the default Nip and the Nipper are used only after it deletes the file. A Brewery with its own `brewers/nipper.md` keeps that brewer in the default recipe.
- The review is one model's, run once, with no Brett and no second reader: a flaw the Nipper cannot see in its own work passes, which is why Pint stays for a change that wants other eyes.
- A round a failed check of the pull request or green sends back must commit: only the Cellarman may end such a round with `not-this-changes` and no commit, and the Nipper is not made one.
- `foedrum doctor` does not add the seven lenses to the Nipper's prompt size, which it estimates from a single lens per input.
- The comparison of Opus and Sonnet for the Nipper is its own issue.

## Alternatives considered
- **A Blender step and `onConflict` routes, as Pint has.** The order's steps are the map, the brewer, green and the pull request; the Nipper concludes a merge itself.
- **A `git merge` grant for the Nipper.** The engine's merge already puts main in at the start and before green, and a grant needs a matching deny for every other git subcommand.
- **A lens input per lens.** Seven inputs name seven blocks; one input names each lens in one block, as a Taster's does.
