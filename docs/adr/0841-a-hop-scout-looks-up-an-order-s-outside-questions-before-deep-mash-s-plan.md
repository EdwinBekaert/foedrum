# 0841. A Hop scout looks up an order's outside questions before deep-mash's plan

Date: 2026-12-23 · Status: Accepted · Amends [0232](0232-foedrum-mash-routes-an-issue-to-the-innkeeper-whose-question-the-answer-chooses-the-recipe-by.md) (the recipe choice's out doc may list outside questions, which its question carries) and [0321](0321-mash-and-decoction-review-a-plan-through-the-plan-lenses-apart.md) (deep-mash begins with a `scout` step before its plan)

## Context

An order can depend on how something outside our code behaves: a library, a platform, another tool.
Nothing looked that up, and a wrong guess showed only when the work was well under way.
#1993 went straight to `deep-brew`: tmux copies the whole screen into its history when a program clears it from the top-left corner (`scroll-on-clear`, on by default), and it took 8 mutant rounds and 4 rewinds by hand before a review on a real tmux found that.

Tried with separate research sessions, not with Foedrum's brewers: asked twice about 10 recent orders, "does this rest on something outside we are not sure of?" was answered no every time, and for #1993 and #2017 on the code from before their fixes, and for #1879, yes both times.

## Decision

- **The Innkeeper names the outside questions.** A recipe choice's out doc may add `outside`, a list of questions, each one line of at most 300 characters. The recipe step's `outsideQuestions` sets the most there may be, 3 in `mash-in`, and none when it is not set; the loader refuses the field on a step whose brewer chooses no recipe. The Innkeeper is told to list one only for a real doubt that neither the order nor the repository settles and that would make the work go wrong, and with one to suggest `deep-mash` and name the doubt. What the order says of an outside program does not settle it when the fix rests on it, also when the order says someone ran it: a run shows what happened once, not why, nor what the program does with the fix. A person still chooses the recipe.
- **The questions are the batch's.** The Innkeeper's question carries them, so the batch holds them however its recipe is then chosen: the latest that a recipe choice asked.
- **A Hop scout looks them up.** A brewer whose out doc schema is `scouting` answers each question in order: the answer, the addresses it rests on, whether it was read at a source or is from memory, and what is still open, with at most 3 things it came across that could surprise whoever builds the order. A `done` one with another number of answers is sent back. Every text of it is bounded.
- **`deep-mash` begins with `scout`.** The driver skips it before its session, records why, when the batch has no outside question or web access is off. It is a check of the driver, as the documentation step's skip is, since a `when` outside a parallel group reads only a recipe setting.
- **The Brewmaster gets the answers** as the untrusted input `outside-answers`: each question with its answer, or the questions as not looked up. A recipe with no `scout` step gives no such input.
- **`webAccess` in `foedrum.jsonc`**, on when it is not set, switches the Hop scout off. `serve` and `brew` read it when they start.

## Consequences

- A `deep-mash` batch with an outside question costs one more attempt; one with none starts no session for it.
- `mash` looks nothing up: a person who chooses it for an order with outside questions plans without them.
- A batch whose Innkeeper never asked, such as one routed by its `recipe:deep-mash` label, has no outside question and skips `scout`.
- `deep-brew`, `pint`, `nip` and `mash` do not change.
- An existing Brewery gets web access for its Hop scout with no change; `"webAccess": false` keeps it off.
- A Brewery with a recipe or brewer file of its own changes it by hand: its `mash-in` needs `"outsideQuestions": 3` on the Innkeeper's step, or an Innkeeper that lists a question is refused; its `deep-mash` needs the `scout` step; its Brewmaster needs the `outside-answers` input and the words on what to do with it; its Innkeeper needs the rules on outside questions. `foedrum doctor` names the headings and rules such a brewer file lacks ([ADR 0141](0141-doctor-reports-prompt-sizes-unused-files-and-what-a-brewery-file-drops-from-its-default.md)), and no recipe's missing field or step.

## Alternatives considered

- **A whole pilot batch for each doubt.** A scope, a person's approval and research on each point is far too heavy for one question.
- **Web access for the Innkeeper or the Brewmaster.** Both read the order and the code, so their searches could carry either ([ADR 0841b](0841b-only-the-hop-scout-reaches-the-web-and-it-is-given-the-outside-questions-alone.md)).
