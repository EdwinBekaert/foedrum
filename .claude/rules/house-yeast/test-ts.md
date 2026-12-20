---
paths:
  - "**/test/**/*.ts"
---

<!-- Generated from .foedrum/house-yeast/ by npm run house-yeast:rules; do not edit. -->

# House yeast

Rules learned from reviews of Foedrum's own pull requests (ADR 0122), for the files this session reads or changes (ADR 0271). Follow them where your change meets them: /brew-review looks for what they describe.

## assert-text-only-the-behaviour-writes (semantic)

A test that shows a text reached a prompt, a body or an output matches text only the behaviour under test writes there, never text the fixture's own input (the order, a file it read) also holds, and asserts the same pattern is absent where the behaviour did not run.

Because: A text the fixture's own input also holds is found even when the behaviour under test writes nothing.

## expected-output-never-from-the-code-under-test (semantic)

A test builds its expected output from its fixtures and the files it reads, never by calling the function under test or reading the output back, so a wrong value cannot appear on both sides of the comparison.

Because: A value taken from the code under test is on both sides of the comparison, so a wrong one passes.

## fakes-answer-with-distinct-values (semantic)

A fake that answers with a value the code under test also holds (the commit it was given, the same folder it made before) gets a distinct one in the test, so the test can tell which value the code passed on.

Because: When a fake answers with a value the code already holds, a test cannot tell which of the two the code passed on.

## near-miss-for-every-rule-of-a-text-form (semantic)

When code recognises a documented text form, every constraint of that form (one line, what may follow a separator, which names are allowed) has a near-miss test that reaches each branch of the matcher the constraint applies to, so dropping a flag or a character class from the pattern fails a test.

Because: Without a near miss for a constraint, dropping it from the pattern fails no test.

## refusal-test-checks-reason-and-path (semantic)

A test that a schema refuses a value checks the path of the issue it expects, and shows the same input without that value accepted, never only that the parse failed.

Because: A parse can fail for another reason than the one the test is about, and the test still passes.

## test-shapes-come-from-a-shared-builder (semantic)

When a test writes out a shape the code defines (an event, a recipe step, a Brewery configuration, an out doc), it builds it with a builder in `test/helpers/`, adding one there if none exists, as soon as a second test file needs the same shape. A builder takes defaults the schema accepts and only the fields the test cares about. A test never keeps a private copy of a builder in its own file.

Because: With private copies of a shape, one change to it means editing many test files by hand.

## timeout-tested-by-value-and-expiry (semantic)

A timeout, deadline, wait or retry limit is tested in two steps, never by waiting for it or looping up to it: one test pins the configured value (the constant, the option's default, the setting read from configuration), and another makes the time already up, through an injected clock, an injected sleep or a limit the test sets to its smallest value, and checks what the code does then. A test of the expiry runs at most a few iterations of any loop it ends, and no real timer or real lock runs once per iteration.

Because: A test that waits or loops up to a limit is slow and fails under load.
