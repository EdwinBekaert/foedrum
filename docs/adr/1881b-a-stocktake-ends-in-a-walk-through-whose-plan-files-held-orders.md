# 1881b. A stocktake ends in a walk-through whose plan files held orders

Date: 2026-12-18 · Status: Accepted · Amends [1888](1888-a-stocktake-reads-one-repository-at-one-commit-and-reports-what-a-sceptic-leaves-standing.md) (the stocktake's last step, which is no longer the report), [0285](0285-an-approved-plan-becomes-brewery-sub-issues-through-the-ledger.md) (the labels of the sub-issues of a stocktake's plan) and [0222](0222-a-recipe-s-brewer-step-may-be-interactive.md) (an interactive step may end a recipe whose plan waits for review)

## Context
A stocktake reports what it found and ends. Turning its findings into work is a person's, one finding at a time, with no help in reading them: a finding is a model's two sentences and an example, and a person must find the code, judge it and decide what to do before an order can be written.

## Decision
- **A step after the report.** The stocktake recipe gains `walk-through`, an interactive step of the brewer `stocktake-walkthrough`, read-only. It runs after `report`, so the findings file is written and the comment made first; where no session opens, the batch waits Stuck as for any interactive step, and the report is out.
- **Its input.** The source `stocktake-findings` is the findings this stocktake left open, as the report settled them: neither refuted by the sceptic nor found fixed by the recheck, worst first (a blocker before a major before a minor, the surest first among those of a severity), numbered from 1, each on one line with its place, lens, confidence, what and example, a line break in a model's text made a space. It is built from the batch's recorded steps, not read from the findings file. It lists at most 500 findings, and says how many more are open: the walk-through decides the ones it lists, and the file keeps the rest. Like every input it is untrusted, between the prompt's nonce tags.
- **Its out doc.** The schema `stocktake-plan` is a plan's, with the same sub-orders, alternatives and rules, and a list `decisions`: one for each listed finding, by its number, with an `action`, an `order` and a one-line `why`. `fix` and `fold` name an order of the plan, `leave` and `question` none. A `done` is refused when a listed finding has no decision, one has two, a decision names a finding the input did not list, or a `fix` or a `fold` names an order the plan does not have. The Brewmaster's plan keeps its own schema, which refuses `decisions`, so no plan of the Brewmaster's skips the rule. The name keeps its dash: it is the one built-in schema name that is not camelCase.
- **The plan is a plan.** The engine reads a `stocktake-plan` out doc as the plan of its sub-orders, so the plan comment, the review, the approval and the filing of the orders are a Brewmaster's. The decisions are the engineer's record in the out doc, which the state branch keeps; they are not written into the findings file.
- **Held orders.** The approval of a stocktake's plan files one Brewery issue under the stocktake's order for each sub-order, and none for a finding. Each is labelled `foedrum:sub-order` and `needs-refinement` and carries no recipe label, ready or not, so the intake orders none until a person refines it, gives it its recipe label and takes the hold off. Its text says what the plan entry says, and, when the entry gives no reason of its own, that it came from a stocktake's walk-through.

## Consequences
- The report no longer ends the stocktake: a stocktake batch waits for a session after its report, then for its plan's review. A batch of a Brewery that never opens a session (`serve` alone) stays Stuck on the walk-through with its findings already reported and filed.
- A person who wants only the report answers nothing and leaves the batch Stuck, or cancels it.
- The walk-through reads the whole repository like a Stocktaker, so it has the same far backstop of turns.
- A finding past the 500th is not decided: it stays open in the findings file, and the next stocktake carries it forward.
- A decision is made once, in the out doc. A later stocktake of the repository does not know it, so the finding it left is listed again.
- A `question` or a `leave` files nothing: a finding left or questioned is found only in the out doc and the plan's comment.

## Alternatives considered
- **Add `decisions` to the Brewmaster's plan as an optional field.** A Brewmaster that never writes it would let a walk-through end with no decision for a finding; a schema of its own, chosen by its name, requires them there and leaves the plan as it was.
- **File the orders as plain Brewery issues.** An unclaimed Brewery issue that is no sub-order has no repository, so a label alone could not brew it once a person refined it.
- **A new intake hold for a stocktake's sub-orders.** `needs-refinement` already keeps a sub-order out until a person acts, and the deadline rule already lists it as an exception; a second hold would repeat it.
- **Write the decisions into the findings file.** The file is read back by the next stocktake from a branch anyone with write access may change, so every field added to it is one more to parse and defuse; the out doc already keeps them.
- **Read the findings from the findings file.** The file may be unwritten where the shell gives no clone, and it holds the settled findings only after a push; the batch's own steps hold them whatever the shell.
