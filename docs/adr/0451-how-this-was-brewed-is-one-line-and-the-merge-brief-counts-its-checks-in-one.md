# 0451. How this was brewed is one line, and the merge brief counts its checks in one

Date: 2026-12-03 · Status: Accepted · Amends [0167](0167-a-brewed-pull-request-follows-one-layout-and-opens-as-a-draft-unless-every-taster-approves.md) (the body holds no table of attempts and no step reports), [0172](0172-an-attempt-s-receipt-from-its-stream.md) (the pull request holds no table of receipts), [0184](0184-a-brewed-pull-request-keeps-what-a-code-span-holds-and-writes-each-attempt-as-one.md) (no table writes each attempt as a code span), [0227](0227-a-later-round-renders-the-pull-request-s-body-again-unless-someone-edited-it.md) (a body rendered again holds the same one line), [0340](0340-a-brewer-s-handover-is-kept-as-a-proposal-and-reaches-no-later-prompt.md) (no block of handover lines in the body) and [0225](0225-a-ready-pull-request-gets-a-merge-brief.md) (the brief's evidence says its checks in one line)

## Context
On #1194 "How this was brewed" was most of a 12,868-character description: the order and recipe, a table of every attempt, every brewer's summary, assumptions and test names, and what the brewers handed over.
All of it is on the Brewery issue's status comment, which a target repository's pull request never links, since Foedrum is public and the Brewery is private ([ADR 0296](0296-a-target-repository-s-pull-request-names-no-brewery-issue-and-the-engine-closes-it.md)).
The merge brief listed each check with its conclusion and link, ten lines on Foedrum, which GitHub shows on the pull request with the same links.
The maintainer decided on 2026-11-26 that the body keeps what a reviewer needs and the rest stays on the status comment.

## Decision
- **"How this was brewed" is one line**: `Brewed by Foedrum with the recipe <name>: <n> attempts, <time> of brewers' time, <tokens> tokens.`, after `from <target issue>` for a claimed target issue, never a Brewery issue ([ADR 0296](0296-a-target-repository-s-pull-request-names-no-brewery-issue-and-the-engine-closes-it.md)).
  The attempts are those with a receipt line (a model session, or the engine's own work in the attempt), counted once each; the time is the model sessions' alone; the tokens are those of every session that recorded its usage; the time and the tokens are each left out when no receipt recorded one (`brewedOf`, `src/engine/receipt.ts`).
  The line says no more: the test-first line, the draft line and the line without How it works stay as they were.
- **The body keeps what the review left**, under `## What the review left`, in a fenced block, a line each: what a person ignored in their answer to a findings stop, with their login ([ADR 0469](0469-a-person-answers-the-open-findings-of-a-findings-stop-with-fix-and-ignore-by-their-numbers.md), [ADR 0497](0497-public-text-names-the-github-login-of-who-answered-never-the-terminal-user-name.md)), first, so the cut of a long list takes it last ([ADR 0491](0491-a-findings-answer-is-kept-past-a-recipe-choice-and-a-resume-and-a-stop-that-offers-none-says-why.md)); then, step by step, the findings its succeeded attempts dismissed, with their why (new), and marked pre-existing, each place and why once, the findings a Taster left open, and those a person's skip left open.
  Each is `<step>: <what> at <place>: <why>` or `<step>: open: <finding>: <why>`, on one line, a text that looks like a secret left out ([ADR 0088](0088-out-doc-text-that-looks-like-a-secret-is-left-out-of-the-pull-request-and-the-status-comment.md)); no line, and no heading, when the review left nothing.
- **The rest leaves the pull request**: the table of attempts, what each step reported (its summary, assumptions, test names, a Finer's changes, Brett's survivors, a Taster's verdict and risk left) and what the brewers handed over stay on the Brewery issue's status comment, and `foedrum handover` still lists the handovers.
- **The merge brief says its checks in one line**: `All <n> checks passed on <short sha>`, `1 check passed on <short sha>` for one, and `No check ran on this head.` for none.
  The brief is posted only once the pull request is ready (`readyOf`), so every check it counts passed; it lists none by name or link, which GitHub shows.
  It still names the head it holds for in its title and above its evidence ([ADR 0350](0350-a-brewed-pull-request-is-a-draft-until-its-merge-brief-and-the-next-line-follows-the-brief.md)).

## Consequences
- No compatibility is kept (before the first publish): a body rendered again after a fix round is the new layout, and a brief posted before is not edited.
- A pull request's description is a few hundred characters plus its How it works and what the review left; the largest the review's leftovers get is still 25,000 characters.
- A reviewer who wants a step's summary, an assumption or a test name reads the status comment, or `foedrum replay`.

## Alternatives considered
- **Keep the table and fold it in `<details>`:** it still repeats the status comment, and still counts toward the body's limit.
- **Keep a line for each check, and cut past ten:** GitHub already shows each check with its link, and the brief says only that they passed.
