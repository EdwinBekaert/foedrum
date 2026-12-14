# 1784. A rebuilt out-doc input refuses the state branch's left-out line

Date: 2026-12-11 · Status: Accepted · Amends [1755](1755-five-outside-sized-texts-get-a-cap-where-they-leave-the-engine-or-enter-a-prompt.md) (a placeholder is no input, in a rebuild too), [1192c](1192c-a-past-attempt-s-inputs-are-rebuilt-from-the-state-branch-and-its-comment-mark.md) (what a rebuild does with a copy that is the placeholder) · Amended by [1797c](1797c-a-proof-runs-with-the-inputs-it-can-make-and-the-list-names-those-that-changed.md)

## Context
A rebuild of a past attempt's inputs points an out-doc input straight at the state branch's copy. The branch keeps an out doc only up to 256 KiB and puts the fixed line (`LEFT_OUT`) in place of a larger one. The refusal of ADR 1755 sat in the fallback to the branch, which a rebuild never takes, so the rebuilt input handed the line to the brewer as the out doc's text (#1784).

## Decision
- **A placeholder is no input in a rebuild either.** When the branch's copy of an out-doc input begins with `LEFT_OUT`, the rebuild fails: `the input "<name>" was not read: the state branch kept only a placeholder`. No other copy is read in its place.

## Consequences
- A proof run of an attempt whose out doc was over 256 KiB fails at its inputs with a named reason, not with a prompt that holds the placeholder.
- A line like `[left out: …` inside the copy's text, such as a redacted secret's, is still handed over: only a copy that begins with it is the placeholder.
