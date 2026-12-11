# 1742. The credential-assignment rule reads a value, not prose

Date: 2026-12-10 · Status: Accepted · Amends [0187](0187-a-committing-brewer-s-attempt-is-scanned-for-secrets-when-it-ends-done.md) (what the retry after a failed scan is told) and [0079](0079-the-push-scans-the-batch-s-commits-for-secrets.md) (the rule that scan reads) and [0482](0482-the-default-brewers-never-run-the-whole-test-suite-or-write-a-key-as-a-literal.md) (a credential name followed by an equals sign or a colon is a hit whatever the value)

## Context
The credential-assignment rule of `src/formats/secrets.ts` matched one of the words password, passwd, token and secret, then an equals sign or a colon, then any text.
The same `findSecrets` reads a brewer's commits when its attempt ends ([ADR 0187](0187-a-committing-brewer-s-attempt-is-scanned-for-secrets-when-it-ends-done.md)), the push ([ADR 0079](0079-the-push-scans-the-batch-s-commits-for-secrets.md)), out-doc text ([ADR 0088](0088-out-doc-text-that-looks-like-a-secret-is-left-out-of-the-pull-request-and-the-status-comment.md), [ADR 0378](0378-out-doc-lines-that-look-like-secrets-stay-off-the-state-branch-and-a-push-refused-for-one-stops-the-engine.md)) and a rewind's note.
So plain English matched it: a code comment that says an issue holds what looks like a secret and then lists the answers, a design page heading that asks whether a hit is a secret, and the Secret leakage row of `docs/design/security.md`, which says Foedrum holds no GitHub token and then explains.
Batch 293 (#1727) failed its implement step five times on such prose, and a retry was told only where the scan matched, so each attempt moved the wording elsewhere.
A rewind note that quoted the phrase was left out as a secret itself.

## Decision
- **The rule matches a value.** After the word, an optional closing quote, and an equals sign or a colon, the rule needs either one quoted run without spaces (double or single quotes) or one bare run of non-space characters that holds a digit.
  The pattern is one regular expression in `PATTERNS`; no skip was added to `isSkipped`.
  The bare run holds its digit within its first 200 characters, after a class that excludes digits and spaces, so a failed search on a long line stays linear.
- **Still found.** A password after an equals sign, a token in a JSON or YAML line with a quoted value, a secret in an env-file line, and a connection string with a password in key-value form.
- **No longer found.** The words after a colon in prose, a word in backticks, and an English sentence: none of them is quoted with a plain quote or holds a digit.
- **A retry after the scan names the rule.** The reason already names the kind and the place (`scannedEnding`, `src/engine/brewer-runner.ts`); when the kind is a credential assignment, `scanRetryOf` (`src/brewers/attempt-plan.ts`) adds what the rule matches, so the brewer avoids the pattern rather than moves it.
  The failed outcome gains no field: the kind stays in the reason's text.
- **The brewers' prompts and the Secret leakage row say it.** The Gauger, the Cellarman and the Blender read "a value" where they read "any value", and the row says what looks like a secret in words, with no colon right after a credential word, so a batch that edits the row passes the scan.

## Consequences
- A bare value without a digit and without quotes, such as a password made of letters only, is no longer found after a colon or an equals sign. The other rules (known key shapes, long hexadecimal and base64 strings) are unchanged and still catch what they caught.
- A quoted word after a credential word is still found, whether it is a value or a word: that is the price of not reading what the quotes hold.
- The URL form of a connection string, with the user and password before the host, is not a rule of its own; this decision does not add one.
- The prompts of the three brewers changed; the maintainer checks them by a run, not by a test.
- No field, schema or event changes, so nothing written before this decision needs to be read another way.

## Alternatives considered
- **A bare run of 8 or more characters that is not a plain word:** older tests pin shorter values with a digit as secrets, and a word list is a second rule to keep.
- **Carry the kind in the failed outcome as a field:** the reason already holds it, and a field would change `schemas/event.json` for text the plan can read.
- **Skip the Secret leakage row by path:** the scan reads text, not where it came from, and the same prose would fail anywhere else.
