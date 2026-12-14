# 0555. A lost attempt's retry resumes only when no run of it goes on in this process

Date: 2026-12-05 · Status: Accepted · Amends [0529](0529-an-attempt-lost-because-its-driver-stopped-counts-against-no-attempt-and-the-next-serve-starts-it-again.md) (a lost attempt resumes where this driver's start expired its lease) · Amended by [1613](1613-a-stop-longer-than-a-step-s-deadline-continues-on-start-and-the-resumed-session-is-told-foedrum-was-stopped.md)

## Context
ADR 0529 lets the retry of an attempt lost because its driver stopped resume its session where this driver's start expired the attempt's lease, as that run died with the earlier process of the same owner.
Chaos seed 893091913 (#1429) found a path where it had not: a process killed while making the worktree of attempt 3 left the lease it took; the next process expired it at its start and then started attempt 3 itself. That run hung and its lease lapsed, so attempt 3 was lost under the same owner with its key among the expired ones, and the retry resumed in attempt 3's worktree beside the run still going.

## Decision
- **A lost attempt's retry resumes only where this driver's start expired its lease and this process holds no run of that attempt** (`runs`, which keeps a run until its end is handled, so a hung run counts as going on). Otherwise it starts fresh in a worktree of its own and records why (`session.fallback`).
- A person's `foedrum resume` still resumes as ADR 0529 says.

## Consequences
- No retry runs in the worktree of an attempt this process still runs.
- A retry after a hung run of this process starts fresh, so the session's work is not continued; the attempt's commits stay on its branch.
- Code: `resumption` in `src/engine/driver.ts`. Test: `test/chaos/drivers.test.ts`, the shrunk seed.
- By hand in an existing Brewery: nothing.
