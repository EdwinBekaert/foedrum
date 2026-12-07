# 1624. Lint fails a test that writes an event as a literal

Date: 2026-12-07 · Status: Accepted

## Context
[ADR 1249a](1249a-a-test-builds-an-event-with-the-builder-of-its-type.md) and [ADR 1249e](1249e-a-test-file-keeps-no-builder-of-one-event.md) say a test writes no event as an object literal.
Nothing stopped the next test from writing one: tests merged after the movers of #1249 wrote 91 event literals in 15 files.

## Decision
- **A Biome GritQL plugin, `biome-plugins/event-literal-in-test.grit`, reports an object literal with a `type` property that is one of the `Event` union's types.** `npm run lint` runs it over `test/**/*.ts` through a `biome.json` override, as [ADR 0299](0299-a-structural-rule-becomes-a-biome-gritql-plugin-whose-message-names-the-fix.md) sets for a structural rule. Its message names the builders in `test/helpers/events.ts`.
- **The override leaves out the files that must write the events themselves:** `test/helpers/events.ts`, and the three tests of the event schema and its builders, `event-builders`, `event-builder-defaults` and `events`.
- **A type position is not a literal.** `Extract<Event, { type: 'step.started' }>` is a type, and does not match.
- **The plugin's type list is checked against the union.** A Biome plugin cannot read `src/schemas/events.ts`, so the pattern holds a copy of the event types; `test/unit/event-builders.test.ts` reads the copy and compares it with the event types its override table must name, so a new event type the copy misses fails a test instead of passing the lint as a literal.
- **The 91 literals move onto the builders,** `eventBuilders[type](…)` or `recipeChosenBy.label(…)`, with every field they set kept as written, deadlines included, so no expected value changes.

## Consequences
- A new event type is added to the pattern with its builder; the unit test names it when it is not.
- A plugin has no unit test of its own (ADR 0299): it was run on a planted test file that holds `step.started` and `batch.cancelled` literals, an `Extract<Event, { type: 'step.started' }>` and a literal of another type, and reported the first two only; the pull request shows the output.

## Existing Brewery
Nothing by hand: no Brewery file, setting or behaviour changes.

## Alternatives considered
- **A unit test that reads the test sources for literals.** It would parse the code again by hand, which ADR 0299 sends to a plugin.
