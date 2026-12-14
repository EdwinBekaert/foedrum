# 0557. The openPullRequest push's real-git tests go, but the planted-clone ones

Date: 2026-12-05 · Status: Accepted · Amends [0071](0071-the-openpullrequest-action-two-effects-of-the-batch.md) (the push through `openDriver` is shown on fakes, and git's answers to it on recordings, not by `test/integration/pull-request-push.test.ts`) and [0090](0090-the-push-fetches-the-base-in-a-git-directory-of-its-own.md) (no test fetches the base twice at once, or next to what a killed fetch left, with real git) · Amended by [1456](1456-the-attempt-worktree-clone-and-changed-path-real-git-tests-go-and-they-are-tested-on-recorded-git-output.md) and [1629](1629-the-proofs-that-a-brewer-s-planted-git-settings-have-no-effect-run-on-the-options-foedrum-hands-git.md)

## Context
Two integration files tested the openPullRequest push with real git, 22 tests in all, 27 cases with their loops:
`test/integration/branch-push-refusal.test.ts` showed the lines git prints for a push the remote refuses ([ADR 0507](0507-a-first-push-over-an-ended-batch-s-bottle-branch-goes-by-lease-and-a-branch-another-holds-or-a-refusal-stops-the-batch.md));
`test/integration/pull-request-push.test.ts` brewed a batch through `openDriver` with real git to a bare origin: the push and the pull request, the sensitive files, what to look at, the change's size, the bottle branch of an ended batch, the base as the remote has it, and the secret scan before the push ([ADR 0079](0079-the-push-scans-the-batch-s-commits-for-secrets.md), [ADR 0418](0418-a-refused-push-waits-as-push-refused-with-each-finding-s-line-and-takes-stop.md), [ADR 0420](0420-foedrum-answer-allow-lets-a-refused-push-of-one-exact-commit-go-with-who-and-why.md)).
Eleven of its cases plant something in the clone a brewer could have changed: a replace ref, a graft, a shallow file, a textconv, a mailmap, `diff.interHunkContext`, `color.ui`, `i18n.logOutputEncoding`, and a `url.<nowhere>.insteadOf` of the origin, directly and through an `include.path`.
ADR 0071 names `pull-request-push.test.ts` for the push through `openDriver` and real git, and a bottle branch at another commit never forced; ADR 0090 names it for the base fetch into a blobless bare clone, next to what a killed fetch left, and for the planted `insteadOf`.
#1419 aims at no test starting an external tool, a shell over a tool tested on the commands it builds and on the tool's answers recorded once, as [ADR 0554](0554-base-merge-test-ts-goes-and-the-merge-is-tested-on-the-fakes-and-recorded-git-output.md) and [ADR 0556](0556-the-tests-guard-s-real-git-tests-go-and-it-is-tested-on-recorded-git-output.md) did.

## Decision
- **The push's tests on git's own output read git's answers recorded once** in `test/fixtures/git/push/`, one file per repository: the commits it made, and every command `openBranchPush` sent in the clone with its input, git's exit code, stdout and stderr. The README there names the repositories, the commands, git 2.56.0 and the fixed dates, and says how to record again; the recording's folder is written as `/work`, and the token the scans find as `<token>`, which the helper puts back at run time.
- `test/helpers/recorded-push-git.ts` opens `openBranchPush` on a git that answers each call from a recording, by its arguments and input, and fails, as git does on a bad revision, a call the recording holds no answer to. `test/unit/branch-push-recorded-git.test.ts` holds on it the refused pushes and the lease, the files and lines a change touches with a renamed file of a space and an accent and a binary file, a manifest read at both ends, and the scan's findings in an author, an encoding header, on line 15 past the unchanged part of a file, in a binary file and in what only a merge adds.
- `test/unit/pull-request-push-driver.test.ts` brews through `openDriver` on fake worktrees and `fakeBranchPush`: the scan, the push to the bottle branch alone and the pull request; a bottle branch an open pull request holds; a plan the base already holds; a refused push Stuck as `push_refused` with its lines; and the push a person allowed.
- The other moved checks are already held by unit tests, or by `clone-git.test.ts` (the pull request lists each check with where it is held), among them the bottle branch of an ended batch pushed over by lease (`test/unit/pull-request-actions.test.ts`) and the base fetched into a git directory of its own, with a partial clone's filter, into the clone's objects (`test/unit/branch-push-git.test.ts`).
- `branch-push-refusal.test.ts` is deleted. `pull-request-push.test.ts` keeps only the eleven planted-clone cases, for a later piece of #1419.

## Consequences
- Sixteen cases that started git go; the planted-clone tests still start it until their own change.
- `test/integration/clone-git.test.ts` still pushes, and fetches the base into a managed repository's blobless clone, with real git ([ADR 0137](0137-the-push-its-lookup-and-the-worktree-fetch-run-in-the-clone-again.md)). No test fetches the base twice at once, or next to what a killed fetch left, with real git: the unit tests check that each fetch gets a git directory of its own and that it is removed after, which is Foedrum's part.
- When git changes the output of the push's commands, the recordings are redone by hand, as ADR 0554 says of its own.

## Existing Brewery
Nothing by hand: no Brewery file, setting or behaviour changes.

## Alternatives considered
- **Run `pullRequestActions` itself on the recorded git:** its `baseTip` fetches into a git directory under a random name and its readers ask the code host; the actions are tested on `fakeBranchPush` already, and the recordings hold what only git can say.
- **Move the planted-clone tests in this change too:** they show that git reads commits as they are whatever the clone holds, which a recording of a clean clone cannot; #1419 takes them up on their own.
