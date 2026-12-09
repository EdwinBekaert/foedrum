# 1308e. A stop of a kind never seen is marked `new kind:` on serve's line and the watch board

Date: 2026-12-09 · Status: Accepted · Amends [0467](0467-a-stuck-batch-says-what-happened-what-you-decide-and-each-option-in-foedrum-stuck-and-the-status-comment.md)

## Context
[1308a](1308a-a-stop-s-fingerprint-is-its-structure-worked-out-on-read-and-the-fold-keeps-each-batch-s-stops.md) gave every stop a fingerprint and the fold each batch's stops; what a person is shown of them was left to the later sub-orders of #245.
A person reading serve's lasting line or the watch board cannot tell a stop they have seen before from one that is new.

## Decision
- **A helper in `src/cli/status.ts`,** `isNewKind(state, batch, stop)`, is true when no earlier stop in the store has the fingerprint of `stop`.
  - A stop of another batch is earlier, whatever its time: the fold keeps no sequence across batches, so every stop of another batch in the store counts, a cancelled batch's too.
  - A stop of the same batch is earlier when its order is lower.
  - The stop itself is never earlier, and a reminder of it, being no stop (1308a), is none either.
- **The mark is `new kind: `,** before the sentence of the stop that holds a Stuck batch, on serve's `is stuck` line and on the line under a Stuck row of the watch board. It goes before the cut sentence, so `(foedrum stuck)` still ends the line.
- **The mark shows what the store knows now:** a kind is new only until another stop shares it.
- **A batch with no recorded stop gets none.**
- **`foedrum status` and `foedrum stuck` carry no mark;** the order names serve and the board only. So the status row, serve's line and the board's line no longer show one and the same Stuck sentence, which 0467 said they did.

## Consequences
- A first stop of a kind stands out on the two surfaces a person watches; the same stop again reads as before.
- A line stays one line: the mark adds ten characters outside the 120 of the cut sentence.

### Migration
- No file in a Brewery changes.

## Alternatives considered
- **The mark inside `stuckOn`:** it would reach `foedrum stuck`'s "what happened" and the status comment, which the order does not name.
- **Compare by time across batches:** the fold keeps none for a stop, and the order of two batches' events would have to be rebuilt.
