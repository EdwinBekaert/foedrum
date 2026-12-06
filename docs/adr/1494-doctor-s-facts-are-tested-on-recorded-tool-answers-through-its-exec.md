# 1494. doctor's facts are tested on recorded tool answers through its exec, with no stub tools

Date: 2026-12-06 · Status: Accepted · Amends [0073](0073-github-only-through-gh-s-own-login.md) (the integration tests that run doctor through the real runner), [0075](0075-only-a-lower-bound-reads-the-wall-clock-and-doctor-runs-against-stub-tools.md) (doctor's integration tests against stub tools and the real git, and `hangGuardTimers` for their probes), [0082](0082-brewers-never-allow-gh.md) (the report against stub tools in `test/integration/doctor.test.ts`) and [0414](0414-attempt-settings-name-no-login-places-the-agent-s-sandbox-hides-the-person-s-logins.md) (`test/integration/doctor.test.ts` holding the report's lines)

## Context
`test/integration/doctor.test.ts` ran `foedrum doctor`'s real shell with stub programs on a `PATH` of their own (`test/integration/stub-tools.ts`, which wrote a `.cmd` or shell file per tool that started node on `test/fixtures/doctor/tool.ts`), and with the real git, as ADR 0075 decided.
Its three tests checked the whole report with every tool there, the report with npm, claude and bwrap missing, gh not logged in and no credential helper, and the advice when git's first helper is not gh's.
Each probe started node, or git, as a real process.
#1419 aims at no test starting an external tool, node as a tool included.
doctor already gathers its facts through an injected `exec` (`src/cli/doctor-facts.ts`), and most of what the file checked was held by unit tests already: what doctor makes of each answer in `test/unit/doctor.test.ts`, the calls it makes in `test/unit/doctor-facts.test.ts`, the wiring from a checkout in `test/unit/doctor-main.test.ts`, the report and its exit code in `test/unit/cli.test.ts`, the lookup through `PATH` in `test/unit/platform-executables.test.ts` and a `.cmd` file through cmd.exe in `test/unit/platform-processes.test.ts`.

## Decision
- **What only the file held runs through doctor's `exec` on the tools' recorded answers.**
  `test/fixtures/doctor/answers.json` holds what npm, git, gh and claude printed for their version commands on Windows, and git's `config --null --get-regexp ^credential\.` listing for three global configurations (gh's helper, `store` before gh's, no helper), recorded once by hand; bwrap's and socat's answers are the Linux captures the deleted file used. Each entry names its tool, version and platform, and the file says how to record them again.
  `test/unit/doctor-facts.test.ts` answers a fake `exec` from it: each tool's row has the version read from what the tool printed and its path, and doctor names the helper git listed first when it is not gh's, and says when git listed none.
  gh's login answer stays `test/helpers/canned-gh.ts`'s capture.
- `test/integration/doctor.test.ts`, `test/integration/stub-tools.ts` and `test/fixtures/doctor/tool.ts` are deleted, and with them `hangGuardTimers` (`test/helpers/load.ts`) and `MADE_UP_CONFIG` (`test/helpers/canned-gh.ts`), which only that file used.
  The pull request lists each check of the file with the unit test that holds it.

## Consequences
- No test of doctor starts a process; doctor's answers come from the recordings, and the report from the facts.
- No test reads a real git's credential listing any more: when git changes its output, a recording again by hand shows it, as for the other recorded git output ([0554](0554-base-merge-test-ts-goes-and-the-merge-is-tested-on-the-fakes-and-recorded-git-output.md)).
  Like `node --test`'s output under #1419, a check on a new tool version is later work.
- The whole report on each CI platform, built from the real `defaults/` folder, is no longer one test's: its lines are held one by one by the unit tests above and by `cli.test.ts`'s snapshot, on fixed facts.
- The stubs cost a node start per probe; CI's integration suite loses two suites that took about 0.5 s on macOS, 1.5 s on Linux and 3.1 s on Windows at the base, and the unit suite gains two tests of a few milliseconds.

## Existing Brewery
Nothing by hand: no Brewery file, setting or behaviour changes.

## Alternatives considered
- **Keep the stubs and drop only the real git:** each probe would still start node as a tool, which #1419 removes.
- **Run the whole report through `doctorHere` in a unit test, on the recordings:** its lines depend on the platform the test runs on and on the real `defaults/` folder, which other tests hold, so the test would copy doctor's own wording per platform to check nothing more.
