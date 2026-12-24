# 1797a. A rebuild makes the inputs a past attempt read from the batch as it stood when it started

Date: 2026-12-13 · Status: Accepted · Amends [1192c](1192c-a-past-attempt-s-inputs-are-rebuilt-from-the-state-branch-and-its-comment-mark.md) and [1192g](1192g-a-proposed-rule-reaches-a-proof-attempt-s-prompt-before-a-person-accepts-it.md) · Amended by [0845](0845-a-step-can-take-only-the-house-yeast-rules-of-every-file.md), [1797b](1797b-a-rebuild-makes-the-change-and-earlier-findings-from-git-and-the-batch-then.md), [1797c](1797c-a-proof-runs-with-the-inputs-it-can-make-and-the-list-names-those-that-changed.md) and [1925](1925-the-learnings-input-holds-the-batches-since-the-last-answered-list-within-a-budget-and-a-too-long-prompt-is-named.md)

## Context
[ADR 1192c](1192c-a-past-attempt-s-inputs-are-rebuilt-from-the-state-branch-and-its-comment-mark.md) refuses a rebuild of an attempt whose brewer asks for a plan, a release, the checks, the earlier sections, the test line, the testChanged line, the learnings, the older tests, the repositories or a plan entry, and [ADR 1192g](1192g-a-proposed-rule-reaches-a-proof-attempt-s-prompt-before-a-person-accepts-it.md) fails the proof of such a source.
The default Gauger, Cellarman, Maltsters, Brewmaster and cropper ask for those, so no proof of a rule they taught can run.

## Decision
- **A rebuild goes through `inputsFor`,** the path a fresh attempt's prompt is made by, with the batch as it stood when the original started, so one text decides each input. The list ends where the engine's own inputs begin (the change, the findings, the rules, what a retry, a route or an answer adds): a brewer that gets those is refused as before, and an input the original recorded reading that the rebuild did not make fails it, by name.
- **The batch as it stood** keeps an attempt that finished by the original's start as it ended, shows one that had started and not finished (the original included) as a started attempt, and has no other. A step input, the plan, the checks, the earlier sections and the latest attempt of each step then read what the fresh attempt read, and never what a later round, retry or rewind added.
- **An out doc and the plan** are the state branch's copies of the attempts the original read, without their handover. A copy that is the branch's left-out line fails the input, naming it, for the plan as for an out doc ([ADR 1755](1755-five-outside-sized-texts-get-a-cap-where-they-leave-the-engine-or-enter-a-prompt.md)).
- **The order's comments** are cut at the original's `commentsHeard`, as 1192c has it.
- **The system map** a prompt held is recorded in `attempt.read` as `maps`, the base commit of each entry of its repositories input, and the fold keeps every entry by repository and commit (`mapHistory`), so a base that moved while the original ran or since gives no other text. A rebuild refreshes no map, records no event and reads no git for it. An entry the log does not hold at a recorded commit is left out, never replaced by another.
- **The learnings** hold the attempts that finished by the original's start, so a batch that handed over later, a later attempt of the original's own batch and the original itself leave no line. An attempt that finished between the start and the moment its prompt was made is left out too. The signs and answered lists a person left count as the store holds them now.
- **The base a batch merged** is the one on the line to the tip the original's `step.finished` recorded, since the cleanup removes its branch; with no tip (a failed, blocked or needs_input end), the base of the merge its own start recorded in the ledger, and only where its start recorded none, the line to the commit it started at.
- **A Brewery order's attempt** is rebuilt in the folder of checkouts its session recorded, each checkout named in the repositories input. A prove attempt runs in its source's repository, never in checkouts, so its prompt names folders its worktree lacks: the digest compared is the original's. A brewer that reads the Brewery's rules is refused when its source had no worktree of its own.
- **A resumed original** is still refused, as 1192c has it.

## Consequences
- The release, the plan entry, the approval of the order's comments and the base merge are read as the store holds them now; a record that changes after the original started shows as a difference in a comparison.
- The fold keeps one entry per base commit of each repository, which grows with the bases a Brewery's repositories move through.
- The default Taster, the Finer, Brett and the polish still cannot be rebuilt: they get inputs the engine adds.

### Migration
- None: `maps` is absent from an `attempt.read` written before it, and a rebuild then holds no map entry.

## Alternatives considered
- **Make each refused input in the rebuild on its own:** a second text for each input, which drifts from the fresh attempt's.
- **Record every input's text:** the log would hold model and person text, which ADR 1192a keeps out.
- **Take the system map as it stands now:** a base that moved gives another text, and the proof reports a change that never happened.
- **Ask git about the original's branch:** the cleanup removes it once the batch is no longer live, and the rebuild fails.
