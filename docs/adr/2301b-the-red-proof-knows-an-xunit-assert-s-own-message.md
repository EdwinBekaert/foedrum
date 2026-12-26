# 2301b. The red proof knows an xunit assert's own message

Date: 2026-12-26 · Status: Accepted · Amends [2222a](2222a-the-red-proof-tells-tests-apart-by-path-and-knows-pytest-xunit-and-node-assertions.md) (in an xunit suite, a failed assert is also known by a message that names no exception type, not only by how it starts)

## Context

A failed `Assert.True`, `Assert.False` or `Assert.Fail` that has its own message is written as that message alone.
It starts with no `Assert.<name>() Failure`, so a round a mutant step sent back was refused when its own red test asserted this way.
xunit's JUnit logger types every failure `failure`, a thrown exception too, so the type does not tell them apart.
An exception that is not one of xUnit's own is written as its full type, ` : ` and its message.
`test/fixtures/xunit-junit/own-message.xml` records both from a real run.

## Decision

- **A suite is xUnit's** when its own `system-out` holds the line xUnit's VSTest adapter logs as a run starts, from the line's start.
  A testcase's output and failure text do not count, and neither does another suite of the report.
- **In such a suite, a `<failure>` typed `failure` is the test's own assertion** when its message holds no ` : `.
  The whole message is read, so an exception named on a later line, as a wrapped one is, refuses it.
- The message's start still marks as 2222a says, and the load-error search still reads every one of these texts.

## Consequences

- A batch under way needs no change, and a Brewery changes nothing by hand.
- A message of an assert that holds ` : ` is not known by this rule, so its round is refused unless the message starts as 2222a's do.
- xUnit's own failures that are no assert name no type either, such as a test that runs out of time or a constructor parameter with no fixture, so such a test reads as failing on its own assertion.
- Code under test can pass the rule by throwing an exception that is written bare, such as one of a type in `Xunit.Sdk`.
- Code under test that gets the adapter's line into a suite's own output, in a report that is not xunit's, makes that suite's bare failures count.
  It can also just assert, so no mark is proof against it.
- A logger that types a failure otherwise, or a run that logs no adapter line, gets no mark from this rule.
- Code: `isOwnAssertion` and `parseJunit` in `src/formats/junit.ts`.

## Alternatives considered

- **Refuse only a message that starts with a type's name.** Type names take several forms, nested and generic ones among them, and a form the pattern misses would pass a thrown exception.
- **Mark a bare message in every JUnit report.** Other test frameworks word a thrown exception without its type, so a test that only throws would pass as a red test.
- **Ask the test to type its failures.** The logger takes no type from a test.
