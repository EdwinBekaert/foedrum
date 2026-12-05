# 0535. The red proof leaves a failed assertion's text out of its load-error search

Date: 2026-12-04 · Status: Accepted · Amends [0078](0078-the-red-proof-reads-the-test-report-and-testsunchanged-compares-lines.md) (a failed assertion's text is no longer searched for a load error) and [0269](0269-the-red-proof-refuses-net-s-assembly-and-type-load-failures.md) (the .NET rule is kept for the runners whose report marks no assertion)

## Context
Check 2 of the red proof joins the text outside any test with the failure text of every failing test and refuses at the first line that names a load, compile, import or collection error.
A failing test's own text is read on purpose, since the code under test may throw such an error.
But a failed assertion's message is also that text.
On 2026-11-30 (Brewery #61) a test failed on an `assert.match` whose message printed the expected phrase "a missing file, import or compile error", and `compil(e|ation) (error|failed|failure)` refused the run, though the test loaded, ran and failed on its assertion as a red test should.
The same happens to any test whose expected or actual text holds `Cannot find module`, `SyntaxError` or another of the words.
ADR 0269 narrowed the rule for .NET only, by exception type.

## Decision
Only the runner's own load failure counts as a load error, never the text of a test's assertion, and the report's own field tells the two apart, not words:

| Runner and report | The field that marks a failed assertion | Where none does |
| --- | --- | --- |
| node, TAP | the failed test's diagnostic key `code: 'ERR_ASSERTION'`, a key of the block's own | |
| node, JUnit (`--test-reporter=junit`) | none: its `<failure>` is typed by the failure's kind, not the error's name | the text is searched, as before |
| vitest, JUnit, JUnit 5, JUnit XML | a `<failure>`, never an `<error>`, whose `type` has the last name `AssertionError` or `AssertionFailedError` | |
| pytest, JUnit XML | none: its `<failure>` carries a message and no type | the text is searched, as before |
| xunit and dotnet, TAP or JUnit XML | none | the text is searched, with ADR 0269's rule by exception type |

- `ReportedTest.assertion` is set, on a failed test only, when the report's field says so; `judgeMapped` leaves such a test's failure text out of the search.
- Everything else is searched as before: the text outside any test (a test file that did not load, a collection error, a compile error), a test that failed with another code or type (the code under test threw `ERR_MODULE_NOT_FOUND` or an `ImportError`), and a kind's run that did not exit with code 0.
- A test that has more than one failure element is an assertion only when every one of them is.

## Consequences
- A Gauger no longer words an assertion around the load words; a failed assertion that quotes them proves red.
- For node's JUnit, pytest, xunit and dotnet a failed assertion that quotes a load word is still read as before, until their reports give a field to read; a node repository that wants the rule uses node's TAP report.
- A JUnit assertion failure's system output is part of its failure text and is left out with it.

## Alternatives considered
- **The text's shape (a leading `AssertionError`):** a word match again, which a message can forge.
- **Only the .NET rule's way, by exception type, for every runner:** node's TAP writes the error's message, not its type, in `error:`; its `code` is the field.
