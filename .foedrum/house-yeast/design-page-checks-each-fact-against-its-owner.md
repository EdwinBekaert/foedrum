---
{
  "id": "design-page-checks-each-fact-against-its-owner",
  "scope": {
    "globs": [
      "docs/design/**"
    ],
    "lens": "design-conformance"
  },
  "kind": "semantic",
  "source": "https://github.com/EdwinBekaert/foedrum/pull/433 finding correctness 1, https://github.com/EdwinBekaert/foedrum/pull/479 finding 7",
  "because": "A restated fact that drops a condition tells the reader something its owner never decided.",
  "created": "2026-10-24",
  "status": "retired"
}
---
A design page that restates a fact another page or ADR owns (what the state branch holds, what a retry does on its fallback paths, which marks before a name still declare a test) states it as that owner does, with each of its conditions, and links the owner.
