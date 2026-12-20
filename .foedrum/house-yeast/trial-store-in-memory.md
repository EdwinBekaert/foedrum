---
{
  "id": "trial-store-in-memory",
  "scope": {
    "globs": [
      "test/chaos/**/*.ts",
      "test/property/**/*.ts",
      "test/helpers/chaos*.ts"
    ],
    "lens": "test-design"
  },
  "kind": "semantic",
  "source": "#1357 on 2026-12-03: chaos trials opened and migrated an SQLite store on disk in a folder of their own, 10.5 to 14.2 ms an open against 2.9 to 4.2 ms in memory, and the store was 41 % of the shrink tests' self time",
  "because": "A store on disk makes each trial several times slower to open, and the trials open many.",
  "created": "2026-12-03",
  "status": "active"
}
---
A chaos or property trial plays on an event store in memory (`':memory:'`), with no folder made or removed per trial, unless what it tests is the store's file itself: a store closed and opened again from its file, as a restarted process does.
