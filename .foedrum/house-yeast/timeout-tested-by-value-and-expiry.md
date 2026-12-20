---
{
  "id": "timeout-tested-by-value-and-expiry",
  "scope": {
    "globs": [
      "test/**/*.ts"
    ],
    "lens": "test-design"
  },
  "kind": "semantic",
  "source": "Brewery #84 (#1315) and #91 (#1335) on 2026-12-03: green failed twice in an hour on `stops the start after 150 s of another writer` (test/unit/state-branch-git.test.ts), which fakes its sleep but walks all 600 polls, each taking a real SQLite lock (131.6 s alone, 300 s under load, #1350); decided by the maintainer 2026-12-03",
  "because": "A test that waits or loops up to a limit is slow and fails under load.",
  "created": "2026-12-03",
  "status": "active"
}
---
A timeout, deadline, wait or retry limit is tested in two steps, never by waiting for it or looping up to it: one test pins the configured value (the constant, the option's default, the setting read from configuration), and another makes the time already up, through an injected clock, an injected sleep or a limit the test sets to its smallest value, and checks what the code does then. A test of the expiry runs at most a few iterations of any loop it ends, and no real timer or real lock runs once per iteration.
