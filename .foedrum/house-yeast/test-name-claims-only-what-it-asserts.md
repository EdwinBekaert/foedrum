---
{
  "id": "test-name-claims-only-what-it-asserts",
  "scope": {
    "globs": [
      "test/**/*.test.ts"
    ],
    "lens": "test-design"
  },
  "kind": "semantic",
  "source": "https://github.com/EdwinBekaert/foedrum/pull/775 test-design finding 3 (round 2), https://github.com/EdwinBekaert/foedrum/pull/1275 finding 8",
  "because": "A name that claims more than the assertions check makes readers trust a case no test holds.",
  "created": "2026-11-29",
  "status": "active"
}
---
A test's name says only what its assertions check: when it names one way of counting or choosing over another (over the batch's life, per pass), its fixture is one where the other way gives a different answer, so a mutant to the other way fails it.
