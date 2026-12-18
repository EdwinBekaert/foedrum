# 1958. A sub-order's brewers read every line of its plan entry whole

Date: 2026-12-18 · Status: Accepted · Amends [0290](0290-a-sub-order-s-brewers-read-its-plan-entry-from-the-parent-s-recorded-plan.md) (the entry's text is no longer the plan comment's section cut at 200 characters), [0322](0322-a-sub-order-s-security-mark-is-the-brewmaster-s-and-reaches-its-plan-entry.md) (the entry's security line is not cut) and [0285](0285-an-approved-plan-becomes-brewery-sub-issues-through-the-ledger.md) (the sub-issue's body is not cut)

## Context
A sub-order's brewers read its plan in two places: its Brewery issue's body, which is the `order` input, and the `plan-entry` input. Both ran every field through `plain`, which cuts a line at the comment display limit of 200 characters, between characters, and adds `…`. A Done-when of 259 characters reached a Taster without its last two conditions, and a Gauger guessed at the cut parts of its order (#1958).
The plan's schema already bounds each line (300 characters, a title 120), so the cut was a limit of the plan comment that leaked into what brewers read.

## Decision
- **The sub-issue's body writes every field whole.** It is still escaped for GitHub and checked for secrets; only the cut goes.
- **The plan entry's text writes every field and every alternative whole.** It is the plan comment's section and alternatives laid out the same way, escaped and checked for secrets, with no cut. The plan comment keeps its cut: people read it, and its length is bounded as a whole.
- **No new limit.** The schema's bounds on raw text stand; escaping may lengthen a line past them, which no reader needs cut.

## Consequences
- A brewer judges its work against the whole Done-when, mechanism, why, security mark and not-ready note of its entry.
- An entry's text, and so a brewer's prompt, grows by at most the schema's bound on each line.
- A field a later schema leaves unbounded needs its own limit, cut at the end of a sentence and saying so, never mid-word.

## Alternatives considered
- **A rule telling brewers to build only what is shown.** It leaves the cut text unread; the cause is in the engine.
- **Dropping the entry's escaping.** Brewers read it as a prompt, but the entry's text is pinned escaped by older tests and shared in layout with the comment; the escaping costs nothing a reader needs.
