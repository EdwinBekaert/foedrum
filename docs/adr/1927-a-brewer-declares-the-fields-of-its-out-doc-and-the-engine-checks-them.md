# 1927. A brewer declares the fields of its out doc, and the engine checks them

Date: 2026-12-18 · Status: Accepted · Extends [0005](0005-typed-step-outcomes-and-out-docs.md) (a brewer's own values need no code schema)

## Context
A Brewery can add brewers and recipes as files, and a brewer may name any `output.schema`, but a name Foedrum does not know is read against the plain out-doc contract, which is strict: a brewer that wants a value of its own, such as how deep its survey went, needs a new code schema in Foedrum. The places that read an out doc for its common part (the pull request's step reports and sections) each listed every known schema, so each new schema grew them.

## Decision
- **Every out doc has one envelope:** `status`, `summary`, `assumptions`, `handover` as before, and `fields`, an object of the brewer's own values, each text, a number or yes/no.
- **A brewer file declares its fields under `output.fields`**, a name to a declaration: `{ "type": "enum", "values": [...] }` (one to 50 values of one line, none twice), `{ "type": "number" }` or `{ "type": "boolean" }`, each with an optional `default` of its own type, which for an `enum` is one of its values. A field with no `default` is required. There is no free-text type, so a field never carries model prose into a prompt.
- **A brewer that declares `output.fields` under a name that is no built-in schema** reads its out doc against the contract with its `fields` held to the declaration: a value outside it, a value of another type, a field it did not declare or a missing required field fails the attempt retryably, naming the field; a missing field with a default gets it, and the stored output holds the filled `fields`. A brewer that declares none is read as before, its `fields`, if any, held to the envelope's shape alone.
- **A later step's `step:<id>` input** hands its brewer the earlier out doc as written, `fields` included.
- **The pull request's step reports and sections read the envelope once** (`OutDocEnvelope`), not a list of schemas. The engine's own groups (findings and verdict, tests, plan, …) keep their schemas.
- **A malformed declaration is refused** when the brewer file loads, so `foedrum doctor` and serve name the file and the field.

## Consequences
- A brewer writes its fields in its own prompt: the contract's examples stay as they are, and a brewer whose prompt does not name its fields fails its attempts on a required one.
- An existing Brewery need do nothing: a brewer without `output.fields` reads as before. An older Foedrum cannot read an out doc, or the event that records it, that has `fields`, nor a brewer file that declares them.
- A recipe cannot branch on a field yet.

## Alternatives considered
- **One code schema per set of fields.** Every Brewery brewer with fields of its own would need a Foedrum release.
- **Free text in a field.** A value a later prompt reads would carry model text past the nonce tags' rule that an input is data.
