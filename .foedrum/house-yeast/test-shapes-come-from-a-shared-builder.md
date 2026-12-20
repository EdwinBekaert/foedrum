---
{
  "id": "test-shapes-come-from-a-shared-builder",
  "scope": {
    "globs": [
      "test/**/*.ts"
    ],
    "lens": "test-design"
  },
  "kind": "semantic",
  "source": "https://github.com/EdwinBekaert/foedrum/issues/1249 (635 hand-written step events in 124 test files, 88 files with a private builder; Brewery #45 cancelled after two Gauger sessions ran out of turns updating them), decided by the maintainer 2026-11-28",
  "because": "With private copies of a shape, one change to it means editing many test files by hand.",
  "created": "2026-11-28",
  "status": "active"
}
---
When a test writes out a shape the code defines (an event, a recipe step, a Brewery configuration, an out doc), it builds it with a builder in `test/helpers/`, adding one there if none exists, as soon as a second test file needs the same shape. A builder takes defaults the schema accepts and only the fields the test cares about. A test never keeps a private copy of a builder in its own file.
