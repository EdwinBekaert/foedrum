---
{
  "id": "scratch-files-in-the-checkout-tmp",
  "scope": {
    "lens": "design-conformance"
  },
  "kind": "semantic",
  "source": "CLAUDE.md Temporary files",
  "because": "A scratch file elsewhere is left on the person's machine or ends up in a commit.",
  "created": "2026-11-19",
  "status": "active"
}
---
A scratch file, capture or script a change needs while it works goes in `.foedrum/tmp/` inside the checkout, never the system temp folder, a home folder or the repository's tracked tree.
