# 0500. A Cellarman that writes the code again is given what the attempts it left out did

Date: 2026-12-02 · Status: Accepted · Amends [0358](0358-an-older-test-changes-only-in-the-gauger-s-red-commit.md) (the Cellarman that "writes the code again" after a Gauger round is told what the attempts it leaves off its branch did; where it starts does not change), [0191](0191-the-step-a-findings-route-goes-back-to-records-a-disposition-for-each-finding.md) (the earlier rounds' findings also go to a Cellarman that writes the code again, and a Taster's text names a fixed finding missing again as a regression)

## Context
A route back to the Gauger after the code (Brett's survivors, or the Cellarman's own blocked findings) starts the Gauger at its own latest success, before any code, and the Cellarman after it starts at the Gauger's tip ([ADR 0358](0358-an-older-test-changes-only-in-the-gauger-s-red-commit.md), `attemptStart`).
The Cellarman, Finer and base-merge commits of every attempt before that round stay off the branch, and the Cellarman was told only to make the Gauger's tests pass.
Nothing gave it the Taster findings that earlier rounds had fixed, so a fix no test pins was lost.
On Brewery #73 (#1268), implement #2 and #4 fixed the findings of taste #1 and #2; mutants #3 sent the batch to the Gauger, and implement #5 wrote the whole change again without those fixes and left the first out on purpose, since no test asked for it.
Taste #3 found all three again, the first as major.
The same cost made Brewery #63 (#1233) and #70 (#1232) rebuild their code.

## Decision
- **Where the attempt starts does not change** ([ADR 0358](0358-an-older-test-changes-only-in-the-gauger-s-red-commit.md)): a Gauger's round is proven before the code, and the code is written again from there.
- **A Cellarman that writes the code again is given two inputs.** It is the brewer whose out doc is a pull request's (`PULL_REQUEST`), and it writes the code again when the latest earlier attempt of its step in the batch's current run that ended with a tip has a tip that its own start commit does not hold (`merge-base --is-ancestor`): a Gauger round started it off that attempt. Then each earlier attempt whose tip its start does not hold is listed, so the commits of a first rewrite are listed on a second. A retry that starts afresh gets them too; a resumed attempt holds them in its session.
  - `leftOut`: the commits those attempts made and the branch lacks, oldest first, each with its sha, subject and diff as `git log -p` prints them (`leftOutFor`, `src/brewers/attempt-plans.ts`). Per attempt the range is from where it started to its tip along the first parent, without merges, so a base merge and the base's commits it brought in are not listed ([ADR 0164](0164-a-batch-merges-its-base-before-its-last-check.md)); an earlier rewrite's commits are listed on a second rewrite. Past 64 KiB, the limit of the route input and the earlier findings, the diffs give way to each commit's sha, subject and files.
  - `earlierFindings`: the findings of every earlier round of the current run of the Taster steps whose findings went back to this step, with what was done with each (fixed, dismissed, pre-existing, open, ignored), as a Taster's later round is given them ([ADR 0191](0191-the-step-a-findings-route-goes-back-to-records-a-disposition-for-each-finding.md)). A parallel group's route is recorded as coming from its first blocked child ([ADR 0349](0349-a-group-s-round-back-carries-every-finding-of-the-round.md)), so every Taster child of that group is among them, not only that one. A Taster whose findings go to another step, such as `taste-tests` to the Gauger, is not among them. The input is named for the steps whose rounds it holds, a person's review round ([ADR 0432](0432-a-submitted-review-sends-a-batch-back-and-each-remark-and-failing-check-is-judged.md)) included, in the order the rounds ran. None when no such round ran.
- **The engine's text says that each finding marked fixed must hold again in its code**, whether or not a test asks for it, and that a dismissed or pre-existing finding stays as it was settled.
- **A Taster's text says** that after a rewrite a fixed finding that is missing again is raised once as a regression, naming the old finding, not as a new one.
- **A Cellarman that keeps its own commits gets nothing new**: the first code after the tests, and a round a Taster's findings sent back, which starts at the Cellarman's own branch, a round after a rewrite included: its start holds the latest attempt's tip.

## Consequences
- A rewrite starts with the fixes of the rounds before it listed, and a fix that a rewrite loses is named as a regression by the Taster.
- A Cellarman after a Gauger round costs one ancestor check per earlier attempt that ended with a tip, and two `git log` calls for each of those it lists, in the Brewery's clone, with no hook or textconv ([ADR 0137](0137-the-push-its-lookup-and-the-worktree-fetch-run-in-the-clone-again.md)).
- The Finer, whose attempts are also left off the branch by a Gauger round, is given nothing, and its commits are not in `leftOut`, which lists the Cellarman step's own attempts: the order is the Cellarman's, and what the Finer simplified shows in the Cellarman's later diffs only as the code they patch. A Finer's commits listed too is future work, if a rewrite is seen to lose a simplification.
- No event, schema or recipe field changes. The Cellarman's brewer file is unchanged; the inputs and the text are the engine's.

## Alternatives considered
- **Keep the code across a Gauger round.** [ADR 0358](0358-an-older-test-changes-only-in-the-gauger-s-red-commit.md)'s choice stays: the Gauger's round is proven before the code.
- **Give only the findings.** A fix is told by a finding's line, but the code that made it is the best account of how; the diff is there to be read, and bounded.
