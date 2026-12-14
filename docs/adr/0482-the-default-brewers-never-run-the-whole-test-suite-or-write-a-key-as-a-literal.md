# 0482. The default brewers never run the whole test suite or write a key as a literal

Date: 2026-11-30 · Status: Accepted · Amends [0187](0187-a-committing-brewer-s-attempt-is-scanned-for-secrets-when-it-ends-done.md) (the Cellarman and the Gauger are told the retry's advice before their first attempt) · Amended by [0541](0541-the-cellarman-writes-a-failing-test-before-code-the-gauger-s-tests-do-not-reach-and-runs-testchanged-before-it-ends.md) and [1742](1742-the-credential-assignment-rule-reads-a-value-not-prose.md)

## Context
The default brewers' prompts left three things to chance, and each cost a batch a run:

- **The whole test suite.** The Cellarman's prompt said it did not need to run the whole test suite, which allows it. The Gauger's prompt said nothing. A brewer's session never reads the repository's own rule to run only the test files that changed. On 2026-11-28 a Cellarman ran `node --test "test/unit/*.test.ts"`: seven worker processes of 600 to 900 MB each, beside two other batches' coverage runs, about 44 node processes on one laptop.
- **A key written as a literal in a test.** [ADR 0187](0187-a-committing-brewer-s-attempt-is-scanned-for-secrets-when-it-ends-done.md) tells a retry to build a key-shaped value at run time, but only after the secret scan has failed the first attempt. The Gauger of Brewery #49 lost a 9-minute attempt to a credential assignment in a test, and the Gauger of #442 lost one to key-shaped fixtures.
- **A rewrite that leaves one side of a line to no test.** The Cellarman is told that every line it changes keeps each of its branches under a test; the Finer was not. On 2026-11-29 a Finer rewrote a ternary's return into a shorter form with the same behaviour, its `undefined` side ran under no test, the check step failed it, and its one round was used.

## Decision
- **The Cellarman never runs the whole test suite.** It runs only the test files that cover the lines it changed, and the `testChanged` input when there is one; the check step runs the rest.
- **The Gauger runs only the test files it wrote or changed**, in step 5 of its work, and never the whole test suite.
- **The Cellarman and the Gauger never write a value that looks like a key or token as a literal, in tests too.** They build it at run time, as ADR 0187's retry is told, and the rule names the scan's credential-assignment pattern as well ([ADR 0079](0079-the-push-scans-the-batch-s-commits-for-secrets.md)): a `password`, `passwd`, `token` or `secret` name followed by `=` or `:` is a hit whatever the value, so building the value at run time does not avoid it and the brewer gives that variable or key another name.
- **The Finer keeps each side of every line it changes under a test.** Where no test runs a side, it adds a test in a test file the batch added, or leaves that line as it was.

The versions of the three brewers rise, as their prompts changed.

## Consequences
- A brewer that follows the rules loads the machine with one test file at a time, and neither a key-shaped literal nor a credential-assignment name should reach the secret scan from these two brewers.
- The rules are words in a prompt: a brewer whose `tools` rule allows `node --test` can still break the whole-suite rule. Refusing the command is a matter for the Brewery's deny rules, not for this record.
- The Finer leaves more lines as they were, where a smaller form would have needed a test it may not write.

## Alternatives considered
- **Leave the soft wording and rely on the check step.** It is the gate, but it runs after the brewer has used the machine.
- **Tell only the retry, as ADR 0187 does.** It costs the first attempt, which is the cost the rule removes.
