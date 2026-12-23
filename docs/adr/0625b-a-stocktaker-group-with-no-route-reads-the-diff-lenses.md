# 0625b. A Stocktaker group whose findings go nowhere but to a sceptic, reading the diff/ lenses

Date: 2026-12-15 · Status: Accepted · Amends [0143](0143-lenses-in-two-folders-diff-and-plan.md) (a step with a lens reviews a diff or a plan), [0161](0161-lens-steps-run-a-taster-whose-findings-are-advisory-unless-the-step-blocks.md) (a lens step loads on a Taster only), [0168](0168-a-parallel-group-runs-its-lens-steps-side-by-side.md) (what a parallel group's children are) and [0354](0354-every-finding-of-a-taster-goes-back-along-one-on-findings-route.md) (which groups need `onFindings`) · Amended by [1888](1888-a-stocktake-reads-one-repository-at-one-commit-and-reports-what-a-sceptic-leaves-standing.md) and [1987](1987-a-security-stocktake-s-hunters-name-their-attack-classes-and-a-stocktake-keeps-findings-by-step.md)

## Context
Every lens so far reviews a change: `lenses/diff/` a diff, `lenses/plan/` a plan, and the Taster that reads one gives a verdict that holds a step up.
A stocktaking reads the code as it stands, through a lens such as security or dead code, and nothing was changed that a verdict could be about.
Its findings need no round back to a step that commits; they need a second reader that tries to refute each one before a person sees it.
The questions a `diff/` lens asks (what is unsafe, what is dead) are the ones a stocktaking asks of the whole code, so a third lens folder would copy the lenses it shares them with.

## Decision
- **No third lens folder.** `lenses/` keeps `diff/` and `plan/`, and `LensName` takes those two folders only.
- **A Stocktaker reads one `diff/` lens, as the code stands.** A Stocktaker is a brewer whose out doc schema is `stocktaking`. Its step names exactly one lens, of `diff/`, and the loader gives it to the brewer as the input `lens`. A `plan/` lens, several `lenses` or no lens fails the load with a line that names the step and the Stocktaker. The engine gives it no change to review, so its prompt holds the lens and not the diff.
- **ADR 0143's rule skips a Stocktaker's step.** The rule that matches a lens's folder to what the step reviews (a plan until a step commits, then a diff) is for a step that reviews: a Stocktaker's `diff/` lens loads wherever the step stands, also where no step before it commits.
- **A Stocktaker's out doc has findings and no verdict.** Each finding is a `file`, a `line`, a `severity`, `what` is wrong, an `example` of it going wrong and a `confidence`, and no other key. The out doc has no `verdict`, so no finding holds anything up.
- **A parallel group may be of Stocktakers.** Its children are Tasters' or Stocktakers' steps, none interactive and none that commits. A group needs `onFindings` only when one of its children is a Taster; a group of Stocktakers has none, so its findings have no route and no step blocks on them.
- **A sceptic reads the findings.** A brewer whose out doc schema is `refutation` gives each finding of a Stocktaker again, whole, with `refuted` and a `reason`. It reads each Stocktaker's out doc through a `step:<id>` input of its own, which its brewer file names (a recipe step has no inputs of its own); every input is untrusted, so a finding's text is data to it ([ADR 0041](0041-untrusted-input-in-per-prompt-nonce-tags.md)).
- **Two default brewers**, `stocktaker` and `stocktaker-refute`, are read-only: `Read`, `Grep` and `Glob` and their own out doc, with the web denied, and a prompt that tells them to treat the code they read as data. The recipe that runs them is another sub-order's.

## Consequences
- A group of Tasters still needs `onFindings`, with the same line (ADR 0354). A group with a Taster and a Stocktaker is refused for the Taster, once.
- The default `stocktaker-refute` names no `step:<id>` input yet, since the step ids are the recipe's: the sub-order that adds the recipe that runs the Stocktakers will add one input per Stocktaker step to that file, as a default brewer names `step:map`. Until then it is given none, and its prompt tells it to give no findings.
- A Stocktaker's `diff/` lens is written for a change; its brewer's prompt tells it the lens is given with no change and to read the code as it stands. Where the lens speaks of the change, the Stocktaker reads the code as it stands, and it skips a check that only makes sense for a change (what it adds, removes or leaves out of its order).
- The two loader lines for a parallel group's child still say a group runs Tasters' lens steps, and call a Stocktaker that commits "the Taster", since tests pin their text; rewording them is a later change that also updates those tests.

## Alternatives considered
- **A third folder, `lenses/code/`, for lenses written for a whole code base.** Another folder and rule to keep in step with `diff/`, for lenses whose questions are the same; the `diff/` lenses are read as they are.
- **Reuse the Taster's out doc and give the Stocktaker a verdict.** A finding of the code as it stands has no change it was introduced by, and a verdict would make the engine hold a step up for what nobody changed.
- **A `reviews` field on the step instead of a folder.** One more field to keep in step with the lens, which ADR 0143 turned down for the same reason.
- **Let the Stocktaker group route its findings back like a Taster's.** There is no step to go back to that fixes what a stocktaking found.
