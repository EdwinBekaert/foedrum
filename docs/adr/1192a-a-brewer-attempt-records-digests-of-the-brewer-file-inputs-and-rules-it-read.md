# 1192a. A brewer attempt records digests of the brewer file, inputs and rules it read

Date: 2026-12-10 · Status: Accepted

## Context
Issue #278 asks that a later reader can tell whether two brewer attempts read the same: the same brewer file, the same order, the same comments, the same lens and the same rules.
Nothing in the log says so: an attempt's events name the rules it was given by id and the highest comment id its prompt held, never what they said, and an issue's body, a comment or a rule file can be edited after an attempt read it.
This record is the first of the sub-orders of #278: the digests and the event that holds them.

## Decision
- **A new event, `attempt.read`,** is recorded right before the `step.finished` of an attempt that has digests, with `at` set by the engine's clock as that event's is. It holds the attempt's key and four required fields: `brewer`, `inputs`, `comments` and `rules`, each list empty when it has nothing.
- **A digest is the SHA-256 of a text's UTF-8 bytes,** 64 lowercase hex characters, with no change to its line ends: a text checked out with CRLF digests differently from the same text with LF. The event holds no text.
- **What each digest is of**
  - `brewer`: the brewer file as the engine loaded it: its front matter, with the model level and effort its step names, and its instructions. The lens names its inputs name are in it, a lens's text is not.
  - `inputs`: each input of the prompt that has a name, by that name, in prompt order: the order's body, a lens, a file, an out doc, and the engine's own named inputs (`retry`, `route`, `answers`, `change`, the rewind and answer notes, the earlier findings, `leftOut`). A name may repeat, as `route` does in a round with several reviews, so the list is compared in order, never looked up by name. Only the engine's `scan`, `hand-back` and `starts-again` inputs have no name and no digest. The order's comments and the house-yeast rules are not in this list.
  - `comments`: each comment of the order as the prompt holds it, by its repository, issue and id.
  - `rules`: each house-yeast rule the plan gave the brewer, by its id, as its input text the prompt holds.
- **A resumed attempt's digests cover what its prompt holds:** the brewer file, its retry or answer inputs and the comments made since, no order body and no rule.
- **The plan makes them,** `createAttemptPlans` adds `read` to the plan, the runner puts it on the attempt's end however the attempt ends, and `decide` records it with the `step.finished`. The fold keeps it on the attempt as `read`.
- An end with no `read` records no `attempt.read`. The runner of an interactive session ends with none.

## Consequences
- An edited comment, lens, order body or rule gives another digest at its name or id, and the digests beside it stay.
- A later comparison of two attempts' `inputs` leaves out the inputs that belong to one attempt, not to the order: a retry's `retry`, `route`, `answers` and the rewind and answer notes. A proof, a fresh attempt with none of them, would otherwise always report them changed against a source that was retried. That comparison is future work, not made by this record.
- `schemas/event.json` holds the new event, and every switch over the event types names it.

### Migration
- None: a log written before it has no `attempt.read`, and its attempts have no `read`.

## Alternatives considered
- **Optional fields on `step.finished`:** a new stored field is required unless the design makes it optional, and the digests are known before the attempt ends, so an event of their own holds them without widening the one every attempt writes.
- **The digest of the brewer file's bytes:** the loaded file keeps its parts, not its text, so the digest is of them, and a file that names a default explicitly digests as one that does not.
- **Digests of the comments inside `inputs`:** the comments are one input under one name, and an edit to one of them would move the digest of the whole.
