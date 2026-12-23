# 0492. An out doc's keys are the ones its prompt gives, never those of the repository it works on

Date: 2026-11-30 · Status: Accepted · Amends [0005](0005-typed-step-outcomes-and-out-docs.md) and [0308](0308-a-taster-reads-the-checks-that-ran-on-its-head-and-an-out-doc-claims-only-what-its-session-did.md) (the out doc contract gains one rule on keys, and its budget goes from about 350 to about 400 tokens: its test bounds go from 1,400 to 1,600 characters, and from 1,600 to 1,800 with the commit lines) · Amended by [2107b](2107b-the-decisions-section-names-who-typed-each-entry-as-the-event-recorded-it.md)

## Context
Every brewer's prompt ends with the out doc contract, which says to copy the example for how the run ended "with only its keys and any your instructions add". It does not say where the keys come from when the repository the brewer works on defines out docs of its own, as Foedrum's does in `src/schemas/out-doc.ts`.

On Brewery #55 (#1273, 2026-11-29 and 2026-11-30) the batch added a `tests` list to each of Brett's mutants in `src/schemas/out-doc.ts` and `defaults/brewers/brett.md`. Brett's prompt came from the running engine, which has no `tests`, but Brett read the batch's schema in its worktree and followed it. The running engine's strict schema refused every mutant ("Unrecognized key: tests"): mutants #6, #7 and #8 failed, the batch went Stuck at mutants twice, and each time a rewind past mutants was the way on.

## Decision
- **One rule in the contract, before its first example, for every brewer**: the keys are the ones this prompt gives; a schema, an example or a brewer file in the repository you work on describes that repository's code, not the engine that runs you, so never add a key from it.
- **The engine's strict out doc schema stays.** An unknown key still makes the out doc invalid; refusing it more gently is not part of this decision.
- **The contract's bounds move**: the sentence is about 200 characters, so the contract's test bounds go from 1,400 to 1,600 characters, and from 1,600 to 1,800 with the commit lines (ADR 0308 set the earlier ones).
- **Every default brewer's version goes up**, since every rendered prompt changes.

## Consequences
- A brewer whose worktree holds a newer or older schema than the engine that runs it copies the engine's keys, not the worktree's.
- The rule is the model's to keep: a brewer that reads a schema and follows it anyway still fails its attempt on the strict schema, as before. The maintainer watches the next batch that changes an out doc schema.
- A brewer's own file may still ask for keys (`handover`, Brett's mutants), since "this prompt" holds the brewer's instructions as well as the contract.
