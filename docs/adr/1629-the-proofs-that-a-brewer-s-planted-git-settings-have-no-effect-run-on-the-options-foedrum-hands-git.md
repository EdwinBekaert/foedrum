# 1629. The proofs that a brewer's planted git settings have no effect run on the options Foedrum hands git

Date: 2026-12-07 · Status: Accepted · Amends [0079](0079-the-push-scans-the-batch-s-commits-for-secrets.md) (the integration test that plants a replace ref, a graft, a shallow file, a textconv and `diff.interHunkContext` and finds the commit with real git, on which its rejected alternative rested), [0071](0071-the-openpullrequest-action-two-effects-of-the-batch.md) (the push to a bottle branch with real git in `test/integration/pull-request-push.test.ts`), [0090](0090-the-push-fetches-the-base-in-a-git-directory-of-its-own.md) (that file's base fetch past what a brewer planted in the clone), [0109](0109-a-brewer-s-git-holds-no-push-credential.md) (`test/integration/brewer-git-credentials.test.ts` running real git with planted credentials) and [0557](0557-the-openpullrequest-push-s-real-git-tests-go-but-the-planted-clone-ones.md) (the eleven planted-clone cases `pull-request-push.test.ts` kept) · Amended by [1631](1631-the-process-runner-s-tree-kills-job-object-helper-and-executable-lookup-are-tested-on-the-spawner.md)

## Context
Two integration files proved with real git that what a brewer could plant has no effect on git where it matters.
`test/integration/brewer-git-credentials.test.ts` (ADR 0109) planted, in the user's configuration and the clone's, credential helpers, an askpass program, an ssh command, ssh allowed by name and a cookie file, and showed that a push with the brewer's forced variables ran none of them, sent no cookie, refused ssh, gave git the empty values through the Job Object and the platform shell, and still pushed to a local path.
`test/integration/pull-request-push.test.ts` (ADR 0557's eleven planted-clone cases) brewed a batch through `openDriver` and showed that the push recorded the files as committed past a replace ref, found a plan main already holds past an `insteadOf` or `include.path` of the origin, and found a credential past `color.ui`, `i18n.logOutputEncoding`, a mailmap, a replace ref, a graft, a shallow file, a textconv and `diff.interHunkContext`.
#1419 aims at no test starting a tool; these started git.

Foedrum's half of each proof is the environment and the options it hands git, and the unit tests already pin them with exact values:
`test/unit/brewer-env.test.ts` the forced variables (no credential helper or askpass program, no cookie file, no empty login, every transport refused but local paths, git, http and https, no prompt, and none of them undone by a layer);
`test/unit/serve-config.test.ts` that serve forces them;
`test/unit/workspace-git.test.ts` that `runGit` hands a call's configuration to git after the environment's own;
`test/unit/branch-push-git.test.ts` that the push runs in the clone with no hook or fsmonitor, that the base is fetched into a git directory of its own by the URL Foedrum names, and that the scan and the file reads run on the objects as committed (`GIT_NO_REPLACE_OBJECTS`, `GIT_GRAFT_FILE` and `GIT_SHALLOW_FILE` at the null device, no attribute file, no transport) with the headers read `--no-mailmap --no-color --encoding=none` and the patches `--inter-hunk-context=0 --no-textconv --no-ext-diff`;
and `test/unit/branch-push-recorded-git.test.ts` and `test/unit/pull-request-push-driver.test.ts` the findings and the batch Stuck as `push_refused` on git's recorded output (ADR 0557).

One link was held nowhere but in the real-git test: a variable whose value is empty, which is how the forced settings clear the user's, reaches the program through the Windows environment block the Job Object helper hands it, both when the program starts directly and when the platform shell runs a command line inside the job.

## Decision
- **Both files are deleted.** The pull request lists each of their assertions, each planted setting on its own, with the unit test that holds it, or says it is not run any more.
- **The empty value gets its own tests.** `test/unit/platform-job-object.test.ts` checks that `windowsEnvironmentBlock` keeps a variable whose value is empty, and the environment case of `test/integration/processes.test.ts`, which already starts a program through the Job Object helper, gives it one more variable, an empty one, and checks that the program gets it, started directly and through the platform shell inside the job.
- **No second copy of the option tests.** Each planted setting is met by an option or variable `branch-push-git.test.ts` or `brewer-env.test.ts` already pins by its exact value.

## Consequences
- No longer run anywhere: git honouring what Foedrum hands it, that is git running none of the user's or the clone's credential helpers, askpass or ssh programs, sending no cookie, refusing ssh, pushing to a local path, reading `GIT_CONFIG_*` with empty values, fetching the base by Foedrum's URL past a `url.<…>.insteadOf` or `include.path` a brewer planted in the clone, and reading the commits as committed past a replace ref, graft, shallow file, mailmap, textconv, `color.ui`, `i18n.logOutputEncoding` or `diff.interHunkContext` a brewer planted.
  ADR 0079's choice of the three environment variables over walking the raw objects now rests on the options `branch-push-git.test.ts` pins, not on a run of git.
  Outside Windows, no test runs a command line through `/bin/sh` with an empty value any more: node's spawn hands the environment to the shell with no code of Foedrum's between them.
  That is git's behaviour; `docs/trust-boundaries.md`'s rows for a brewer reaching outside its worktree and for a secret in what is pushed say so, and a git version change is not checked against it.
- The Job Object helper keeping an empty value, for a program it starts directly and for a command line the platform shell runs inside the job, is shown only by `test/integration/processes.test.ts`; when that file moves onto recorded calls, the move decides where this proof goes.
- CI's `check` job loses two integration files at the base: `brewer-git-credentials.test.ts` 1.1 s on Linux, 8.4 s on Windows and 1.7 s on macOS, and `pull-request-push.test.ts` 2.7 s, 31.0 s and 6.2 s; the unit suite gains one test of a fraction of a second.

## Existing Brewery
Nothing by hand: no Brewery file, setting or behaviour changes.

## Alternatives considered
- **Record git's output with each setting planted:** the recording would show what one git version does with options Foedrum already pins, not Foedrum's code.
- **A table test of the planted settings against the options:** each option is already pinned by an exact-value test; a table would hold the same assertions twice.
