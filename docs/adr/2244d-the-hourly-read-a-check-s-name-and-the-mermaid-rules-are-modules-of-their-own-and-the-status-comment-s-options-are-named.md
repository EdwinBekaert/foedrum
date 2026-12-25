# 2244d. The hourly read, a check's name and the Mermaid rules are modules of their own, and the status comment's options are named

Date: 2026-12-25 · Status: Accepted

## Context

`createSchedules` and `createRackSchedule` each held the same poll: one read underway at a time, the next an hour or more after the last began, and a failure said unless the stop ended it.
`decide.ts`, which decides what a batch does next, imported the status comment's module for `checkOf` and `FINDINGS_ANSWER`.
The rules that quote a Mermaid block's labels were in `pull-request.ts`, and the plan comment imported its label quoting from there.
`renderStatus` took 21 parameters by position, and two test helpers existed to name some of them.

## Decision

- `createHourlyPoller` in `src/engine/hourly-poller.ts` holds the poll and the hour.
  `createSchedules` and `createRackSchedule` each give it their check and return its `HourlyPoller`.
- `checkOf` is in `src/engine/check-of.ts`, and names a named check or a literal command with `checkName` of `src/checks/gravity.ts`.
  `decide.ts` takes `FINDINGS_ANSWER` from `stuck-text.ts`, which defines it, and the status comment no longer exports it.
- The Mermaid rules, `quotedDiagrams` and `quoted`, are in `src/engine/quoted-diagrams.ts`, with the reading of a fence line they need.
  `pull-request.ts` and `plan-comment.ts` import it, and `closedBlocks` stays in `pull-request.ts`.
- `renderStatus` takes the batch, its recipe's steps and one object of named options.
- What nothing read is gone: `LearningIssues.open` and the code that built it, since a schedule of `foedrum.jsonc` opens the learning issue ([1893](1893-foedrum-jsonc-schedules-are-run-by-serve.md)), and `ChangedInSession.by`.

## Consequences

- The status comment, the plan comment and the pull request body are written as before, so an existing Brewery has nothing to change by hand.
- A test calls `renderStatus` itself, and the two helpers are gone.
- Older records that place a moved function are not edited: `quotedDiagrams` ([0180](0180-a-brewed-pull-request-quotes-its-mermaid-labels-or-leaves-the-diagram-out.md)) is in `src/engine/quoted-diagrams.ts`, and `checkOf` ([0209](0209-a-check-that-fails-on-an-open-pull-request-s-merged-tree-is-posted-on-it.md)) is in `src/engine/check-of.ts`.
- The code fence rules stay as they are; when a later sub-order of #596 comes, it will make them one.

## Alternatives considered

- **Leave `checkOf` in the status comment:** the engine's decisions would keep importing a comment's text for the name of a check.
- **Leave the Mermaid rules in `pull-request.ts`:** the plan comment would keep taking its label quoting from the pull request's text, though the rules read nothing of a pull request.
- **Keep the parameters by position:** a call that sets a late one writes `undefined` for each one before it.
