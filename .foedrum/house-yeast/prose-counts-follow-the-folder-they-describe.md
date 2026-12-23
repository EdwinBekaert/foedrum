---
{
  "id": "prose-counts-follow-the-folder-they-describe",
  "scope": {
    "globs": [
      "defaults/lenses/**",
      "test/**",
      "docs/**",
      ".claude/**"
    ]
  },
  "kind": "semantic",
  "source": "https://github.com/EdwinBekaert/foedrum/pull/446 finding 1, https://github.com/EdwinBekaert/foedrum/pull/460 finding 1",
  "because": "The glob already reads the new file, so a count or list left as it was is wrong from that change on.",
  "created": "2026-10-24",
  "status": "active"
}
---
A change that adds a file to a folder other code or a skill reads by glob (defaults/lenses/diff/) updates every prose count and list of that folder's files (such as how many default lenses there are), in skills, agent descriptions and test comments too, since the glob already reads the new file.
