---
{
  "id": "a-new-adr-leaves-older-records-alone",
  "scope": {
    "lens": "design-conformance"
  },
  "kind": "semantic",
  "source": "https://github.com/EdwinBekaert/foedrum/pull/1167 (design-conformance finding: ADR 0174 edited), CLAUDE.md Git and pull requests",
  "because": "A merged ADR is the record of what was decided at that moment; editing it hides the history later ADRs build on.",
  "doNotApplyWhen": {
    "when": "the change is the index rebuild by scripts/adr-index.ts at a milestone's last call, which only writes the generated back links and the README table, never a record's decision text",
    "case": "that last call's index rebuild"
  },
  "created": "2026-11-19",
  "status": "active"
}
---
A decision record is never edited once merged: a change is a new ADR whose status line says what it amends or supersedes, and nothing else in `docs/adr/` changes, neither an older record's status line or text nor `docs/adr/README.md`'s table.
