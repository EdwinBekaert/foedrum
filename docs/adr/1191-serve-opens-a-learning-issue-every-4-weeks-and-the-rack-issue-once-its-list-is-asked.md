# 1191. Serve opens a learning issue every 4 weeks, and the rack issue once its list is asked

Date: 2026-12-09 · Status: Accepted · Amends [0387](0387-serve-opens-a-rack-issue-every-4-weeks.md) (at the 4-weekly time serve opens a learning issue, and the rack issue only once that learning batch has asked its list), [0908g](0908g-repitch-waits-for-a-person-then-a-read-only-cropper-proposes-what-the-brewery-keeps.md) (repitch is started by a person or by the issue serve opens) and [0033](0033-chaos-tests-effects-found-by-key-and-leases-at-start.md) (the learning issue is a second external side effect opened outside the ledger, found again by its label) · Amended by [1893](1893-foedrum-jsonc-schedules-are-run-by-serve.md)

## Context
Rack archives finished batches about 30 days after their newest attempt and removes them from the store (ADR 0383).
Foedrum never reads the archive, and the learning recipe, `repitch`, reads every batch the store holds (ADR 0908g).
So a batch archived before a learning run is never read by one, and nothing started a learning run: serve opened only the rack issue every 4 weeks (ADR 0387).
The maintainer decided on 2026-11-26 and 2026-11-27 (#908): serve opens the learning issue at the 4-weekly time, and the rack issue after it.

## Decision
- At the 4-weekly time, serve opens a Brewery issue labelled `recipe:repitch`, the learning issue, in place of the rack issue.
  The time is the one of ADR 0387, read from the rack issues: every rack issue is closed and the newest was opened 28 days ago or more, or, with none, the oldest batch in the store was ordered 28 days ago or more.
  The issue is titled `Learn from the batches`; its body says what the recipe does, that the rack issue follows once the list is asked, that nothing runs until `foedrum approve <n>`, and that closing the issue skips this learning.
- A learning issue newer than every rack issue is a cycle under way.
  Once its batch has asked its list, serve opens the rack issue (`learningAsked`, `src/engine/rack-schedule.ts`).
  A batch has asked when it brews `repitch`, is of a Brewery issue and not a target repository's, and is Stuck with a `needs_input` reason, the question that lists the proposals, or made such a stop before: a person's answer given before serve's next read does not lose the cleanup.
  A learning batch that ended without a question (no proposal kept, `on_tap`) or that a person cancelled has nothing more to ask, and counts as asked: the cleanup is not held off for good by a list that never comes.
  The person may answer the list later: rack does not wait for the answer, and rack itself, its approval and its archive do not change (ADR 0383).
- While that learning issue's batch has neither asked nor ended, serve opens nothing until the learning issue is closed or 28 days old: a person's gate is waited for, as for an open rack issue (ADR 0387), but for no longer than one 4-weekly cycle.
  A person who does not want the learning closes the issue, and the rack issue opens at the next read: skipping the learning never skips the cleanup.
  The next learning issue opens 28 days after the newest rack issue, as ADR 0387 says.
- While any rack issue is open serve opens nothing in that cycle, and a rack issue newer than the newest learning issue ends the cycle, so serve opens no second rack issue beside one, and a learning issue a person opened counts like serve's (ADR 0387).
- Serve finds the learning issue again by its label, as it finds the rack issue (ADR 0387): it reads the issues labelled `recipe:repitch` and `recipe:rack`, open or closed, at its start and then at most once an hour (`githubLearningIssues`, `src/github/rack-issues.ts`), and takes the newest of each kind by its time.
  It says `opened the learning issue <brewery>#<n>`; a read or an open that fails still says `the rack check failed: …`.
- A person can still start a learning run at any time, with a Brewery issue labelled `recipe:repitch`.
- A Brewery without a `rack` recipe gets neither issue.

## Consequences
- **What an existing Brewery must do: nothing.** Foedrum has no release. A Brewery with a `rack` recipe gets a learning issue where it got a rack issue, and its rack issue once the learning batch has asked; one without a `repitch` recipe has a learning issue the intake cannot route, which a person closes to skip.
- The intake orders the learning issue as any labelled Brewery issue, so only when its author is in `users` (ADR 0068), as for the rack issue (ADR 0387).
- The rack issue comes while the learning batch waits for its answer, so the cleanup is no longer held by a list nobody answers.
- Nothing closes a learning issue when its batch ends, as the engine closes rack's (ADR 0387); the next cycle does not need it, since it compares the issues by their time.

## Alternatives considered
- **Rack waits for the answer to the list.** A person who does not answer would stop the cleanup for good; the maintainer decided it does not wait.
- **One issue that runs both recipes.** A recipe is one pipeline with one label; the two keep their gates and their own start by a person.
- **A date or a marker for the cycle.** The issues on GitHub and the learning batch's state are the record, as in ADR 0387.
