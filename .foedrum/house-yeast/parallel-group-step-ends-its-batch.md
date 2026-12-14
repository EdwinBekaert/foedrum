---
{
  "id": "parallel-group-step-ends-its-batch",
  "scope": {
    "globs": [
      "src/engine/**/*.ts"
    ],
    "lens": "correctness"
  },
  "kind": "semantic",
  "source": "https://github.com/EdwinBekaert/foedrum/pull/1655",
  "created": "2026-12-14",
  "status": "active"
}
---
A step that chooses proposals, waits for a person or ends the batch inside a parallel group must not hang its batch: the group and the batch still reach an end, and a test drives that shape.
