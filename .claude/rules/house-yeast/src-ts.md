---
paths:
  - "**/src/**/*.ts"
---

<!-- Generated from .foedrum/house-yeast/ by npm run house-yeast:rules; do not edit. -->

# House yeast

Rules learned from reviews of Foedrum's own pull requests (ADR 0122), for the files this session reads or changes (ADR 0271). Follow them where your change meets them: /brew-review looks for what they describe.

## fallback-tested-where-only-it-answers (semantic)

A lookup with a fallback (`a ?? b`) has a test where only the fallback can give the expected value, since tests whose state always fills the first value, or that expect undefined, pass with the fallback removed.

Because: Tests whose state always fills the first value, or that expect undefined, pass with the fallback removed.

## key-part-tested-with-a-second-value (semantic)

When a map key gains a part (an attempt number, a repository), a test holds two keys that differ only in that part, so code that builds the part from a constant or leaves it out fails a test.

Because: With one value for a key part, code that builds it from a constant or leaves it out passes every test.

## linear-regex-on-brewery-text (semantic)

A regular expression run over text from a Brewery, an order, a repository or a model is linear in its input: no two adjacent quantifiers can match the same characters, and a global search whose run can fail after it starts only at the run's first character (a lookbehind), so a failed search does not rescan the run from each of its characters.

Because: A pattern that backtracks lets one long text from outside stall the process that reads it.

## outgoing-text-passes-without-secrets (semantic)

Model or person text on its way to GitHub (a pull request body, a comment, a title) goes through `withoutSecrets` (`src/checks/gravity.ts`) before it is posted, and a text built without it is a finding.

Because: A secret posted to GitHub can be read and copied before anyone takes it down.

## outside-values-parsed-never-cast (semantic)

A value from outside (JSON, a process's output, a model's text, a thrown value) is parsed with a schema or read through a shared helper, never cast; a helper is shared before a second copy is written.

Because: A cast checks nothing, so a value of another shape goes on and fails far from where it came in.

## windows-program-extensions-read-alike (semantic)

Every reading that recognises a program by name in a command line compares its file name in lower case, without a folder or a Windows extension (.exe, .cmd, .bat), as the shell that runs the line finds it.

Because: The shell runs the same program under each of those spellings, so a reading that knows one lets the others past.
