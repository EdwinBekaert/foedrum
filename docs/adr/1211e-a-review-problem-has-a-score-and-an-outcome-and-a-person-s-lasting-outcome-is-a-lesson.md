# 1211e. A review problem has a score and an outcome, and a person's lasting outcome is a lesson

Date: 2026-12-29 · Status: Accepted · Amends [0908a](0908a-a-learning-batch-lists-proposed-rules-and-guidance-changes-a-person-accepts-by-number.md) (a proposal's source may also be a person's lesson, by its batch and number), [0908d](0908d-the-learnings-input-gives-the-proposing-brewer-every-batch-s-handovers-receipts-and-signs.md) (the `learnings` input also holds the lessons a person gave), [0908e](0908e-a-learning-list-offers-only-the-proposals-that-enough-batches-cite.md) (a proposal that cites a person's lesson is offered without the count of batches), [0908f](0908f-an-option-of-a-learning-list-quotes-the-evidence-of-its-sources.md) (an option also quotes a cited lesson), [1190d](1190d-the-accepted-proposals-become-one-change-per-repository-and-one-in-the-brewery.md) (a pull request's body may hold back what a cited lesson says, which the option shows), [1211c](1211c-the-barkeeper-has-the-last-word-on-ready-to-merge-and-reviews-run-when-asked.md) (a review's record also holds each problem's score and whether its case was run, and a verdict's message names the problems left and without an outcome), [2228](2228-the-barkeeper-groups-files-labels-and-closes-issues-and-sends-a-pull-request-back.md) (`send-back` may also take problems of a review with its note), [1211d](1211d-a-follow-up-review-reads-what-changed-and-a-pull-request-waits-until-another-is-merged.md) (a follow-up is not asked about a problem that was left) and [2061](2061-the-cropper-proposes-a-do-not-apply-when-for-a-rule-argued-as-not-applying-in-more-than-one-batch.md) (an exception that cites a person's lesson needs no second batch), and [2226c](2226c-foedrum-once-runs-what-the-engineer-asks-and-every-text-says-who-typed-it.md) (`once` also lets the Barkeeper record a lesson with `point --always`, a command of no kind)

## Context
A [review](1211c-the-barkeeper-has-the-last-word-on-ready-to-merge-and-reviews-run-when-asked.md) recorded its problems with a number, a place and evidence, and nothing said how sure it was of one, whether its case was run, or what became of it.
A problem a person decided to leave came back in the next review, and what that person knew reached no rule.
A problem a review did not find was counted nowhere.

## Decision
- **A score.** Each problem has a `confidence` from 0 to 1, the meaning it has for a Taster, and says whether its case was run or only read; a case said to be run names its command. A command the session's events do not show is marked `not shown`; the problem is never dropped and never shown as run. No value of the score sends a pull request back or holds it.
- **What a problem is** is written in the review's instructions: something goes wrong, the issue is not met, or a text is untrue. The session gets the kept house-yeast rules of the changed files as they are when it starts, a repository's own as the branch it merges into holds them, follows them and reports nothing a rule settles.
- **An outcome.** `foedrum point` records a problem as to fix, or as left with why; `send-back --points` records it as to fix and takes it to the brewers. A later outcome replaces an earlier one. The Barkeeper needs no right for it while `barkeeperDecidesReady` is on. A verdict's message names what was left and what has no outcome, and neither holds the pull request back.
- **A lesson.** `--always` records the outcome as a lesson too. It is a person's decision: the Barkeeper is refused it but through `foedrum once`, which asks the engineer. The next `repitch` gets the lessons in its `learnings` input, and a proposal that cites one is offered without the count of batches, an exception too, until a person left it out; a lesson given again after the cropper of that list started counts as new, since the list never read what it says now. Accepting and writing a proposal are unchanged, so no rule reaches a prompt before a person accepted it. A learning pull request quotes a lesson's problem and reason only where everyone who reads it may read the repository the lesson is about and each of the Brewery's repositories those words name, since a lesson from a private repository could otherwise be posted in a public one.
- **A miss.** An issue with a line `Missed in <owner>/<repo>#<number>`, opened by someone in `users` after that pull request's review finished, is a miss of that review. `foedrum lenses` prints the reviewed pull requests and each miss.

## Consequences
- The score informs a person and the Barkeeper; what it says is a model's own judgement and is measured by nothing yet.
- One person's word is enough for a rule to be proposed. A person still accepts it.
- A problem left is not given to a follow-up review as open, and a later review is told it was left and why.
- A miss counts only when someone writes the line, so the count is a floor.
- A rule that cites only lessons has no attempt a proof could run again, and the list marks it so.
- A store written before this change still reads: a problem without a score shows none.
- No setting is added, so a Brewery that uses the default Cropper and Barkeeper changes nothing by hand.
- A Brewery with its own `cropper.md` takes the text of `defaults/brewers/cropper.md` about a person's lesson: without it, its Cropper is not told that one lesson is enough, what to propose from it or how to cite it.
- A Brewery with its own `barkeeper.md` takes the text of `defaults/brewers/barkeeper.md` about `foedrum point`, `--points` and `--always`: Foedrum's guide, which its session still gets, names them, but not when to settle a problem and when to ask the engineer.

## Alternatives considered
- **A score that sends a pull request back by itself:** the score is the reviewing model's own, and text a pull request holds could raise it.
- **A problem with no outcome holds the pull request:** a verdict already is the last word, and its message names what is open.
- **A pull request with the rule right after the answer:** the learning list already asks a person and proves a rule, and a second way to a rule would skip both.
