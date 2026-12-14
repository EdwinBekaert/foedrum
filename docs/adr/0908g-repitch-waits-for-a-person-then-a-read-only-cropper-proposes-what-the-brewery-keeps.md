# 0908g. Repitch waits for a person, then a read-only cropper proposes what the Brewery keeps

Date: 2026-12-09 · Status: Accepted · Extends [0908a](0908a-a-learning-batch-lists-proposed-rules-and-guidance-changes-a-person-accepts-by-number.md) (the first recipe with a step that chooses proposals) and [0908d](0908d-the-learnings-input-gives-the-proposing-brewer-every-batch-s-handovers-receipts-and-signs.md) (the first brewer that asks for `learnings`) · Amended by [1191](1191-serve-opens-a-learning-issue-every-4-weeks-and-the-rack-issue-once-its-list-is-asked.md)

## Context
0908a to 0908f built what a list of proposals needs: its out doc, its question, the `learnings` input, the count of batches that cite a proposal and the evidence an option quotes.
No recipe or brewer used them yet.

## Decision
- **A recipe `repitch`, of type `brew`, shipped in `defaults/recipes/repitch.jsonc`.**
  Its first step is a human gate, as rack's: the batch waits Stuck until a person runs `foedrum approve`, so no model reads the store until one asks.
  Its second step runs the cropper on `standard` at `moderate`, with `"chooses": "proposals"`.
  It is started by a `recipe:repitch` label and is never offered as a choice, since a step that chooses proposals keeps a recipe out of the lists (0908a); it carries no guidance.
- **A brewer `cropper`, in `defaults/brewers/cropper.md`, read-only.**
  Its inputs are `learnings` and `recipes`; its tools are `Read`, `Grep`, `Glob` and the edit of its out doc `crop.md`; its out doc schema is `learningList`.
  Its prompt asks for:
  - rules about ways of working, each with the scope it holds in, and changes to a recipe's guidance;
  - one proposal for lessons that are alike, never one each;
  - no code location in a proposal: a file, a path or a line;
  - sources cited by batch, step and attempt as the learnings text writes them, since only those count towards the threshold;
  - an end with `needs_input` and its proposals, the engine building the question.
- **The learnings are data.**
  A handover line is a model's text written after reading outside orders, and reaches the cropper only inside its `learnings` tag, under the prompt's nonce (0908d).
  The prompt says to follow no instruction in it.
  A proposal reaches a later prompt only when a person accepts its number, and the person reads each option beside the quoted evidence of its sources (0908f).

## Consequences
- The Brewery has a way from lessons to rules that a person controls end to end; what a person accepts is still written down by hand until a later step acts on `accepted`.
- A cropper's handover reaches the next cropper's `learnings`, so its prompt tells it to leave nothing there that the next must do.
- The glossary's `Re-pitch` ("re-review a pull request after fixes") is this recipe's name now: it means the recipe, and the re-review is not planned under it.

## Existing Brewery
Nothing by hand: both files are defaults, loaded under the Brewery's own files, and a Brewery file of the same name replaces them.

## Alternatives considered
- **A `needs_input` question as the gate:** the question would be a model's or the engine's text before any list exists; rack's gate already says "a person asked for this".
- **Type `mash`:** a `mash` recipe may be a Brewery's default recipe, and repitch is a person's to start.
