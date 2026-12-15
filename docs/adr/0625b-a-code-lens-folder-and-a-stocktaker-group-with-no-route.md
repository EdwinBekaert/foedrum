# 0625b. A code/ lens folder, and a Stocktaker group whose findings go nowhere but to a sceptic

Date: 2026-12-15 · Status: Accepted · Amends [0143](0143-lenses-in-two-folders-diff-and-plan.md) (the lens folders), [0161](0161-lens-steps-run-a-taster-whose-findings-are-advisory-unless-the-step-blocks.md) (a lens step loads on a Taster only), [0168](0168-a-parallel-group-runs-its-lens-steps-side-by-side.md) (what a parallel group's children are) and [0354](0354-every-finding-of-a-taster-goes-back-along-one-on-findings-route.md) (which groups need `onFindings`)

## Context
Every lens so far reviews a change: `lenses/diff/` a diff, `lenses/plan/` a plan, and the Taster that reads one gives a verdict that holds a step up.
A stocktaking reads a whole code base as it stands, through a lens such as security or dead code, and nothing was changed that a verdict could be about.
Its findings need no round back to a step that commits; they need a second reader that tries to refute each one before a person sees it.

## Decision
- **A third folder, `lenses/code/`.** `code/<name>` is a lens name (`LensName`), in the Brewery and in `defaults/lenses/`. A Brewery file replaces the default of the same folder and name, as in ADR 0143.
- **A Stocktaker reads a `code/` lens, and only a Stocktaker does.** A Stocktaker is a brewer whose out doc schema is `stocktaking`. Its step names exactly one lens, of `code/`, and the loader gives it to the brewer as the input `lens`. A Taster's step that names a `code/` lens, alone or among its `lenses`, fails the load with a line that names the step, the lens and the Taster. A `code/` lens is in neither of ADR 0143's two reviews, so the rule that matches a lens's folder to what the step reviews skips it.
- **A Stocktaker's out doc has findings and no verdict.** Each finding is a `file`, a `line`, a `severity`, `what` is wrong, an `example` of it going wrong and a `confidence`, and no other key. The out doc has no `verdict`, so no finding holds anything up.
- **A parallel group may be of Stocktakers.** Its children are Tasters' or Stocktakers' steps, none interactive and none that commits. A group needs `onFindings` only when one of its children is a Taster; a group of Stocktakers has none, so its findings have no route and no step blocks on them.
- **A sceptic reads the findings.** A brewer whose out doc schema is `refutation` gives each finding of a Stocktaker again, whole, with `refuted` and a `reason`. It reads each Stocktaker's out doc through a `step:<id>` input of its own, which its brewer file names (a recipe step has no inputs of its own); every input is untrusted, so a finding's text is data to it ([ADR 0041](0041-untrusted-input-in-per-prompt-nonce-tags.md)).
- **Two default brewers**, `stocktaker` and `stocktaker-refute`, are read-only: `Read`, `Grep` and `Glob` and their own out doc, with the web denied, and a prompt that tells them to treat the code they read as data. The default lens files and the recipe that runs them are another sub-order's.

## Consequences
- A group of Tasters still needs `onFindings`, with the same line (ADR 0354). A group with a Taster and a Stocktaker is refused for the Taster, once.
- The default `stocktaker-refute` names no `step:<id>` input yet, since the step ids are the recipe's: the sub-order that adds the recipe that runs the Stocktakers adds one input per Stocktaker step to that file, as a default brewer names `step:map`. Until then it is given none, and its prompt tells it to give no findings.
- The line for a lens directly in `lenses/` still names `diff/` and `plan/` only, since tests pin its text; the file is refused all the same.
- A house-yeast rule's lens scope and a finding's lens take the `code/` names with `LensName`.

## Alternatives considered
- **Reuse the Taster's out doc and give the Stocktaker a verdict.** A finding of a code base has no change it was introduced by, and a verdict would make the engine hold a step up for what nobody changed.
- **A `reviews` field on the step instead of a folder.** One more field to keep in step with the lens, which ADR 0143 turned down for the same reason.
- **Let the Stocktaker group route its findings back like a Taster's.** There is no step to go back to that fixes what a stocktaking found.
