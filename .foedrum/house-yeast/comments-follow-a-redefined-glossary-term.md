---
{
  "id": "comments-follow-a-redefined-glossary-term",
  "scope": {
    "lens": "design-conformance"
  },
  "kind": "semantic",
  "source": "https://github.com/EdwinBekaert/foedrum/pull/409 finding 23, https://github.com/EdwinBekaert/foedrum/pull/1003 finding 2 (design-conformance)",
  "because": "A reader of the source takes a term's meaning from the comments there, not from the design pages.",
  "created": "2026-11-11",
  "status": "retired"
}
---
A change that redefines a glossary term also rewrites the code comments and schema docs that use the old meaning, not only the design pages, since a reader of the source takes the term from there; the reworded comment replaces the old meaning, never adds to it.
