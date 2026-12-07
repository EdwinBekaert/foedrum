# 1249a. A test builds an event with the builder of its type

Date: 2026-12-06 · Status: Accepted

## Context
Tests write events as object literals: a count of the test files finds hundreds of them, each repeating the required fields of its type. A change to a field of the `Event` union then touches every literal, and a literal can drift from what the schema accepts.

## Decision
- **One builder per `Event` type, in `test/helpers/events.ts`.** `eventBuilders` is a record typed over `Event['type']`, so a type with no builder fails the typecheck. Each builder takes an optional object of the fields a test sets, typed from its event, and fills the others with defaults the schema accepts. Each call makes its objects and arrays anew.
- **`batch.recipe_chosen` by source.** `eventBuilders['batch.recipe_chosen']` builds a label's choice; `recipeChosenBy.label`, `.router` and `.human` build one by its source, and only the human's takes `by`, `via`, `askedBy` and `suggested`.
- **`step.finished` ends in a done out doc.** Its default outcome is `succeeded` with a done out doc; a test passes any of the four outcomes.
- **`test/unit/event-builders.test.ts` holds the builders to the schema.** Each default and an override of each type parse with `Event` unchanged.

## Consequences
- A new `Event` type fails the typecheck until it has a builder.
- The test files that write event literals move to the builders in later changes; none imports them yet.

## Alternatives considered
- **Builders for the nine most written events only.** Literals of the other types would stay, and a rule that a test never writes an event as a literal could not cover them.
- **One builder per family of events.** A builder's defaults and overrides are the type's own, so a family would need a second switch on the type.
