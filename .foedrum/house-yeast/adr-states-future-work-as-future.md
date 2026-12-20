---
{
  "id": "adr-states-future-work-as-future",
  "scope": {
    "globs": [
      "docs/**/*.md",
      "defaults/brewers/*.md"
    ],
    "lens": "design-conformance"
  },
  "kind": "semantic",
  "source": "https://github.com/EdwinBekaert/foedrum/pull/416 finding design-conformance-2 1, https://github.com/EdwinBekaert/foedrum/pull/806 finding design-conformance 1",
  "because": "A reader must never expect what the code does not do yet.",
  "created": "2026-11-03",
  "status": "active"
}
---
An ADR, design page or prompt names behaviour of an open issue as future work (when #<n> comes, it will…), never in the present tense, and says when a function it names has no caller yet, so a reader never expects what the code does not do yet.
