---
{
  "id": "claude-md-follows-the-design-it-summarises",
  "scope": {
    "globs": [
      "CLAUDE.md",
      ".claude/rules/*.md",
      "src/**"
    ]
  },
  "kind": "semantic",
  "source": "https://github.com/EdwinBekaert/foedrum/pull/422 finding design-conformance 1, https://github.com/EdwinBekaert/foedrum/pull/499 finding 2 (design-conformance)",
  "because": "Sessions work from CLAUDE.md's summary, so a line left behind steers them by the old design.",
  "created": "2026-10-25",
  "status": "retired"
}
---
A change that alters a design CLAUDE.md summarises (where a process runs, which sandbox holds it, the flags of a command it lists) updates that line of CLAUDE.md, or of the `.claude/rules/` file it moved to (the commands are in `.claude/rules/cli.md`), in the same change, not only the design page.
