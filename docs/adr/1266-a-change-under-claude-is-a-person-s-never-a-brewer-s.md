# 1266. A change under `.claude/` is a person's, never a brewer's

Date: 2026-12-05 · Status: Accepted · Amends [0285](0285-an-approved-plan-becomes-brewery-sub-issues-through-the-ledger.md) (what an approved plan opens: an entry that touches only `.claude/` is opened for a person, not brewed) and [0354](0354-every-finding-of-a-taster-goes-back-along-one-on-findings-route.md) (where a Taster's finding goes: not back to a brewer when its file is under `.claude/`)

## Context
No brewer may change a file under `.claude/`: Claude Code refuses the edit, and it stays that way (decided 2026-11-29). In any repository that folder holds the people's own agent setup (rules, agents, skills, settings). Nothing in Foedrum knew this.
A plan could give a sub-order that touches `.claude/`, which was opened as a Brewery issue and brewed, and the brewer could not do that part.
A finding on a `.claude/` path went back along the findings route to the Cellarman like any other.
On Brewery #48 (#1226) on 2026-11-28 the Taster reported that `.claude/rules/demo.md:11` still named four Tasters where the demo ran five; the route sent it to the Cellarman twice, Claude Code refused both edits, the batch ended blocked, and a person fixed the page by hand.

## Decision
- **A person's entry is derived, never marked.** A plan sub-order whose `touches` are all under the repository's top-level `.claude/` folder is a person's. A path is under it after a leading `./` and backslashes are normalised and its case is folded (`inClaudeFolder`, `src/schemas/claude-folder.ts`); `.claude-plugin/` and `docs/claude/` are not. The plan has no new field: the fold reads the entry from the `touches` that `order.decomposed` already records.
- **No brewed sub-order touches `.claude/`.** `PlannedSubOrder` refuses a sub-order that touches `.claude/` beside another path, at `subOrders[n].touches`, so the Brewmaster is sent back to split it. The Brewmaster's prompt (version 12) and the `plan/order-and-overlap` lens say so, and the lens reports a brewed entry that depends on a person's.
- **The approval opens it with no label.** The driver opens a person's entry like any other sub-issue, under the order and with its links, but with an empty label list: no `foedrum:sub-order`, no `recipe:<name>`, so the intake never reads it as an order. Its body says it is for a person, why, and names no recipe and no ADR id.
- **It holds no open-order slot and is never ready.** `readySubOrders` and `hasSubOrdersLeft` leave it out, so an order whose only sub-order left is one is done as soon as the others have their batches, and the intake never queues it.
- **A finding on a `.claude/` path never goes back.** At the end of a lone Taster step blocked by findings, when every finding of the round is under `.claude/`, the batch is Stuck at once on that step, with the findings open and the `answer` option, and its summary saying no brewer can change a file there. `foedrum stuck` and the status comment head the list `Left for a person` and give no advice to step back. When the round has other findings too, those go back as before, and the route input of the round that follows names only them (`findingsRouteOf`); the `.claude/` finding stops the batch in a round where nothing else is left, since the Taster raises it again.
- **The person's answer is `ignore`.** [ADR 0469](0469-a-person-answers-the-open-findings-of-a-findings-stop-with-fix-and-ignore-by-their-numbers.md)'s `foedrum answer <n> ignore <numbers>` (or `ignore all`) lets the batch go on without the file changed; the pull request's description lists the finding at its file and line as `<step>: left for a person: <severity> in <file>:<line>: <why>`, in the same first block as the findings a person ignored. No new answer.

## Consequences
- A plan that touches `.claude/` gets a person's issue to do by hand, linked under the order, and no batch is spent on it.
- A Taster's finding on `.claude/` costs a stop and one `ignore`, not two refused rounds of the Cellarman.
- A findings stop that lists only some of its findings, because more than ten are open, offers no `answer` as before, so a person skips or rewinds.
- A finding under `.claude/` raised by a child of a parallel group goes through the group's settling as before: the group does not stop for a person yet.
- An existing Brewery has nothing to change by hand: the rules are the engine's and the defaults'.

## Alternatives considered
- **A `forPerson` field on a plan sub-order or on the stop's reason.** A field every plan and every stop would carry, and a plan could set it wrongly; the touches already say what the entry changes.
- **Label the entry and filter by label in the ready set.** [ADR 0285](0285-an-approved-plan-becomes-brewery-sub-issues-through-the-ledger.md) rejected a label check there: the fold must know the fact itself.
- **A new answer for a finding no brewer can change.** `ignore` already means the batch goes on with the finding left as it is; the description tells where it was left for a person.
