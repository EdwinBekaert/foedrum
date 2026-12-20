---
paths:
  - "**/test/unit/**/*.ts"
---

<!-- Generated from .foedrum/house-yeast/ by npm run house-yeast:rules; do not edit. -->

# House yeast

Rules learned from reviews of Foedrum's own pull requests (ADR 0122), for the files this session reads or changes (ADR 0271). Follow them where your change meets them: /brew-review looks for what they describe.

## loop-drives-only-tests-of-the-loop (semantic)

A unit test drives the serve or brew loop (`serveFixture`, `brewFixture`, `runServe`, `runBrew`) only when its subject is the loop itself: the wiring, the order of what the loop does, or what it does across passes. A test of one rendering or one decision calls the function that makes it, with the state it needs.

Because: The loop works out every due effect and the status comment again on each pass, which makes a test of one decision slow.
