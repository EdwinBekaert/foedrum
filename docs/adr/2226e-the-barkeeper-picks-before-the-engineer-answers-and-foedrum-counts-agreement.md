# 2226e. The Barkeeper picks before the engineer answers, and Foedrum counts how often they agreed

Date: 2026-12-25 · Status: Accepted · Amends [2226a](2226a-the-engineer-hands-the-barkeeper-each-right-by-kind.md) (for a kind it has no right of, the Barkeeper may record what it would do, and `picks` is a reading command)

## Context

The engineer hands the Barkeeper a right by kind, and has nothing to go on but its word for how it would use one.
What it would have done at a stop can be recorded before the engineer answers, and set beside the answer.

## Decision

- `foedrum pick <command> --reason` from the Barkeeper records the command for a batch's present stop and runs nothing. The command is read and refused as anyone's is, and only one of a kind that was not handed over can be picked.
- The engineer's command that ends the stop records one comparison with the pick, in its own transaction. The Barkeeper's command on a right records none.
- The comparison names an order and no batch, so it outlives rack's archive.
- Two are the same when the command and its choice are; notes, reasons and a rewind's commits do not count. At a recipe question the recipe is compared, not the command.
- `foedrum picks` counts the latest 20 comparisons of each kind. The count says how often the two agreed, not who was right: the engineer's answer is what was done, and nothing shows it was the better one.
- A pick whose words hold what looks like a secret is refused, as any command of the Barkeeper is.

## Consequences

- The count informs which kinds the engineer hands over. It grants no right and takes none back.
- The Barkeeper can see the engineer's earlier answers, and the engineer can see a pick before answering, so the two are not blind to each other.
- A kind that is handed over gets no new comparison, so its count stops moving.
- Every command of the engineer's now looks for a pick on each Stuck batch.
- **Migration:** none. An existing log holds neither new event.

## Alternatives considered

- **Judge who was right:** nothing in the log tells which of two answers was better.
- **Compare with what the Barkeeper did on a right:** nobody answered beside it.
- **Keep the pick and match it when counting:** the pick goes with its batch when rack archives it, and the count would change.
