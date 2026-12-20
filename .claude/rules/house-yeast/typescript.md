---
paths:
  - "**/*.{ts,tsx,mts,cts}"
---

<!-- Generated from .foedrum/house-yeast/ by npm run house-yeast:rules; do not edit. -->

# House yeast

Rules learned from reviews of Foedrum's own pull requests (ADR 0122), for the files this session reads or changes (ADR 0271). Follow them where your change meets them: /brew-review looks for what they describe.

## comments-count-what-the-change-runs (semantic)

A comment that counts or names what a run does (its attempts, its recipe) is reworded in the change that alters the run, in every file that repeats the count, found by searching for the old words; the new wording replaces the old, never adds to it.

Because: A count or a name left behind by a change to the run tells the next reader about a run that no longer happens.

## compare-paths-in-one-normal-form (semantic)

Code that compares two paths brings both sides to one form first (normalized, no trailing slash, and lower-cased where a case-insensitive file system such as macOS's can hold them), never only the side it builds itself.

Because: One folder can be spelled in several ways, so two spellings of it compare as different unless both are brought to one form.

## each-guard-condition-has-its-own-case (semantic)

A guard made of several conditions (a phase check, an outcome check, a walk back over retries or answers, a repository match) has a test for each condition that only that condition rejects, so deleting or loosening any one of them fails a test.

Because: A condition that no test alone depends on can be deleted or loosened while every test still passes.

## fixtures-out-of-order-for-sorts-and-keys (semantic)

A test of a sort or of state kept per key feeds its input out of order and interleaved across keys, so dropping the sort, a tiebreak or the key fails it.

Because: Input that is already in order passes with the sort, the tiebreak or the key dropped.

## only-enoent-is-missing (semantic)

A read that falls back to empty when a file or folder is missing does so only for ENOENT; any other error is reported, so an unreadable file is never taken for an absent one.

Because: A file that cannot be read is not absent, and reading it as empty drops its content without a word.

## path-inside-test-has-sibling-near-miss (semantic)

Code that decides whether a path lies inside a folder has a test with a sibling whose name starts with that folder's name (/home/adam beside /home/ada), and one with the root as the folder.

Because: A check by prefix takes a sibling for a folder inside, and the root is where a separator is easily doubled.

## resumed-claude-figures-are-the-sessions (semantic)

Code that adds up what claude reports across attempts treats a resumed run's figures and transcript as the session's so far, not the run's (ADR 0042, ADR 0175), and counts each session once.

Because: A resumed run reports the session's totals, so adding it to the runs before counts their work twice.

## scoped-refusal-has-an-accept-test-for-the-other-kind (semantic)

A refusal that applies to one kind of input only (a Brewery issue and not a target-repository issue of the same number, an option with one mode and not without it) has a test that the other kind is accepted, so dropping the guard that scopes it fails a test.

Because: Without the accepted case, a refusal that lost its scope and refuses everything passes every test.

## tool-error-fixture-from-the-tool (semantic)

A test fixture that stands for another tool's or module's output (an error text, a report it prints) builds it from that tool or module when the test can call it in process, so the test breaks when the real format drifts.

Because: A hand-written copy of another's output keeps passing when the real format drifts.

## unread-file-claims-nothing (semantic)

A report about a file's content says nothing of a file it could not read beyond that it could not: a comparison with an unread file is never worded as a match or a difference.

Because: Nothing is known of an unread file's content, so a match or a difference reported for it is made up.
