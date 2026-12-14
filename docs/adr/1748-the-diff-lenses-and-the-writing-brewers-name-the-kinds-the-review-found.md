# 1748. The diff lenses and the writing brewers name the kinds the review found

Date: 2026-12-10 · Status: Accepted · Amended by [1843](1843-the-diff-lenses-proof-steps-use-only-the-taster-s-reading-tools.md) and [1844](1844-a-default-prompt-s-example-is-one-any-repository-could-have.md)

## Context
A Taster's `changes` verdict sends a batch back to coding before the pull request opens ([ADR 0354](0354-every-finding-of-a-taster-goes-back-along-one-on-findings-route.md)), and a review after it opens sends it back again through a submitted review ([ADR 0432](0432-a-submitted-review-sends-a-batch-back-and-each-remark-and-failing-check-is-judged.md)).
That review still found what the Tasters passed.
Of the pull requests opened on 9 and 10 December, 25 of 46 were sent back by it.
A re-review on 10 December of five pull requests merged on 7 and 8 December, with the same rules, would have sent back four of them: #1625, #1634, #1655 and #1664, and not #1649.
The findings fall into six kinds, each seen more than once:
1. Old stored data and replay: the store keeps less than a later step needs (#1740), and old events no longer parse or replay as a false sign (#1664).
2. The order of reads, races and locks: text read before its time, so an edit between two reads is never scanned again (#1744), and a write lock held while every event is parsed (#1634).
3. Size and growth: no cap on a list or an input, or a hard limit that a growing repository will pass (#1625).
4. Model or person text reaching GitHub, a path or a command without the filters: a pull request body built without `withoutSecrets` (#1745).
5. The order's checkboxes and the plan's doneWhen left unmet, or a record that says something the code does not do (#1737, #1744).
6. Recipe shapes the change does not handle: a step that chooses proposals inside a parallel group hangs its batch (#1655).

## Decision
- **The default diff lenses name the kinds they look for, each with one line of how to check it on a diff, and no lens is new.**
  Correctness gets kinds 1, 2 and 6, security gets kind 4 and the growth half of kind 3, acceptance gets kind 5 (every item under What to build in the order and every doneWhen of the plan entry, each unmet one named, and an item that a record claims built but the code does not do), and test design names the missing test for each kind.
  The lenses ship to every repository a Brewery works in, so each kind is put in general terms, and a name from Foedrum's own code (`withoutSecrets`, a parallel group) is an example of it, never the only form.
  Each lens keeps the sections it had, so a Brewery's copy of a lens ([ADR 0440](0440-a-person-writes-a-lens-from-a-copy-of-a-default-lens.md)) still starts from the same shape; correctness and security add one, below.
- **Correctness and security end with "How to prove it"**: do the audit an order asks for over the whole repository, open every guard the change relies on, date each stored field the change reads with `git log -S`, and count a list's or an input's size in the repository today, and the work it gives the step that reads it, against its cap.
  Naming the kinds alone did not raise more of the review's findings; these lines found two that the kinds alone missed in two runs each (see the pull request).
- **The Cellarman's and the Gauger's prompts name the same kinds as things to get right before they end**, so that a change is right the first time and not judged twice.
  Each brewer's version rises with its prompt.
- **`docs/design/recipes/tasting.md` says what each default diff lens looks for.**
- **The proof is a count and belongs to the pull request:** the tasting steps run with the old and the new lens text on the heads the review sent back and on the merged heads, and the pull request gives how many of the review's findings each version raises.
  No test pins that count, as it needs the comparison harness and a key that stays out of the repository.

## Consequences
- A Taster reads six more kinds in its lens and so a few hundred more tokens a lens; the lens-cost page's figures show what that costs.
- A Brewery that copied a default lens keeps its old text and gains nothing until it copies again.
- A kind the lenses name is a way to look, never a finding by itself: a Taster still reports only what it ties to a line, of the change or, for an audit the order asks for, of the code the audit reached.

## Existing Brewery
Nothing by hand: a Brewery with no copy of a default lens or brewer reads the new text at its next run.

## Alternatives considered
- **A new lens for the review's kinds:** the kinds belong to the question each lens already asks, and a new lens adds a Taster to every batch, as [the tasting page](../design/recipes/tasting.md) describes the lens steps.
- **Only the writing brewers' prompts:** a writer that misses a kind is still judged by a Taster that does not look for it.
