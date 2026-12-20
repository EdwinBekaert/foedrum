---
{
  "id": "parallel-group-step-ends-its-batch",
  "scope": {
    "globs": [
      "src/engine/**/*.ts",
      "src/schemas/recipe.ts"
    ],
    "lens": "correctness"
  },
  "kind": "semantic",
  "source": "https://github.com/EdwinBekaert/foedrum/pull/1655",
  "because": "A batch that hangs on a group is never done, and nothing tells a person to act.",
  "created": "2026-12-14",
  "status": "active"
}
---
A parallel group must never hang its batch: a change to the engine's groups keeps the loader's refusal of a child that chooses proposals or waits for a person (ADR 1752), and a child that ends the batch still ends the group and the batch, with a test that drives that shape.
