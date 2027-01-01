# 2414. Node's JUnit failure of a file with no test reported is a load error

Date: 2026-12-31 · Status: Accepted · Amends [0274](0274-the-red-proof-reads-line-coverage-of-the-change-and-a-test-map-not-test-names.md) (what counts as a load error in check 2) and [0535](0535-the-red-proof-leaves-a-failed-assertion-s-text-out-of-its-load-error-search.md) (node's JUnit report has a field that marks a file that did not load)

## Context

The red proof finds a test file that did not load by searching the report for texts such as `Cannot find module`.
Node's JUnit reporter leaves that text out: a file with a wrong import or a syntax error is one failing testcase named after the file, whose text is only `test failed`.
It lies in the file the step changed, so a test that never ran proved the step red.
`foedrum init` writes a test line with that reporter for every node repository.

## Decision

- A testcase is node's failure of a whole file when its `<failure>` is a `testCodeFailure` with the message `test failed`, and node's print of it gives the plain cause `test failed` with an exit code.
  A test that throws that text has no exit code.
- It counts as a load error when the report holds no other test of that file.
  A file that failed after a test of it ran did load, and is judged as before.
- The refusal names the file and says the report does not say why. A load error some text of the report names is quoted first.

## Consequences

- Node's JUnit does not tell a wrong import from any other end of a file before its first test, such as a throw at its top level. Both are refused, since neither ran a test.
  Node's TAP says why, and is searched for a load error as before.
- **Migration:** none. An existing Brewery changes nothing.

## Alternatives considered

- **`foedrum init` writes TAP instead:** every repository already on the line would keep the gap, and JUnit gives the file of a passing test, which TAP does not.
- **Refuse any file node says failed:** a file can end with an exit code after its tests ran.
