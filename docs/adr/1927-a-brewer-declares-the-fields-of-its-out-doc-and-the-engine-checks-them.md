# 1927. A brewer declares the fields of its out doc, and the engine checks them

Date: 2026-12-18 · Status: Accepted · Extends [0005](0005-typed-step-outcomes-and-out-docs.md) (a brewer's own values need no code schema) · Amended by [1986](1986-a-watchman-drafts-the-threat-model-that-gates-a-stocktake-s-hunters-and-stocktakes-share-one-findings-file.md)

## Context
A Brewery can add brewers and recipes as files, and a brewer may name any `output.schema`, but a name Foedrum does not know is read against the plain out-doc contract, which is strict: a brewer that wants a value of its own, such as how deep its survey went, needs a new code schema in Foedrum. The places that read an out doc for its common part (the pull request's step reports and sections) each listed every known schema, so each new schema grew them.

## Decision
- **Every out doc has one envelope:** `status`, `summary`, `assumptions`, `handover` as before, and `fields`, an object of the brewer's own values, each text, a number or yes/no.
- **A brewer file declares its fields under `output.fields`**, a name to a declaration: `{ "type": "enum", "values": [...] }` (one to 50 values of one line, none twice), `{ "type": "number" }` or `{ "type": "boolean" }`, each with an optional `default` of its own type, which for an `enum` is one of its values. A field with no `default` is required. There is no free-text type, so a field never carries model prose into a prompt.
- **A brewer file that declares `output.fields` under the name of a built-in schema is refused** when it loads, since that schema has keys of its own and would ignore the declaration.
- **A brewer that declares `output.fields` under any other name** reads its out doc against the contract with its `fields` held to the declaration: a value outside it, a value of another type or a field it did not declare fails the attempt retryably, naming the field. In a `done` out doc a missing required field fails it too and a missing field with a default gets it, the stored output holding the filled `fields`; `blocked`, `needs_input` and `failed` need none of them, since a brewer that stops on its environment has no values to give.
- **A brewer that declares none has no `fields`:** an out doc that has any fails the attempt retryably, so no free text reaches a later prompt through a brewer with no declaration. The envelope's `fields` still read as text, numbers and yes/no where only the common part is read.
- **A later step's `step:<id>` input** hands its brewer the earlier out doc with the `fields` the engine stored for it, so a default the brewer left out is there too.
- **The pull request's step reports and sections read the envelope once** (`OutDocEnvelope`), not a list of schemas. The engine's own groups (findings and verdict, tests, plan, …) keep their schemas.
- **A malformed declaration is refused** when the brewer file loads, so `foedrum doctor` and serve name the file and the field.

## Consequences
- A brewer writes its fields in its own prompt: the contract's examples stay as they are, and a brewer whose prompt does not name its fields fails its `done` attempts on a required one.
- An existing Brewery need do nothing: a brewer without `output.fields` reads as before. An older Foedrum cannot read an out doc, or the event that records it, that has `fields`, nor a brewer file that declares them.
- A recipe cannot branch on a field yet.

## Alternatives considered
- **One code schema per set of fields.** Every Brewery brewer with fields of its own would need a Foedrum release.
- **Free text in a field.** A value a later prompt reads would carry model text past the nonce tags' rule that an input is data.
