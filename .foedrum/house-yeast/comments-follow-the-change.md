---
{
  "id": "comments-follow-the-change",
  "scope": {
    "globs": [
      "**/*"
    ]
  },
  "kind": "semantic",
  "source": "combine of comments-count-what-the-change-runs, comments-follow-a-redefined-glossary-term",
  "because": "A reader of the source takes counts and terms from comments, so one left behind misleads.",
  "created": "2026-12-27",
  "status": "active"
}
---
A change that alters what a run does or redefines a glossary term rewrites, in the same change, every comment and schema doc with the old count, name or meaning, found by searching for the old words; the new wording replaces the old and never adds to it.
