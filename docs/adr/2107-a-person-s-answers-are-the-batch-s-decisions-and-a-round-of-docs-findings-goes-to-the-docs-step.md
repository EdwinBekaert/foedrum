# 2107. A person's answers are the batch's decisions, and a round of docs findings goes to the docs step

Date: 2026-12-21 · Status: Accepted · Extends [0528](0528-a-gauger-round-that-only-updates-tests-is-proven-by-passing-whoever-sent-it-and-the-tests-guard-hands-over-to-the-gauger.md) (a lone Taster's round may go to a step other than its route's `goto`: to the docs step too, not only to the Gauger, whose success hands nothing on when only a later docs step's findings are left) · Amends [0971](0971-a-documentation-step-at-the-end-of-the-build-writes-the-docs-the-change-made-stale.md) (the `docsOnly` guard lets the docs step change a decision record its own batch added) · Amended by [2194c](2194c-the-cellarman-and-the-nipper-write-the-doc-line-the-order-asks-for.md)

## Context
A person's answer to a brewer's question reached only the attempt that asked, and the attempts after it never saw it: a later Taster raised again what the person had settled, and a later brewer chose again what the person had chosen.
Only the notes given with an answer or a rewind were kept for every later attempt.
The Cellarman also rewrote design pages and decision records in its code round, which the docs step writes again from the code as it ends up, so a Taster's finding about a page sent a round to the Cellarman that the docs step should have answered.

## Decision
- **Answers are decisions.**
  - Each answer to a question a brewer asked goes onto the batch's decisions, one entry for each answer in the order of the questions, with the note of the answer after them as an entry of its own.
  - An entry holds who gave it (`by`, with `as <name>` when a person answered for someone) and `via`, how it came; an answer's entry also holds the asking step and attempt, the full question, why it blocked and the answer.
  - The answer that chooses the recipe, the verdict of a step and the answer that accepts proposals only steer the engine, and are no decision; the proposals' note still is one.
  - A rewind with no note is shown on the status comment and takes no number.
  - `decisionsOf` prints each entry as `Decision N, [the newest,] an answer by <by> to <step> #<attempt>:` with `Q:`, `Why it blocked:` and `A:`, drops the oldest whole entries past the limit, and checks each line for a secret as it did.
  - In the question and why it blocked, which a brewer wrote, a further line that reads as the head or a part of an entry is quoted with `> `, so it forges no person's words.
  - A question must name what it is about, so its answer still makes sense on the list apart from the run.
- **The status comment lists them.** A **Decisions** section follows the steps: the newest 20 entries, the older ones counted, the words of each cut at 600 characters (a question takes at most half of them), each line read for a secret and escaped; it is absent while there is no entry.
- **A dismissal names its decision.** The Cellarman, the Finer (`finer-polish`), the Scrivener, the Scrivener of docs, the Nipper and the Taster name a decision a dismissal rests on as `Decision N` and quote it; the Taster treats such a dismissal as settled while that decision is on the list and says what the dismissal claims.
- **A round of docs findings goes to the docs step.**
  - A Taster's finding names a docs file when it lies in the decisions folder of the base's docs part or matches a page's `paths`, and a file with a `..` segment is none; the runner records the numbers of those findings in `ofDocs` on the end, an approval's too, as it records the Gauger's in `ofGauger`.
  - A round whose findings are all recorded whole and all name a docs file goes to the recipe's docs step, the step whose brewer has the `docsOnly` guard, when it comes before the Taster; the round counts as one of the `onFindings` route's rounds, and the docs attempt is never skipped.
  - The docs step takes the docs findings of a round that goes elsewhere only when it is that step or a later one, and comes before the Taster.
  - A mixed round then goes to the route's step as before: that step is asked no disposition of the docs findings, and its route input lists them as for the docs step, though the routing Taster's out doc, which the input quotes, still holds its own; the next docs attempt reads them in its route input and is not skipped; what a person ignored in a `fix` answer to the findings stop is not left to it.
  - When every finding a lone Taster leaves beside the Gauger's is a docs finding and a docs step stands between the route's step and the Taster, the Gauger's success hands nothing on: the batch goes on in recipe order and reaches the docs step, so the checks still run on the Gauger's commit.
  - What the docs step answers of them, at the place of the finding, is added to the answers of the round, so the next round reads the finding as answered.
  - A docs attempt of a group's round reads another child's findings under that child's step, which its disposition names.
  - A recipe with no docs step keeps the route it had, and so does a Taster that reads before the docs step: the route's step answers a finding about a doc as any other.
  - A Brewery order with no repository of its own, in a Brewery of several, has no one test map and so no docs part: none of its findings is recorded as naming a docs file.
  - The Cellarman and the Nipper leave the docs to the docs step, and the Scrivener of docs answers findings with dispositions.
  - A doc that a review of the pull request or a failed check names to the Nipper is the Nipper's, since Nip shows it to no other step.
- **A record the batch added is corrected in place.**
  - The `docsOnly` guard lets the docs step modify, rename or delete a file of the decisions folder that the batch added since its start, or since the base it last merged; a record the base holds is still never changed.
  - Without it, a finding about such a record goes to the docs step, whose fix the guard then refuses until the batch is Stuck.

## Consequences
- A decision a person gave once is read by every later attempt and Taster, and shows on the status comment.
- Cost: the decisions input grows with the answers; it is held to the route input's limit, the oldest whole entries counted as left out.
- Code: `Decision` and `decisionsOf`, `src/engine/decision-lines.ts`, `docsStepFor` in `src/engine/decide.ts`, `markDocsFindings` in `src/checks/docs-findings.ts`.
- Docs: [tasting](../design/recipes/tasting.md), [defaults](../design/recipes/defaults.md), [brewers](../design/recipes/brewers.md), [GitHub](../design/humans/github.md), [the out doc](../design/recipes/out-doc.md).
- **By hand in an existing Brewery with its own copy of a changed brewer file.**
  - A file of the Brewery's `brewers/` with the name of a default replaces that default whole, so a copy of `cellarman.md`, `finer-polish.md`, `scrivener.md`, `scrivener-docs.md`, `nipper.md` or `taster.md` keeps its old text; nothing changes it, and `version` in its front matter is the way to tell it from the default's.
  - Such a Brewery takes the new text, or goes without it:
    - every copy of the six: the dismissal sentence that names the decision a dismissal rests on, as `Decision N` with a quote;
    - `taster.md`: the bullet that treats a dismissal naming a decision as settled while that decision is on the list;
    - `cellarman.md` and `nipper.md`: the rule **Leave the docs.**, for the Cellarman with the lines that a finding listed in `{route}` for the docs step is no one of its own and one not listed so is, and for the Nipper with the line that a doc `{route}` names is its own;
    - `scrivener-docs.md`: the rule that a record the batch added is corrected in place, and the Findings section with its failed-check paragraph and its findings block, with `needs_input`, `dispositions`, the `step` of another child's finding and the three dispositions `"fixed"`, `"dismissed"` and `"pre-existing"`; without it, a docs attempt a round of docs findings schedules has no way to answer them.
  - A Brewery that goes without keeps working: the engine sends the rounds and keeps the decisions whatever a brewer's text says, but its brewers do not name a decision and its Cellarman may still write the docs.
  - A Brewery with no copy of these files, which is every Brewery that took the defaults, needs to do nothing.
  - A recipe of a Brewery needs no change: the docs step is found by its brewer's guard.
