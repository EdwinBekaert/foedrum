---
{
  "id": "comments-count-what-the-change-runs",
  "scope": {
    "language": "typescript"
  },
  "kind": "semantic",
  "source": "https://github.com/EdwinBekaert/foedrum/pull/495 finding design-conformance 2, https://github.com/EdwinBekaert/foedrum/pull/497 finding design-conformance 2",
  "because": "A count or a name left behind by a change to the run tells the next reader about a run that no longer happens.",
  "created": "2026-10-25",
  "status": "retired"
}
---
A comment that counts or names what a run does (its attempts, its recipe) is reworded in the change that alters the run, in every file that repeats the count, found by searching for the old words; the new wording replaces the old, never adds to it.
