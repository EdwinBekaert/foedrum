# 1526. The macOS resolver's socket and Seatbelt not listing a folder above the worktree are macOS's, and no test shows them

Date: 2026-12-07 · Status: Accepted · Amends [1499](1499-the-check-sandbox-s-real-sandbox-test-goes-and-its-unit-test-asserts-the-argument-behind-each-property.md) (what only a tool gives) and [0142](0142-a-macos-check-may-stat-the-folders-above-its-worktree-in-the-home-folder.md) (the evidence that a `PARENT_<n>` folder is not listed)

## Context
[ADR 1499](1499-the-check-sandbox-s-real-sandbox-test-goes-and-its-unit-test-asserts-the-argument-behind-each-property.md) deleted `test/integration/check-sandbox.test.ts`, which ran checks and setups in the real `sandbox-exec` on CI's macOS leg.
`test/unit/check-sandbox.test.ts` asserts the profile `seatbeltProfile` writes, and ADR 1499 lists apart what only a tool gives.
Two macOS facts lost their only proof with that file, and neither is said plainly there:

- **The resolver's socket.** A setup's profile denies every Unix socket but `(path-literal "/private/var/run/mDNSResponder")` ([ADR 0158](0158-a-repository-s-setup-runs-in-the-check-sandbox-with-the-network-kept.md)).
  The unit test shows that Foedrum writes this path; only the deleted test showed that it is the socket macOS's resolver uses, at its real path, which is what Seatbelt matches.
  ADR 1499 does not name it.
- **Listing a folder above the worktree.** A check may stat each folder from the home folder down to its worktree and repository, through `(allow file-read-metadata (literal (param "PARENT_<n>")))`, but not list it (ADR 0142).
  The only written source ADR 0142 cites, Trail of Bits' Seatbelt guide, says `file-read-metadata` covers `readdir`.
  The one evidence that a `literal` does not was the deleted test: `ls -A <home>` on CI's macOS leg did not list a planted file.

## Decision
- **Both facts are macOS's, not Foedrum's, and no test shows either.**
  Foedrum's part is asserted in the unit test: the socket's path in a setup's profile, and the `PARENT_<n>` rule's `file-read-metadata` verb and `literal` form, never `subpath`.
  That macOS's resolver answers on that socket, and that Seatbelt refuses `readdir` on a folder matched only by that rule, are what the operating system does with them.
- **If the socket stops holding** (macOS's resolver moves to another socket, or Seatbelt matches it under another path), a setup on macOS reaches the network by address but cannot look up a name: its line fails as it would offline, such as `npm ci` failing to reach the registry, while the same line outside the sandbox works.
  Checks are not affected, since a check has no network.
- **If the listing stops holding** (Seatbelt lets a `file-read-metadata` literal list its folder), a check whose worktree is in the home folder, as under the default work root, can read the names of the files and folders in the home folder and in each folder down to its worktree and repository.
  It still cannot read their contents, since `file-read*` in the home folder stays denied outside the worktree and its repository.
  Nothing fails, so a person sees it only by running `ls -A ~` as a check's line on macOS.
- The maintainer accepted the listing risk on 2026-12-06: Foedrum has no macOS user yet.
- The macOS profile's page, `docs/design/checks/sandbox.md`, says both, and names the listing risk.

## Consequences
- ADR 1499's list of what only a tool gives holds the resolver's socket too, and its Seatbelt item reads as unproven since the deleted test, not as seen.
- ADR 0142's sentence that the integration test checks the home folder can't be listed no longer holds; that test's last run on CI's macOS leg, before ADR 1499 deleted it, is the last evidence.
- A macOS version that changes either is not seen by CI.
- Existing Brewery: nothing by hand: no Brewery file, setting or behaviour changes.

## Alternatives considered
- **Bring back a macOS test that runs `sandbox-exec` for these two facts:** it would test what macOS does, not a line of Foedrum's, which ADR 1499 moved out of the suite.
