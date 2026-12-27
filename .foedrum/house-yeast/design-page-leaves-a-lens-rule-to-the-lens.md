---
{
  "id": "design-page-leaves-a-lens-rule-to-the-lens",
  "scope": {
    "globs": [
      "docs/**/*.md"
    ]
  },
  "kind": "semantic",
  "source": "https://github.com/EdwinBekaert/foedrum/pull/446 finding 4, https://github.com/EdwinBekaert/foedrum/pull/515 finding 9 (design-conformance)",
  "because": "A second copy of a prompt's rules drifts from the prompt, which is what the brewer actually follows.",
  "created": "2026-10-25",
  "status": "retired"
}
---
A design page or ADR that names a lens or brewer prompt says what it is for and links it, and leaves the prompt's own rules (severities, what it reports) to the prompt file, or states them exactly as the prompt does.
