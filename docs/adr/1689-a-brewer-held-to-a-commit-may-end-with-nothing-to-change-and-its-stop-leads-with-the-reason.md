# 1689. A brewer held to a commit may end with nothing to change, and its stop leads with the reason

Date: 2026-12-09 · Status: Accepted · Amends [0074](0074-git-commit-grants-fixed-git-rules-and-done-needs-a-commit.md) (a `done` with no commit stays the divergence; a brewer that has nothing to change has an ending of its own)

## Context
[ADR 0074](0074-git-commit-grants-fixed-git-rules-and-done-needs-a-commit.md) stops a batch on a `divergence` when a brewer held to a commit ends `done` and made none, and it is not retried: a brewer that found nothing to change would find it again. The Finer has a way to say it changed nothing on purpose, a done `unchanged` ([ADR 0166](0166-the-finer-simplifies-a-batch-s-change-before-green.md)), and no other brewer has.

On 2026-12-09 four stops showed "divergence" for a brewer that honestly had nothing to change: a blend retry that had undone the Gauger's fix, a rewind to a commit that already held the finished code, a rewind note the secret filter dropped, and a blend after the batch's pull request had merged. Each had a different cause, and the stop line showed none of them: "divergence" reads as a brewer that claims work it did not do.

## Decision
- **A new blocker kind, `unchanged`.** A brewer held to a commit ends `blocked` with `"blockerKind": "unchanged"`, and its reason is the out doc's `summary`, which is one line and required. It is not a `done` key, so the Finer's done `unchanged`, a success with no commit, stays as it is.
- **The stop.** `decide` makes the batch Stuck on a `blocked` reason of that kind, with the options of any other blocked stop that is neither a findings stop nor a question: retry, skip, recipe, rewind and cancel. It is not retried: the brewer would find it again.
- **The sentence leads with the reason.** `stopped at <step>: nothing to change: <reason>`, in `foedrum stuck`, `foedrum status` and serve's lasting line, where every other blocked kind reads `blocked at <step> (<kind>): <summary>`.
- **One line.** The sentence of the stop turns whitespace, a line break too, and any control character of the reason into a space: the reason is a brewer's text, and the line leads with it. `oneLine`, which other stops share, is unchanged.
- **`done` with no commit stays the divergence.** A brewer that claims work it did not do is still caught.
- **The prompts say when.** The default Gauger, Cellarman, Blender, Finer-polish and Maltster-survey prompts name the kind: the work asked for is already in place, or the input does not say what to do. The out doc contract that every prompt ends with says a brewer may use another kind its prompt names, so a brewer that follows the contract does not fall back to `divergence`; it stays within its length limits.
- **Commits refute it.** An `unchanged` end of a brewer that made commits since its start is a retryable failure, as a Finer's done `unchanged` with commits is: it did change something.

## Consequences
- A person sees the brewer's reason in the stop line, in `foedrum stuck` and in the serve log, and opens the replay only for what is behind it.
- The status comment's line for the stop still reads `is blocked (unchanged): <reason>`.
- An existing Brewery that overrides the Gauger, Cellarman, Blender, Finer-polish or Maltster-survey prompt copies the "Nothing to change" paragraph of Foedrum's default into its own copy, or its brewer never uses the kind and keeps the divergence stop. A Brewery that overrides none of them needs nothing.
- The stop does not say the `foedrum` line that goes on: the Stuck reason holds only the step and the brewer's text, and no fact of the step is recorded that shows the next step.

## Alternatives considered
- **A `done` key `unchanged` for every brewer**: a `done` would then succeed with no commit and the batch would go on, where the Gauger's or the Cellarman's nothing to change is a question for a person.
- **A different stop for a `done` with no commit**: it would hide the claim of work that was not done, which the divergence exists to show.
