# 1595. The read guard's hook command, links and short names are tested in process

Date: 2026-12-07 · Status: Accepted · Amends [0049](0049-reviewers-read-only-inside-the-checkout.md) (the integration tests its Consequences name, and the `--safe-mode` finding they verified), [0057](0057-real-claude-tests-are-opt-in-and-claude-proofs-leave-the-suite.md) (the read guard script keeping its tests with the hook command run through bash, real links and short names, and the one read-guard test against `claude` that stays, opt-in) and [0399](0399-ci-runs-the-tests-against-the-installed-claude-with-a-claude-pinned-in-a-lockfile-of-its-own.md) (the tests of `read-guard.test.ts` that need no `claude` running a second time in the real-claude job, and the `check` job turning short names on for its short-name tests) · Amended by [1644](1644-the-serve-end-to-end-test-runs-on-the-fakes-and-no-test-starts-the-real-gh.md)

## Context
`test/integration/read-guard.test.ts` tested the read guard, the hook that keeps the read-only agents inside their checkout (ADR 0049), with real processes and a real file system.
Six tests ran the hook command from `.claude/agents/taster.md` through bash: a read inside let through silently, a read outside blocked with one line, the fail-closed exit 2 when the project has no `scripts/read-guard.ts`, a junction or link leading out, and on Windows a short name leading out and a short name of a folder inside, each short name found through PowerShell.
A seventh, opt-in with `FOEDRUM_REAL_CLAUDE=1` (ADR 0057), ran the guard as a hook in the installed `claude` and checked that the model got its message back.
#1419 aims at no test starting a tool.
The guard's decisions already run in process: `readGuard` takes its checkout, platform, home folder and resolver as `GuardDeps`, and `test/unit/read-guard.test.ts` holds a read inside, a read outside with its one line, a link leading out, another drive, and the hook block every read-only agent's frontmatter carries, the fail-closed `|| { …; exit 2; }` included, as text.
`test/unit/real-path.test.ts` resolves real links and junctions made with `node:fs`.

## Decision
- **What no unit test held runs through `readGuard`'s injected resolver.** `test/unit/read-guard.test.ts` adds, on Windows paths: a junction inside that leads out on the same drive, a short name that leads outside, both named with where they resolve to, and a short name of a folder inside, let through after the resolver was asked for it.
- **The script's entry runs in process too.** `scripts/read-guard.ts` exports `runReadGuardWhenMain`, the shape of the push gate's `runHookWhenMain` (ADR 1555): given whether it runs as the hook, its input, a machine (`readGuardMachine`: the environment, the platform, and the home folder and resolver loaded lazily) and where to write stderr and the exit code, it builds the guard's dependencies with the checkout from `CLAUDE_PROJECT_DIR`. The module's bottom is one call of it, and it keeps no static imports. `test/unit/read-guard.test.ts` runs it on a machine of the test's own (a read inside exits 0 and writes nothing, one outside exits 2 with one line, no `CLAUDE_PROJECT_DIR` exits 2), and `readGuardMachine`'s resolver on a real link made with `node:fs`, so an entry that took the checkout from elsewhere, resolved nothing or always exited 0 fails a test.
- **The hook line stays pinned as text.** The read-only agents' frontmatter test compares each hook block with one written out in the test, as `test/unit/precheck.test.ts` does for the push gate's line ([ADR 1555](1555-the-npm-audit-deps-sync-and-push-gate-real-process-tests-go-and-they-are-tested-on-recorded-answers.md)).
- `test/integration/read-guard.test.ts` is deleted.
  So is the `check` job's step that turned short names on for the Windows checkout drive (`fsutil 8dot3name set`, ADR 0399): no test makes or reads a real short name any more.
  `test/integration/fake-messages-api.ts` stays: the other real-claude tests import it.
  The pull request lists each assertion of the deleted file with the test that holds it, or says it is not run any more.

## Consequences
- No longer run anywhere, as only the operating system shows them:
  - a real Windows short name resolving to its long name, which needs PowerShell to find;
  - bash running the hook line: node exiting 0 or 2 through it, and the fail-closed branch turning a missing script into exit 2 with its message;
  - the module's one call of its entry with `import.meta.main`, its standard input, `process.stderr` and `process` itself;
  - `claude` running the guard as a hook and handing its message to the model.

  The resolver's reading of real links, junctions, `..` and the case on the disk stays `test/unit/real-path.test.ts`'s, and what the guard decides on each path `test/unit/read-guard.test.ts`'s.
  A Claude Code version that stopped running hooks, or ran them so that a block no longer reached the model, would fail open: the read-only agents' sessions would show nothing, and no test catches it; a check on a new Claude Code version is later work under #1419. Only a failure that fails closed, a hook that cannot run, shows there, as every `Read`, `Grep` and `Glob` blocked.
- ADR 0049's finding that `--safe-mode` turns off the hooks of a `--settings` file stays on record as what `claude` 2.1.301 did; no test checks it again.
- CI's integration suite loses a file of about 0.3 s on Linux and macOS and 5.5 s on Windows, where the short names ran, and the real-claude job a test of about 0.6 s on macOS; the unit suite gains tests of a few milliseconds each, and one real link made with `node:fs`.

## Existing Brewery
Nothing by hand: no Brewery file, setting or behaviour changes.

## Alternatives considered
- **Keep the short-name tests on Windows only:** they start PowerShell to find a short name and bash to run the hook, which #1419 removes; what the guard does with a short name is the resolver's answer, which the fake gives.
- **Record a short name's resolution once as a fixture:** a short name depends on the folder and the volume's settings, so a recording would hold one machine's answer and test nothing of Foedrum's.
