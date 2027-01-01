# 2415. The red proof does not search what loaded tests printed

Date: 2026-12-31 · Status: Accepted · Amends [0078](0078-the-red-proof-reads-the-test-report-and-testsunchanged-compares-lines.md) and [0535](0535-the-red-proof-leaves-a-failed-assertion-s-text-out-of-its-load-error-search.md) (the text outside any test is no longer always searched for a load error)

## Context

The red proof searches the text of a report that belongs to no test, since that is where a runner says why a test file did not load.
A TAP report puts what the tests print there too, and JUnit writers a suite's `system-out` and `system-err`.
One older, passing test that logged an error it handled, such as `SyntaxError: …`, then refused the red step of every order in its repository.
A round that corrected the step's own test could not help.

## Decision

Text is left out of the search where the report shows that the tests which can have printed it loaded:

| Report | Left out | Still searched |
| --- | --- | --- |
| node, TAP | every comment, when node wrote every point (each has its `duration_ms` key) and none is a whole file's failure (the `exitCode` key) | every comment, once a file failed as a whole or a point is not node's |
| another TAP writer | nothing | every line outside a point |
| JUnit | the output of a suite one of whose own tests passed or failed on an assertion | the output of any other suite, and the lines xUnit's adapter writes itself (`[xUnit.net 00:00:00.49] …`), which say what it could not load |

The text of a failing test is searched as ADR 0535 says.

## Consequences

- A run in which a file did not load, beside a test that logs such an error, is still refused, and the reason may quote the test's line, since the two are not told apart.
- A runner other than node that puts what tests print into its TAP report is still refused for it.
- **Migration:** none. An existing Brewery changes nothing.

## Alternatives considered

- **Search only the comments right before the failed file's point:** what a process writes last may reach node after its point, and a file that did not load would pass.
- **Leave out every suite's output:** some runners say there, and nowhere else, that nothing loaded.
