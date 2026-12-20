---
paths:
  - "**/src/engine/**/*.ts"
  - "**/src/schemas/recipe.ts"
---

<!-- Generated from .foedrum/house-yeast/ by npm run house-yeast:rules; do not edit. -->

# House yeast

Rules learned from reviews of Foedrum's own pull requests (ADR 0122), for the files this session reads or changes (ADR 0271). Follow them where your change meets them: /brew-review looks for what they describe.

## parallel-group-step-ends-its-batch (semantic)

A parallel group must never hang its batch: a change to the engine's groups keeps the loader's refusal of a child that chooses proposals or waits for a person (ADR 1752), and a child that ends the batch still ends the group and the batch, with a test that drives that shape.

Because: A batch that hangs on a group is never done, and nothing tells a person to act.
