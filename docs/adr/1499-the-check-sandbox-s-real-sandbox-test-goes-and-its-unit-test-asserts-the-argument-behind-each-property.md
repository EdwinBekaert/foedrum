# 1499. The check sandbox's real-sandbox test goes, and its unit test asserts the argument behind each property

Date: 2026-12-06 · Status: Accepted · Amends [0076](0076-check-steps-run-in-an-os-sandbox-with-no-network.md) (the integration test against the real bwrap and sandbox-exec), [0142](0142-a-macos-check-may-stat-the-folders-above-its-worktree-in-the-home-folder.md) (that test's check that the home folder stays unreadable and unlisted under the `PARENT_<n>` rule), [0158](0158-a-repository-s-setup-runs-in-the-check-sandbox-with-the-network-kept.md) (that test's setup suite), [0218](0218-a-linux-setup-gets-a-network-namespace-of-its-own-through-a-user-mode-network-stack.md) (its setup cases on CI's ubuntu leg, and slirp4netns installed there), [0277](0277-slirp4netns-runs-under-its-seccomp-filter.md) (its run against the real slirp4netns with the filter) and [0400](0400-pasta-comes-first-for-a-setup-where-its-resolver-works-and-slirp4netns-s-gap-is-recorded.md) (its reading of each stack's mount namespace, and passt installed on CI) · Amended by [1526](1526-the-macos-resolver-s-socket-and-seatbelt-not-listing-a-folder-above-the-worktree-are-macos-s-and-no-test-shows-them.md)

## Context
`test/integration/check-sandbox.test.ts` started checks and setups in the real sandbox: bwrap with pasta or slirp4netns on Linux, sandbox-exec on macOS, skipped where the tools were missing and, on CI's ubuntu leg, failing instead when a stack was.
Its 18 tests checked what a line could do there: write outside its worktree, read or list the home folder, see `/run`, reach the host's 127.0.0.1, its abstract Unix sockets or a Unix socket outside the worktree, reach a server through the stack, read the stack's resolver and resolve a name, and in which mount namespace each stack ran.
#1419 aims at no test starting an external tool.
`test/unit/check-sandbox.test.ts` already asserts, through a fake process runner, the arguments and the profile `src/platform/check-sandbox.ts` builds for each of those, but two: that a setup's bwrap arguments are the same whichever stack joins its namespace, and that a setup under Seatbelt gets the check's paths as its profile's parameters.

## Decision
- **Each property of the real-sandbox test is held by the line of Foedrum's that gives it, asserted in the unit test.**
  A `--bind` of the worktree over `--ro-bind / /`, `--tmpfs` over the home folder and `/run`, `--unshare-net`, the setup's `--ro-bind-data` of the resolver's file, the stacks' options, and the Seatbelt profile's `deny` and `allow` rules with their parameters.
  The two missing assertions are added as regression tests, since their lines exist.
  The pull request lists each test of the file with the line and the unit test that holds it.
- **What only a tool gives is the tool's, and no test of Foedrum's holds it:** that bwrap, sandbox-exec, pasta and slirp4netns do what their arguments say; that pasta detaches into a mount namespace of its own on an empty root, and that slirp4netns stays in the user's; that the stack answers the namespace's 10.0.2.3 with the host's resolver; and that Seatbelt lets a check stat a `PARENT_<n>` folder under `(allow file-read-metadata (literal …))` without listing it, as ADR 0142 saw on CI's macOS leg.
  Foedrum's part of each is asserted: the arguments, the rule's `literal` form (never `subpath`), and `setupStack`'s choice of pasta first where its resolver works.
- `test/integration/check-sandbox.test.ts` is deleted, and with it `test/helpers/resolver.ts` and its unit test, which decided only when that file sent a name query.
- CI's ubuntu leg installs bubblewrap only, for the demo's checks; slirp4netns and passt were there for the deleted file.

## Consequences
- No test of the check sandbox's own starts bwrap, sandbox-exec or a network stack; the check sandbox is tested on its arguments and profile, and the demo's checks still run in bwrap or sandbox-exec end to end.
- A version of a tool that stops honouring an argument is no longer seen by CI; `foedrum doctor` still names bwrap and the setup's stack and whether it is isolated, and a check or a setup that cannot get its sandbox is unstarted, never run without it.
- What the sandbox looks like to a line on a real machine is no longer a test's: the arguments' order and each path are, as before, the unit test's.
- CI's integration suite loses a file that ran on Linux and macOS only (its times are in the pull request), and the unit suite gains two tests of a few milliseconds.

## Existing Brewery
Nothing by hand: no Brewery file, setting or behaviour changes.

## Alternatives considered
- **Keep the file for the mount-namespace tests only:** they check what pasta and slirp4netns do, not a line of Foedrum's, and need both stacks installed on CI.
- **Record what a line saw in the real sandbox and replay it:** a replay would show the recording, not the sandbox; the arguments are what Foedrum controls, and they are asserted already.
