# 1618. The claude runner's real-claude tests run on the fakes

Date: 2026-12-07 · Status: Accepted · Amends [0042](0042-the-claude-command-line-and-stream-contract.md) (the contract test against the real CLI that a deny rule in the runner's settings file takes effect), [0046](0046-only-the-runners-settings-the-init-check-and-a-line-by-line-stream.md) (the init check run against claude's own init), [0047](0047-the-claude-brewer-runner-its-stream-endings-and-progress.md) (the runner tested end to end against the installed `claude` in `test/integration/claude-runner.test.ts`), [0057](0057-real-claude-tests-are-opt-in-and-claude-proofs-leave-the-suite.md) (the runner test and the runner settings tests that stay opt-in), [0062](0062-brewers-never-allow-git-with-no-fixed-subcommand.md) (the pushes verified against `claude` in `test/integration/claude-runner-settings.test.ts`), [0093](0093-brewers-file-tool-rules-are-read-and-edit-rules-scoped-to-the-worktree.md) (the file rules tested against the installed `claude` in `test/integration/file-rules.test.ts`), [0087](0087-sandboxed-commands-go-through-the-allow-rules-and-never-see-credentials.md) (the opt-in runner settings tests that showed a permissions-only settings file loads), [0381](0381-a-brewer-that-writes-code-runs-the-quick-checks-before-its-end-and-is-sent-back-once.md) (the send-back tested against `claude` in `test/integration/claude-runner-send-back.test.ts`), [0551](0551-nip-test-ts-goes-and-the-demo-is-the-end-to-end-proof.md) (the real-claude files that still ran a brewer prompt and a denied push), [1583](1583-the-one-step-brew-through-the-attempt-plans-runs-on-the-fakes.md) (the resumed session it says still runs in `test/integration/claude-runner-send-back.test.ts`) and [1614](1614-the-lockfile-refresh-runs-on-the-fakes-and-git-s-recorded-answers.md) (the resumed session that still ran in `test/integration/claude-runner-send-back.test.ts`) · Amended by [1644](1644-the-serve-end-to-end-test-runs-on-the-fakes-and-no-test-starts-the-real-gh.md) and [1669](1669-no-test-opts-in-to-the-real-claude-and-ci-installs-none.md)

## Context
Four integration files ran the installed `claude` against the fake Messages API (`test/integration/fake-messages-api.ts`), only with `FOEDRUM_REAL_CLAUDE=1` (ADR 0057), so only in CI's real-claude job.
`claude-runner.test.ts` ran one attempt that writes its out doc, and one stopped at `maxDenials`.
`claude-runner-send-back.test.ts` ran a brewer sent back once by a failing check, and read the resumed session's next model call.
`claude-runner-settings.test.ts` ran the settings file `writeAttemptSettings` writes: claude's init against `checkInit`, a deny rule applied, and four spellings of `git push` denied to a brewer allowed `git status *` and `git commit *`, with `git status` as the control, in Bash and, on Windows, PowerShell.
`file-rules.test.ts` ran the file rules `attemptSettings` writes for bare `Read`, `Edit` and `Write`: allowed inside the worktree, denied outside it, through `..` and through a junction or link.
#1419 aims at no test starting a tool; these started claude.

Nearly every assertion of Foedrum's code in them was a unit test's already, on the fake stream process and the claude streams recorded in `test/fixtures/claude-stream/`: the command line, the settings file and the prompt the runner hands claude (`test/unit/claude-runner.test.ts`, `claude-command.test.ts`), how an attempt ends, with its session, usage and denials (`claude-runner.test.ts`), the send-back by `--resume` with the failure on stdin (`claude-runner-send-back.test.ts`), the init check on the recorded inits (`claude-init.test.ts`), and the rules the settings hold, git with no fixed subcommand refused and bare file tools scoped as `Read(./**)` and `Edit(./**)` (`attempt-settings.test.ts`).
One was not: that the runner reports progress from the moment an attempt starts, before its plan is ready.

## Decision
- **The four files are deleted.** The pull request lists each of their assertions with the unit test that holds it, or says it is not run any more.
- **What no unit test held is added there.** `test/unit/claude-runner.test.ts` checks that an attempt whose plan is not ready yet reports progress as of its start, starts no claude, and reports nothing once it ended; it passes on `main`, a regression test.
- **claude's own behaviour is not tested.** How claude applies a deny rule or a file rule, matches a `git push` spelt with options before it, follows `..` or a junction, sets up its init from `--tools`, and holds the conversation in a resumed session is claude's, which Foedrum does not test (ADR 0057).
  The rules Foedrum writes for it stay unit-tested; what claude did with them is on record in the streams `test/fixtures/claude-stream/` holds, where `permission-denials.jsonl` shows a scoped deny rule and a tool outside the allowlist denied and `resumed.jsonl` a session resumed.
- `test/integration/fake-messages-api.ts` stays: the real-claude case of `test/integration/serve.test.ts` imports it.

## Consequences
- No longer run anywhere: the installed `claude` running an attempt of the real runner, its send-back, the settings file and the file rules the runner writes.
  ADR 0042's contract test that a deny rule of the settings file takes effect, the init check against claude's own init of ADR 0046, ADR 0062's "Verified, not assumed" and ADR 0093's test against the installed `claude` no longer run; what they showed stays on record there.
  ADR 0087's note that the runner settings tests show a permissions-only settings file still loads no longer holds: no test shows it now, and the settings schema is what keeps the file valid.
  ADR 0551's, ADR 1583's and ADR 1614's sentences that a brewer prompt, a denied push and a resumed session still run against the real `claude` no longer hold: the one test against the real `claude` left is serve's, in `test/integration/serve.test.ts`.
- A `claude` that applied the same rules differently would no longer fail a test.
  `docs/trust-boundaries.md`'s row for a brewer reaching outside its worktree says so.
  Whether a new Claude Code version still works with Foedrum is left to a later validation of that version (#1419's plan review), as ADR 0551 already says of the sandbox.
- CI's real-claude job and `FOEDRUM_REAL_CLAUDE` stay for `serve.test.ts`; retiring them is a later piece.
- CI's real-claude job loses the four files' tests: at the base 16.1 s on macOS on a push to `main`, and 10.0 s on Linux and 43.7 s on Windows in the latest nightly run, though they ran beside `serve.test.ts`, so the job shortens by less; the unit suite gains one test of a fraction of a second.

## Existing Brewery
Nothing by hand: no Brewery file, setting or behaviour changes.

## Alternatives considered
- **Record claude's answers to the file rules and the pushes as new streams:** a recording shows what one `claude` version did with rules Foedrum wrote, not Foedrum's code; the rules themselves are already unit-tested, and the existing recordings already show claude applying a scoped deny rule.
- **Keep `file-rules.test.ts` for the junction case:** it tests claude's path resolution, not Foedrum's settings file, which holds `Read(./**)` and `Edit(./**)` whatever links the worktree has.
