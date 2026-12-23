# 2213. A later Gauger round on code may strengthen, tidy or show a mistake

Date: 2026-12-23 · Status: Accepted · Amends [0366](0366-deep-brew-builds-a-change-that-can-reach-a-lot-through-every-diff-lens-and-a-blocking-brett-step.md) (the default Gauger a Brett step sends back may strengthen a test instead of adding one), [0474](0474-a-gauger-round-the-cellarman-sent-back-that-only-updates-older-tests-is-proven-by-passing.md) (the Taster of the tests sends a round that may edit what a Cellarman's may, and such a round may add a helper), [0528](0528-a-gauger-round-that-only-updates-tests-is-proven-by-passing-whoever-sent-it-and-the-tests-guard-hands-over-to-the-gauger.md) (a survivor round that only changes tests owes a kill instead), [1798b](1798b-a-gauger-round-that-starts-on-code-and-changes-only-tests-or-nothing-is-proven-by-passing.md) (a survivor round on code that changes tests owes a kill), [1798e](1798e-a-gauger-round-that-starts-on-code-and-adds-a-test-is-proven-by-passing.md) (a round on code that adds a test may add a helper in no area too, when the Cellarman's findings, the guard's hand-over or the Taster of the tests sent it), [1798f](1798f-a-findings-routed-gauger-round-on-code-may-correct-a-line-the-first-round-added.md) (a round that Taster sent may correct a line and add tests), [2009](2009-a-sent-back-gauger-round-may-update-a-test-file-any-step-of-the-batch-added-before-it-started.md) (a new helper the batch never held no longer makes such a round proven red), [2015](2015-a-sent-back-round-proven-by-passing-is-refused-for-a-skip-its-change-adds.md) (a survivor round its own red test proves is refused for such a skip too), [1910](1910-a-survivor-run-whose-test-check-did-not-exit-is-left-unjudged.md) (an unjudged survivor leaves no round Stuck whose own test fails on the code, and a changed test's kill counts too), [2016](2016-a-round-that-renames-or-rewrites-the-first-round-s-tests-adds-no-test.md) (a survivor round that only renamed tests owes a kill), [1897](1897-a-gauger-round-a-mutant-step-sent-back-that-adds-a-test-is-proven-by-a-test-killing-a-survivor.md) (a survivor round may strengthen a test instead of adding one, its own red test proves it, and it may remove a first-round line only inside a test that shows something, unless it added a test and is proven by its kill alone), [1968](1968-a-findings-round-on-code-that-updates-older-tests-may-edit-a-kind-s-test-and-a-helper.md) (a new helper counts as an edited one, and the Taster of the tests sends such a round too), [2127](2127-a-batch-gets-one-mutants-send-back-and-nothing-in-its-round-sends-it-back-again.md) (a survivor round whose own test fails on the code goes on and the survivors it leaves go to the follow-up, and one that adds no test can be refused for killing nothing) and [2144b](2144b-a-test-a-round-moves-to-another-file-is-no-added-test.md) (a survivor round that only moved tests owes a kill)

## Context

The Gauger's rounds after the code is written were refused for doing what they were sent to do.
A round for surviving mutants that made a test stronger added no test, so the proof had nothing to kill with and no test failed.
A round for those survivors that found a real mistake in the code was refused because its new test failed.
The Taster of the tests asked for a line of the first round to change and a test beside it, which read as weakening a red test.
A round that put shared setup in a new helper file changed a file the base did not hold, so it was not proven by passing.

## Decision

These concern the rounds sent back once the code is written.
The Taster's and the helper's rules ask for a round that starts on code, and a round for a mutant follows the code it tests.
- **A survivor round may strengthen.** A round a mutant step sent back that added no test, changed a file in a test area and otherwise only helpers in no area (as below) is proven by a kill: a test in a file it changed passes on the code and fails on a survivor.
- **Its own red test proves it.** When a round a mutant step sent back changed only test files and such helpers, and every test that fails on its code is one it added or changed, failing by its own assertion, the round is proven red and goes on in recipe order. The survivors that neither an added test nor a test in a file it changed kills are recorded on the red step's `step.finished` (`survivorsLeft`) and go to the follow-up.
- **A survivor round keeps the first round's other lines.** When its own red test proves it, or it added no test and is proven by a kill, a line the first round added may be removed only inside a test that fails on the code or on a survivor. A round that added a test and is proven by its kill alone may change any line, as under 1897.
- **Only a single test kills**, never a group, which fails with any of its tests.
- **A changed test** is one in a file the round changed with a line added between its declaration and the next line indented no deeper that closes nothing.
- **The Taster of the tests may correct.** A round its findings sent back may remove a first-round line, edit a test of a kind and a held helper, and add tests, as long as every test passes. It reads the round next. Another Taster's round keeps its rule.
- **A new helper counts as an edited one** in a round the Cellarman's findings, the guard's hand-over or that Taster sent: a file in a `helpers`, `fixtures`, `__fixtures__` or `__mocks__` folder that lies in no area of its module.
- **The Gauger's prompt says so** (`defaults/brewers/gauger.md`): for each surviving mutant it adds a test or strengthens one that is there, whichever keeps one test per behaviour, and it keeps a test that fails by its own assertion because the code holds a real mistake.

The other protections stay: a skip the change adds, a load error, a changed program file and, in any other round, a removed first-round line.

## Consequences

- A batch under way needs no change, and a Brewery changes nothing by hand.
- A survivor round that only removes, renames or moves tests now owes a kill. When it kills none, the batch goes on and the survivors go to the follow-up, as 2127 says.
- A run that reaches its time limit kills every new test, so in a round that added none it kills none.
- A report that places a test at no line shows no change to it, so only an added test can prove such a round red. A test the round only removed lines from is not its own either.
- A failing test is the round's own only when its report marks a failed assertion, so where a report has no such mark (node's JUnit, pytest's, xunit's), a round judged by its kills is refused for any failing test.
- The change to a test is read by indentation, so a test written against the file's indentation may be read short or long.
- A round proven by a kill alone still records no survivor it left, as before.
- A removed line's test is found by the line that opens it (`test(`, `it(` or Python's `def`) and by indentation, so where the rule above holds, a changed import or shared helper of the first round is refused, and so is a line of a test declared another way.
- That line is read as the file stood before the round, so where the rule above holds, a first-round test the round renamed is refused too: it cannot be told from a test put in the place of another. The Gauger's prompt asks it to keep the name of a test it strengthens.
- A round that kills nothing and fails no test goes on with what it removed, and its survivors go to the follow-up.
- Code: `addsToTest`, `changeAt`, `lineOutsideTests` and `judgeMapped` in `src/checks/red-proof.ts`, `redTests`, `killedSurvivors` and `removedOutside` in `src/checks/mapped-proof.ts`.
