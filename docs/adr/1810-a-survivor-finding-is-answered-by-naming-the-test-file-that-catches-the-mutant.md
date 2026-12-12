# 1810. A survivor finding is answered by naming the test file that catches the mutant

Date: 2026-12-13 · Status: Accepted · Amends [0319](0319-brett-s-survivors-are-listed-where-findings-are-and-a-blocking-brett-step-sends-them-back.md) (the round sent back along a survivor may answer it by naming the test file that catches it, which the engine checks) and [0435](0435-a-driver-moves-an-unstarted-attempt-s-deadline-on-a-round-that-dismisses-every-finding-needs-no-commit-and-a-brewer-may-git-rm.md) (in a round sent back along Brett's survivors, a `fixed` disposition that names a test file also answers a finding with no commit)

## Context
Since #1808 a mutant that its own test files do not catch is `survived`, with no run of the whole check, and a blocking Brett step turns each survivor into a finding. The round sent back along them answers a survivor by adding a test. When a test that catches the mutant already exists, the round could not say so and have it checked: it added a test anyway, or the survivor stayed.

## Decision
- **A `fixed` disposition may name the test file.** In the out doc of a round sent back along a Brett step's survivors, a `fixed` disposition at the survivor's `file` and `line` takes an optional `test`: a path from the repository root. `test` belongs to `fixed` alone.
- **The engine checks the claim.** Once such an attempt succeeded, the engine runs the survivor's edit again in a scratch tree at the commit Brett tested, against the named file alone, judged against an unmutated run of the same file as a mutant's run is (a test that fails more often, passes less often or no longer reports kills it; one that already failed kills nothing). The run takes the step's deadline as a mutant's does: none starts when it could not end a minute before it.
- **A named file goes through the checks of one Brett names:** a plain path, inside a test area of the map, a file at the commit, and no helper, fixture, data file or file of a test kind. A claim at a place that holds no survivor of the step is left open; a `fixed` with no `test`, or with no file or no line, claims nothing.
- **Killed answers the finding, naming the test that failed.** Survived, timed out, not judged, refused or not run leaves the finding open with why, and the attempt fails, retryable, so the round answers it again: a claim the engine finds false never lets the round end done with no commit.
- **The answers are recorded.** The round's `step.finished` holds a `survivorAnswers` list, one entry per claim: the place, the file named and the verdict, `killed` by the test that failed or `open` with why, each text cut and filtered as a mutant's are. `foedrum replay` prints them.
- **A `fixed` that names a test answers a finding with no commit** in a round sent back along Brett's survivors, beside `dismissed` and `pre-existing`; a `fixed` with no test still needs a commit, and in any other round `fixed` is no answer with no commit, as before.

## Consequences
- A survivor a test already catches is answered without a commit, and the engine, not the brewer's word, says it is caught.
- A claim costs one unmutated run of its file, shared by the round's claims on that file, and one run per claim.
- A later Brett attempt proposes its mutants afresh: a killed answer closes the finding of its round and does not make Brett keep a verdict.
- **Brewery migration:** none: the engine restarted with a pull reads the new rules; the Gauger's prompt is version 27.

## Alternatives considered
- **Trust the named file:** the brewer's word would close a finding no run showed was caught.
- **A claim that the engine finds false ends the round blocked:** the next round is a retry of the same attempt, which keeps its session and answers again; a block would stop the batch for a mistake of one answer.
- **Run the whole check against the mutant:** that is Brett's confirming run, which the round already failed.
