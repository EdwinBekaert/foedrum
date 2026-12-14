# 1833. A change to a schema source reaches the tests that read the generated schemas

Date: 2026-12-13 · Status: Accepted · Amends [0525](0525-a-changed-generated-schema-reaches-only-the-test-files-that-read-the-schemas.md) (a change to a file under `src/schemas/` reaches the test files that read the generated schemas too, where it reached only its importers).

## Context
`scripts/generate-schemas.ts` writes the JSON schemas under `schemas/` from the zod schemas in `src/schemas/`, and `test/unit/json-schema.test.ts` compares the committed files with what it writes.
ADR 0525 made a change to `schemas/` reach the test files that read the generated folder, but a change to `src/schemas/*.ts` only reached the files that import it, and `json-schema.test.ts` does not import `src/schemas/events.ts`.
So a batch that changed an event and forgot `npm run schemas` passed green (`testChanged`) and failed only in CI or a later round: #1820 (`schemas/event.json`) and Brewery #337 each cost a round on 12 December (#1833).

## Decision
- **A change to a TypeScript file under `src/schemas/` reaches the files that read the generated schemas, as a change under `schemas/` does, besides its own importers** (`isSchemaSource`, `scripts/affected-tests/core.ts`).
- **A change to any other `src/` file reaches no reader of the generated schemas it does not import.**

## Consequences
- In Foedrum's tree today, green for a change to `src/schemas/events.ts` alone runs 430 test files, `json-schema.test.ts` among them, where it ran 412; for `src/schemas/out-doc.ts` 92 where it ran 74; for `src/engine/fold.ts` 391, as before.
- The 18 added test files are the readers a change to `schemas/event.json` alone reaches; they add some seconds to a green run that already ran tens of test files.
- A forgotten `npm run schemas` now fails green, in the batch that made the change.
- An existing Brewery need do nothing: Foedrum's own `testChanged` line runs `scripts/test-changed.ts`, which reads the change through this code.

## Alternatives considered
- **Only `json-schema.test.ts` for a schema source.** The other readers check the generated files too, and a fixed name would miss a new reader, as ADR 0525 says.
- **Run `npm run schemas` in green.** Green runs tests, and a generator run there would write files the batch did not commit.
