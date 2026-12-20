---
{
  "id": "outgoing-text-passes-without-secrets",
  "scope": {
    "globs": [
      "src/**/*.ts"
    ],
    "lens": "security"
  },
  "kind": "semantic",
  "source": "https://github.com/EdwinBekaert/foedrum/pull/1745",
  "because": "A secret posted to GitHub can be read and copied before anyone takes it down.",
  "created": "2026-12-14",
  "status": "active"
}
---
Model or person text on its way to GitHub (a pull request body, a comment, a title) goes through `withoutSecrets` (`src/checks/gravity.ts`) before it is posted, and a text built without it is a finding.
