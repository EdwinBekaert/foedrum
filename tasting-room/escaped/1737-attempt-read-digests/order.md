A brewer attempt records an attempt.read event: digests of its brewer file, each input text and each rule text

Sub-order `record-digests` of #278, from the plan of batch `foedrum-1192` (ADR 0285).

- Builds in EdwinBekaert/foedrum: attempt-plans hashes the brewer file, each prompt input's text by name, each order comment's text by id and each selected rule's text; the runner records them as a new event attempt.read, every field…, about 500 lines
- Done when: Unit tests show a fake brewer attempt recording attempt.read with digests of its brewer file, order body, each comment by id, a lens input and each rule; an edited comment or lens gives another diges…
- Recipe `deep-brew`: It adds an event every brewer attempt writes and changes the attempt plan every attempt passes through: a shared path deep-brew's guidance names
- ADR id `1192a`: a new record of this sub-order is `docs/adr/1192a-<slug>.md`, titled `# 1192a. <title>` (ADR 1455)

<!-- foedrum:["foedrum-1192","plan.record-digests.issue"] -->

## 2. Plan entry `record-digests` (batch `foedrum-1192`, plan attempt 8)

- id: record-digests
- title: A brewer attempt records an attempt.read event: digests of its brewer file, each input text and each rule text
- repo: EdwinBekaert/foedrum
- size: about 500 lines; mechanism: attempt-plans hashes the brewer file, each prompt input's text by name, each order comment's text by id and each selected rule's text; the runner records them as a new event attempt.read, every field required, folded onto the attempt
- doneWhen: Unit tests show a fake brewer attempt recording attempt.read with digests of its brewer file, order body, each comment by id, a lens input and each rule; an edited comment or lens gives another digest; a check step records none
- touches:
  - src/schemas/events.ts
  - src/brewers/attempt-plans.ts
  - src/brewers/claude-runner.ts
  - src/engine/brewer-runner.ts
  - src/engine/fold.ts
  - schemas/event.json
  - test/unit/attempt-plans.test.ts
  - test/unit/brewer-runner.test.ts
  - test/unit/events.test.ts
  - test/unit/fold.test.ts
  - docs/design/engine/events.md
  - docs/adr/1192a-a-brewer-attempt-records-digests-of-the-brewer-file-inputs-and-rules-it-read.md (new)
- dependencies: []
- recipe: deep-brew (why: It adds an event every brewer attempt writes and changes the attempt plan every attempt passes through: a shared path deep-brew's guidance names)

## 3. Parent order EdwinBekaert/foedrum#1192: Each proposed rule in the learning list carries a proof run: the step that made the mistake runs again with only that rule added
## Today

Each attempt records the commit it started at (`step.started.worktree.commit`, `src/schemas/events.ts`) and the order comments it saw (`commentsHeard`, `src/schemas/events.ts:906`). A worktree can be made again at a recorded commit; resume does it (`src/brewers/attempt-plans.ts`, `src/cli/resume-main.ts`). `foedrum rewind` works only on a Stuck batch still in the store, and resets that same batch.

An attempt's inputs are built from its batch's folded state (`inputsOf`, `src/brewers/attempt-plan.ts:429`). An earlier step's out doc is read from that attempt's worktree file, which the cleanup deletes. The text is kept on the state branch at `batches/<id>/<step>-<attempt>.md` (`src/engine/state-branch.ts:105`), but nothing reads it back.

The order's issue text is read live from GitHub. A house-yeast selection records rule ids only. Brewery-layer rule text is read when serve starts, while repository rules are read at the base commit. The brewer file and its model may have changed since the attempt. A recipe's steps are fixed, and an attempt is keyed by its own batch, step and number, so a varying number of proof runs has no place to go. The learning list (ADR 0442) shows "proof not run yet".

## What to build

Decided with the maintainer on 2026-11-26 (comments on #908).

- [ ] **For each proposed rule, the learning batch runs the step that wrote the lesson once more:**
  - in a worktree at the original attempt's recorded commit;
  - with its inputs rebuilt from the original batch (still in the store, within the 30-day window): earlier out docs read back from the state branch, and order comments cut at the recorded `commentsHeard`;
  - with the rules it was given plus only the proposed rule.

  One run is enough. The original attempt is the run without the rule.
- [ ] **The proof run first checks that the start commit exists, and fetches it when it is missing.** When it is gone, the list says "start commit gone, proof not run" for that rule.
- [ ] **The run always runs, and the list names every input that differs from the original,** for example "brewer prompt changed since", "issue text edited since", or "model was claude-sonnet-5-5, now claude-opus-5-5".
- [ ] **The lens compares the two attempts:** whether the same handover line comes back, whether the same tool errors come back, and how many turns each took. The list marks the rule "mistake gone" or "mistake again", beside the changed inputs.
- [ ] **While the repeat setting is 1, the list says a single run's proof may be luck.**
- [ ] docs/design/house-yeast.md and the engine pages say it.
- [ ] A new ADR, number 1192 (ADR 1455: the issue's number).

**Compatibility:** none before the first publish (M7): change a format, field or name everywhere at once, with no optional field, alias or fallback kept for data written before it.


Size: about 650 lines of src, 1,300 of tests and 120 of docs, about 3,100 with review rounds (estimated from the code read on 2026-11-26). Still above the ~1,000 mark, but it is one mechanism: running a past attempt again. Checked on 2026-11-27: a start commit survives when it is on main, when its batch merged (the repository allows only merge commits), or while its pushed branch lives; a batch cancelled before any push, or a failed attempt's own commits, become unreachable once the cleanup deletes the attempt's branch (`update-ref -d`, `src/workspace/attempt-worktrees-git.ts:364`), and git's `gc` prunes them after 2 weeks, inside the 30-day window. About 60 lines more for the item below, about 3,200 in all.

Was blocked by #908 (the learning list, ADR 0442), delivered and closed on 2026-12-09.



