# 0487. A committing brewer may `git restore`, and `--pathspec-from-file` is denied

Date: 2026-11-30 · Status: Accepted · Amends [0074](0074-git-commit-grants-fixed-git-rules-and-done-needs-a-commit.md) (`git.commit: true` also grants `Bash(git restore *)`, and an attempt that allows it denies `git restore`'s `--pathspec-from-file`)

## Context
A committing brewer had four git rules (`git status`, `git add`, `git rm`, `git commit`) and no way to undo an uncommitted change it made by mistake. On Brewery #52 (#1253) Gauger #1 wrote its tests over `test/unit/step-commits.test.ts`, which existed, and lost the original tests. It saw the mistake but could neither restore the file nor read the original, so it ended asking a person, and the consultant restored the file by hand.

## Decision
- **`git.commit: true` also grants `Bash(git restore *)`.** It is a fixed subcommand that never pushes ([ADR 0062](0062-brewers-never-allow-git-with-no-fixed-subcommand.md)), and it writes only the brewer's own worktree, from the index or from a commit of the repository's history. `gitRulesOf` lists it after `git commit`. A brewer without `git.commit` gets none.
- **`--pathspec-from-file` is denied.** `git restore --pathspec-from-file=<file>` reads a file the brewer names, in any place of the machine, and git's error for a line that matches nothing quotes it, as `git diff --no-index` and `git log --output` reach any file. `alwaysDenied` adds `Bash(*restore *--pathspec-f*)` to every attempt that allows a rule that may start `git restore`, in any spelling (`Bash(git restore:*)`, `Bash(git restore*)`, `Bash(git re*)`, `Bash(git restore --source=HEAD *)`, `Bash(/usr/bin/git restore *)`, `Bash(git.exe restore *)`), and the same in PowerShell for a PowerShell rule. The deny starts with a star, so it matches the command whatever folder or extension the program word has: any position, `=` or a space, and the shortest abbreviation git reads, `--pathspec-fr` (`--pathspec-f` is ambiguous with `--pathspec-file-nul`, which reads nothing alone and is denied with it). The other options cannot reach outside: `--source` reads a commit of the repository, `--staged` and `--worktree` write the repository's own index and worktree, and a path outside the worktree is refused by git. A deny rule matches the command as written, so a quote inside the option name gets past it (ADR 0062); the rule stops the plain spelling, not a brewer set on it.
- **`git diff` stays out.** `--no-index` reads any file of the machine, and `git status` and Read show what changed.
- **The committing default brewers are told.** The Gauger, the Cellarman and the Finer are told to put a file they damaged back with `git restore <path>`, and never to use it to drop the red step's tests or an older test. Their versions rise, as their prompts changed. The default Maltster survey brewer commits too and so gets the rule, but its prompt is unchanged: it changes only `.foedrum/test-map.jsonc`, and the `testMapOnly` guard fails any other change, so it has no tests to protect. The default Brewmaster has no `git.commit`, so it gets no rule.

## Consequences
- The shell commands the system prompt names ([ADR 0183](0183-the-engine-s-fixed-rules-for-a-brewer-go-in-an-appended-system-prompt.md)) gain `git restore`, from the allow rules.
- `git restore` can still drop a change a brewer made on purpose, the red step's tests included: the rule is words in a prompt, and the `testsUnchanged` guard of the Cellarman and the Finer is what fails an attempt that changes the Gauger's tests or an older test.

## Alternatives considered
- **Allow `git checkout` or `git show`.** `checkout` has no fixed meaning (it switches branches too), and `show` reads a blob to any path with `--output`.
- **Drop `git restore` and leave the consultant to restore by hand.** It costs a human round for each mistake.
