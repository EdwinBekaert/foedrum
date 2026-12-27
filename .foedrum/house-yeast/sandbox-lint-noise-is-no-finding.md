---
{
  "id": "sandbox-lint-noise-is-no-finding",
  "scope": {
    "globs": [
      "**/*"
    ]
  },
  "kind": "semantic",
  "source": "learning list 619-1 653-1 620-1 foedrum-2339 foedrum-2341",
  "because": "The sandbox protects these files, so the errors show in every batch and say nothing about the code.",
  "created": "2026-12-27",
  "status": "active"
}
---
Permission or read-only errors the lint run prints for the sandbox's placeholder files (untracked agent configuration files the change does not touch) are not findings: do not chase or hand them over, and judge the run by its other errors.
