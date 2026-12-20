---
{
  "id": "comment-cites-the-adr-that-decides",
  "scope": {
    "language": "typescript",
    "lens": "design-conformance"
  },
  "kind": "semantic",
  "source": "https://github.com/EdwinBekaert/foedrum/pull/676 finding 3, https://github.com/EdwinBekaert/foedrum/pull/1037 finding 1, https://github.com/EdwinBekaert/foedrum/pull/682 finding design-conformance 1, https://github.com/EdwinBekaert/foedrum/pull/948 finding 1 (design-conformance)",
  "because": "A citation of an issue or of a borrowed record sends the reader to a text that does not decide what the code does.",
  "created": "2026-11-13",
  "status": "retired"
}
---
A code comment that gives the reason for a design decision or a rule cites the ADR that decides it for this code: not the issue that asked for it, and not a record whose rule it only borrows.
