---
{
  "id": "string-paths",
  "scope": { "globs": ["src/**"] },
  "kind": "structural",
  "source": "https://github.com/acme/foedrum/pull/80#discussion_r4",
  "because": "A path built by hand breaks on another platform.",
  "created": "2026-10-12",
  "status": "retired"
}
---
Build paths with `node:path`, never with strings.
