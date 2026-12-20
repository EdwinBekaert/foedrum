---
{
  "id": "loop-drives-only-tests-of-the-loop",
  "scope": {
    "globs": [
      "test/unit/**/*.ts"
    ],
    "lens": "test-design"
  },
  "kind": "semantic",
  "source": "#1356 on 2026-12-03: 36 unit test files drive the whole serve or brew loop for each test, 825 s wall and 249 s CPU of a full run (Brewery #91), the due effects and the status comment worked out again on every pass",
  "because": "The loop works out every due effect and the status comment again on each pass, which makes a test of one decision slow.",
  "created": "2026-12-03",
  "status": "active"
}
---
A unit test drives the serve or brew loop (`serveFixture`, `brewFixture`, `runServe`, `runBrew`) only when its subject is the loop itself: the wiring, the order of what the loop does, or what it does across passes. A test of one rendering or one decision calls the function that makes it, with the state it needs.
