# 1631. The process runner's tree kills, Job Object helper and executable lookup are tested on the Spawner

Date: 2026-12-07 · Status: Accepted · Amends [0075](0075-only-a-lower-bound-reads-the-wall-clock-and-doctor-runs-against-stub-tools.md) (the orphans of the process tree that record their own end, and the tests that check the kill came first), [0031](0031-cmd-and-bat-files-through-cmd-exe.md) (the integration test that plants `node.cmd` and `node.bat` in the working directory), [0039](0039-windows-job-objects-through-a-powershell-helper.md) (the orphan case and the kill of the helper alone in `test/integration/processes.test.ts`), [0070](0070-tests-never-hold-the-wall-clock-to-a-limit.md) (`git.test.ts` and `processes.test.ts` as the tests that kill real trees on a modelled load) and [1502](1502-the-launch-and-the-foreground-start-through-a-spawner-and-their-real-program-tests-go.md) (the rest of `processes.test.ts`, which it left)

## Context
`test/integration/processes.test.ts` (24 tests) started real processes to test the process runner (`src/platform/processes.ts`, `src/platform/executables.ts`, `src/platform/job-object.ts`): a tree of three node processes killed when stopped, at the deadline and past the output limit, with the runner answering before the kill landed; a parent that exits before its grandchild; a missing program; a stream with stdin and 5 MiB of lines; and on Windows the Job Object helper (exit code, arguments, working directory and environment intact, no PowerShell module loaded, an exit code above 2^31, a `.cmd` file through cmd.exe, the tree ended when only the helper is killed, a failed start, Constrained Language Mode, a cmdlet with autoloading off, a program it could not assign or resume ended), a planted `git.exe` and `git.com` and a relative PATH folder not run, `windowsCommandLine` through cmd.exe, and a planted `node.cmd` not run.
`test/integration/git.test.ts` (1 test) showed the git runner's deadline ending git and the node a shell alias of git started.
Their helpers `late-kill.ts` and `leftover-processes.ts`, and the fixtures under `test/fixtures/processes/`, served only them.
#1419 aims at no test starting a tool; [ADR 1502](1502-the-launch-and-the-foreground-start-through-a-spawner-and-their-real-program-tests-go.md) moved the launch and the foreground onto a recording `Spawner` already.

The runner is built on a `Spawner` (`execProcessWith`, `streamProcessWith`), and its unit tests already held almost every decision of Foedrum's in those files: when a tree kill is asked for and that the answer comes at once (stopped, at the deadline, past the output limit, a line past its limit), the exit code and output of a process that ends, a program that cannot start, stdin and a stream with no total limit, a job asked of the spawner and the helper's refusal read (`test/unit/platform-processes.test.ts`); the command line, quoting, working directory, PowerShell's arguments and the environment block the helper gets (`test/unit/platform-job-object.test.ts`); the lookup that skips the working directory and relative PATH folders (`test/unit/platform-executables.test.ts`); cmd.exe's quoting of a `.cmd` file and `NoDefaultCurrentDirectoryInExePath` (`test/unit/platform-processes.test.ts`, `test/unit/platform-shell.test.ts`); and the git runner's deadline (`test/unit/workspace-git.test.ts`).
Not held: the real spawner's own wiring (its tree kill and its lookup), an exit code above 2^31 passed on, and the helper's PowerShell script itself.

## Decision
- **The four files and the fixtures go.** The pull request lists each assertion of the 25 tests with the unit test that holds it, or says it is not run any more.
- **What no unit test held is added, with no process.**
  `test/unit/platform-processes.test.ts` checks that the runner passes on an exit code above 2^31 as it came, and that `processSpawner` kills a tree with `killProcessTree` and looks `git` up on an absolute PATH folder, past a `git`, `git.exe` and `git.com` planted in the working directory and a relative PATH folder that points at them.
  `test/unit/platform-job-object.test.ts` reads the script `jobObjectCommand` hands PowerShell: module autoloading off as its first line and no cmdlet called, the language mode refused before its inputs and its first kernel32 call, a kill-on-close job with no breakaway that the program is put in before it runs, with the caller's block as its environment, an exit with the exit code the program ended with, and a program it could not assign or resume, or that a thrown error left suspended, terminated before the refusal.
- **What only the operating system shows is not run any more.** A real tree dying at a kill, a process group or a Job Object; Windows ending the job when the helper ends; CreateProcessW and cmd.exe handing the program an environment entry whose value is empty, on which the forced git settings that clear the user's credential helper rely on Windows; PowerShell honouring Constrained Language Mode and autoloading off, and finding a command the script would name by an alias (the script-reading test sees only Verb-Noun names); cmd.exe parsing the quoted line and honouring `NoDefaultCurrentDirectoryInExePath`; and git ending the processes it started when its tree is killed.
  `docs/trust-boundaries.md`'s row for a brewer reaching outside its worktree says so of the empty entry.

## Consequences
- No test starts a process to test the runner any more; when Windows, PowerShell or cmd.exe change how they treat these, no test notices.
  A check of a new version of them is later work, as #1419's comments say of a new Claude Code or node version.
- `test/integration/` keeps its process-starting tests only where a tool boundary of another module needs them.
- CI's `check` job loses at the base `processes.test.ts`, 6.9 s on Linux, 7.2 s on macOS and 14.0 s on Windows, and `git.test.ts`, 2.6 s, 2.7 s and 7.2 s; the unit suite gains eight tests of a few milliseconds.

## Existing Brewery
Nothing by hand: no Brewery file, setting or behaviour changes.

## Alternatives considered
- **Keep the empty-entry case as a real-process test:** it shows Windows' and cmd.exe's behaviour, not Foedrum's; Foedrum's part, the block that carries the entry and the script that hands it to CreateProcessW, is pinned.
- **Run the helper script under a PowerShell parser in a test:** it would start PowerShell, which no unit test may.
