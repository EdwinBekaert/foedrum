# 1192f. A proof whose source issue changed asks the engineer to continue or skip

Date: 2026-12-11 · Status: Accepted · Amends [0368](0368-an-issue-changed-after-its-approval-asks-the-engineer-whether-to-continue.md) (the order check also guards the source issue of a prove attempt, which a Brewery batch runs) and Amends [1192e](1192e-a-prove-step-proves-each-kept-rule-before-the-list-is-asked.md) (a prove attempt is held when its source issue changed, and a skipped proof stays out of its round) · Amended by [1797c](1797c-a-proof-runs-with-the-inputs-it-can-make-and-the-list-names-those-that-changed.md) and [2131](2131-an-attempt-that-cannot-reach-github-at-its-start-waits-and-tries-again-and-spends-no-attempt.md)

## Context
A prove attempt (ADR 1192e) runs a Bash-capable brewer again on an attempt of an earlier batch, its source, which read the issue of a claimed order: its title, its body and its comments. The order check of ADR 0368 guards a claimed order's own attempts, and a prove attempt belongs to a Brewery batch, which has no claimed issue, so it checks nothing. Anyone can edit that issue after its approval, and the edit would reach the proof's brewer.

## Decision
- **The driver checks the source issue before a prove attempt starts** (`changedProof` in `src/engine/driver.ts`), before `step.started` is recorded, with the same order check as a claimed order (`createOrderCheck`), given the source batch and what the proof reads of it. A source with no `repo`, a Brewery order, is never checked.
- **What counts**: a change of the title, an edit of the body, and a comment made or changed, by anyone but Foedrum, after the later of the source's approval (its label, its order or its own continue) and the proof's own approval. A comment counts only up to the highest id the source attempt heard on that repository and issue (its `commentsHeard`, the repository compared without case): a later comment never reaches the proof's brewer.
- **The Stuck reason `proof_changed`** (`stepId`, `attempt`, `repo`, `issue`, the first five `changes`, `more`, `upTo`) holds the scheduled prove attempt through the engine command of that name; the batch's options are `answer` and `cancel`. The other prove attempts of the step run side by side, so the attempt need not be the step's latest. A read that fails throws, sets the batch aside for the drive and spends no attempt, as in ADR 0368.
- **One question**, `The issue this proof runs again changed after it was approved: continue with it as it is now, or skip the proof?`, answered with `continue` or `skip`. A `stop` is no answer, and no note is taken: no brewer reads it.
- **Continue** records `proof.approved { batchId, stepId, attempt, upTo, by, via }` for the attempt that runs the held proof again, right after its `proof.chosen`, and never `order.approved`: the source batch's `approvedUpTo` is unchanged, so its later attempts read no comment a person did not see. The approval is of that proof alone, up to what the question showed. A retry of an approved proof keeps the approval, so only a change after `upTo` asks again; the proofs of a new round of the list inherit none.
- **Skip** leaves that proof out and asks the list once the other proofs ended, as the end of the last prove attempt does. A skipped proof stays out of its round whatever resumes the others (an answer to another held proof, a retry of the step); a later round of the list proves its rule again.

## Consequences
- No shipped recipe has a `prove` step yet, and nothing starts a prove attempt, so nothing asks this question until the attempt that runs a proof lands.
- The check reads the issue of the one scheduled attempt the driver starts next, so it asks about one proof at a time.
- The source's own continue (`order.approved`) approves the proof's reading too; a proof's continue never moves the source's.
- An older Foedrum cannot read `proof_changed` or `proof.approved`; a Brewery with several drivers updates them together.

## Alternatives considered
- **A continue records `order.approved` on the source.** It would move the source's `approvedUpTo`, so the source's later attempts would read comments no person saw.
- **One `proof.approved` per source, shared by every proof of it.** Proofs of one source may have heard up to different comments; a continue shown one proof's changes would approve another's unseen comment by time.
- **Count every comment of the issue.** A comment the source never heard reaches no brewer, so asking about it costs the engineer's time for nothing.
