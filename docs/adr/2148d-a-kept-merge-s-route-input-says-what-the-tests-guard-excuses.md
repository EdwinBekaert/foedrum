# 2148d. A kept merge's route input says what the tests guard excuses

Date: 2026-12-22 · Status: Accepted · Amends [0485](0485-a-conflict-round-resolves-an-older-test-in-the-merge-commit.md) (the sentence the route input gives for resolving a test file in the merge commit)

## Context
ADR 0485 has a kept merge's route input say that a test file is resolved in the merge commit too, since the tests guard does not read what a merge resolves.
Its count of the proven step's lines at the attempt's tip does: it excuses what a resolution changed only in a file the merge left unmerged ([ADR 2147](2147-a-resolution-in-a-test-file-a-merge-left-unmerged-is-not-the-attempt-s-loss.md)), and fails an attempt that drops such a line elsewhere, unless main took it out.
A brewer told otherwise could rewrite a test in a file that had no conflict.

## Decision
- The text says every conflicting file is resolved in the merge commit, a test file included: the tests guard excuses what the resolution changed only in a file the merge left unmerged, and refuses a line dropped in any other file.
- The rest of ADR 0485 stands, and the guard does not change.

## Consequences
- The sentence is the engine's, for the Cellarman's and the Blender's route input alike.
- It is shorter than the guard's rule, which [the red proof](../design/checks/red-proof.md) states whole.
- By hand in an existing Brewery: nothing.
- Code: `CONCLUDE` in `src/brewers/attempt-routes.ts`.
- Design: [an open pull request's intake](../design/intake/open-pull-requests.md).
