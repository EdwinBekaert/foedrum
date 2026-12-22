# 2178. The recipe is chosen by what breaks if the change is wrong, not by where its code sits

Date: 2026-12-22 · Status: Accepted · Amends [0366](0366-deep-brew-builds-a-change-that-can-reach-a-lot-through-every-diff-lens-and-a-blocking-brett-step.md) (what "can reach a lot" means when a recipe is chosen), [0375](0375-every-recipe-offered-as-a-choice-carries-guidance-the-models-that-choose-read.md) (the guidance of Pint and Deep-brew names harms, not places) and [1877](1877-nip-builds-a-change-that-stays-inside-its-code-in-one-step-and-lists-the-findings-its-review-left.md) (Nip's guidance also takes a change that only alters what is printed)

## Context
A recipe follows what a change can reach, never its size ([ADR 0366](0366-deep-brew-builds-a-change-that-can-reach-a-lot-through-every-diff-lens-and-a-blocking-brett-step.md)).
The guidance spelled reach out as places, such as a loop over every item or a shared path, next to harms, such as a break in a public interface, a credential or a migration.
Pint and Nip also asked that no caller depends on what the change alters.
Nearly all of Foedrum's own code sits in a path every batch runs through, so nearly every order read as one that can reach a lot.
Of 84 recent Innkeeper suggestions, 43 were Deep-brew, 3 Pint and none Nip.
Six of the 43, #2114 among them, only changed what a command prints.

## Decision
- **The recipe is judged by the worst thing a mistake in the change would do.** Size still does not count, and neither does where the code sits.
- **A change can reach a lot when a mistake in it would** write something wrong to GitHub or another repository, break another repository or a public interface, change what is filed, ordered, approved or merged, let a check pass work it should stop, lose or corrupt recorded state, break a credential, a permission or a migration, or stop every batch.
  A change that would touch a repository's sensitive paths still can, however small.
- **A change whose worst mistake is a missing, repeated or badly worded line does not**, however many batches it prints for.
  Printed text that a program reads back, or that something is decided on, is judged by that use.
- **Stopping every batch counts as harm**, although nothing wrong is written, since one such mistake halts the whole Brewery.
- **The Innkeeper's reason names what a mistake would break**, never only where the code sits.
- **The Brewmaster and `plan/recipe-fit` judge a sub-order by the same harms.**

What the rule should give on five real issues, by reading and not by a run:

| Issue | What a mistake would break | Recipe |
|---|---|---|
| #2114 | a line is missing or printed twice | Pint |
| #2018 | lines look wrong, and nothing else changes | Pint |
| #2006 | a wait before a pull request opens is mishandled | Deep-brew |
| #2009 | a check passes unproven work | Deep-brew |
| #2132 | wrong or duplicate issues are filed | Deep-brew |

## Consequences
- An order that only changes output runs without Brett's mutants, so a flaw in it is more often found after the merge; the next change puts it right.
- The wording was not replayed on old orders before this record: the tests hold the text, not what a model makes of it.
- The Innkeeper's and the Brewmaster's files are version 19.
- Existing Brewery: nothing by hand.
  One with its own copy of a changed file keeps its own text until it takes the new wording over.

## Alternatives considered
- **An exception for output in the list of places.** The list would still call every other change in a shared loop far-reaching, whatever a mistake in it does.
- **Leave out a change that can only stop batches.** Nothing wrong is written or merged, but no work goes on until a person notices.
