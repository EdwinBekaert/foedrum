# 1910. A survivor run whose test check did not exit is left unjudged

Date: 2026-12-16 · Status: Accepted · Amends [1897](1897-a-gauger-round-a-mutant-step-sent-back-that-adds-a-test-is-proven-by-a-test-killing-a-survivor.md) (the survivors it lists as unjudged) · Amended by [2213](2213-a-later-gauger-round-on-code-may-strengthen-tidy-or-show-a-mistake.md)

## Context
A Gauger round a mutant step sent back is proven by its new tests killing the survivors ([1897](1897-a-gauger-round-a-mutant-step-sent-back-that-adds-a-test-is-proven-by-a-test-killing-a-survivor.md)). A survivor's test run that ended any way but exiting or its own time limit (it never started, a signal such as the out-of-memory killer ended it, or it wrote more output than the process runner allows) usually writes no report, and a missing report is skipped. The survivor then counted as neither killed nor unjudged, so with one survivor the round was refused with "no new test fails on a surviving mutant": an environment problem refused the Gauger's round. The mutant step's own verdict of a run leaves such a run unjudged.

## Decision
- **A survivor whose run did not exit is unjudged.** A survivor run whose test check ended unstarted, signaled or with too much output, and not by its own time limit, is left unjudged with how it ended, as one that did not run already is. Any report such a run left is not read: it is no verdict either way.
- **The rest of 1897 stands.** When no new test kills another survivor, an unjudged survivor ends the step Stuck naming it, never refused; a run ended by its own limit still kills every new test.

## Consequences
- The list of unjudged survivors in 1897's Decision and in the red proof's design page also holds a run whose test check was unstarted, signaled or ended for too much output.
- A stop of the attempt still ends the step cancelled before any survivor is judged.
- **Brewery migration:** none: the engine restarted with a pull reads the new rule.

## Alternatives considered
- **Read a report such a run left behind:** a run cut off mid-way holds a part of the tests, so a test missing from it says nothing and a failed one may be the signal's doing.
- **Refuse the round, as before:** an environment's failure would keep refusing the Gauger's round.
