---
{
  "id": "short-version-keeps-the-owners-conditions",
  "scope": {
    "language": "markdown"
  },
  "kind": "semantic",
  "source": "https://github.com/EdwinBekaert/foedrum/pull/397 findings 3-4 (design-conformance) and round 2 finding 1 (correctness), https://github.com/EdwinBekaert/foedrum/pull/1042 finding 4",
  "because": "A reader acts on the short version, so a dropped exception or bound becomes a wrong action.",
  "created": "2026-11-13",
  "status": "retired"
}
---
A short version of a fact another file owns (CLAUDE.md, an ADR) keeps every exception, bound and reason the owner states (which files an exemption covers, every exempt kind of change), or leaves that part out and links the owner.
