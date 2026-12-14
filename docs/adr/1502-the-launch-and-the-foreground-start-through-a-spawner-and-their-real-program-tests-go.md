# 1502. The launch and the foreground start through a spawner, and their real-program tests go

Date: 2026-12-06 · Status: Accepted · Amends [0126](0126-foedrum-resume-opens-a-finished-attempt-s-session-in-its-worktree.md) (`foregroundProcess` starts the program through a `Spawner`) and [0222](0222-a-recipe-s-brewer-step-may-be-interactive.md) (`launchProcess` starts the launcher through a `Spawner`) · Amended by [1631](1631-the-process-runner-s-tree-kills-job-object-helper-and-executable-lookup-are-tested-on-the-spawner.md)

## Context
`execProcess` and `streamProcess` are built on a `Spawner` (`execProcessWith(processSpawner)`), so their tests answer through a recording spawner. `launchProcess` ([ADR 0222](0222-a-recipe-s-brewer-step-may-be-interactive.md)) and `foregroundProcess` ([ADR 0126](0126-foedrum-resume-opens-a-finished-attempt-s-session-in-its-worktree.md)) called node's `spawn` directly, so their only tests, seven in `test/integration/processes.test.ts`, started real programs.
#1419 aims at no test starting an external tool.

## Decision
- **`launchProcessWith(spawner, timers)` and `foregroundProcessWith(spawner)`** hold the code, as `execProcessWith` does. `launchProcess` and `foregroundProcess` stay, built on `processSpawner`, with the same signatures, so their callers do not change.
- **`Spawner.spawn` gains two options**, each said in its doc comment: `stdio` (`'ignore'` for a launch, `'inherit'` for the foreground; absent, the runner's pipes) and `detached`. The launch asks for `stdio: 'ignore'` and `detached: true`; the foreground for `stdio: 'inherit'` and `detached: false`, so it stays in foedrum's process group on every platform. Without the option the real spawner keeps its earlier `detached` (its own group outside Windows). A launch or the foreground does not get `windowsHide`, which would hide the window the launcher opens.
- **The real spawner's options for node are a pure function**, `nodeSpawnOptions(start, asked, platform)`, so a unit test pins the `stdio`, `detached` and `windowsHide` it passes without starting a program.
- **The launch's deadline kills through the spawner's `killTree`**, on the injected clock, and a spawner that throws is answered like a start error: exit code `null` and the message in `stderr`. The foreground rejects on it.
- **The tests are unit tests.** `test/unit/launch-process.test.ts` runs both through a recording spawner and asserts what the seven integration tests checked: the file, arguments, folder and environment, the ignored or inherited stdio, `detached`, the exit code, the deadline kill and its `timed-out`, and a start error.
- The `launchProcess` and `foregroundProcess` tests of `test/integration/processes.test.ts` are deleted.

## Consequences
- No test of the launch or the foreground starts a process. What a real launcher or program does with the options (a window that holds no pipe, a group of its own) is no longer shown by a test; the options node gets are pinned as data.
- ADR 0126 and ADR 0222 are not edited; where they name `launchProcess` and `foregroundProcess`, those now run through `launchProcessWith` and `foregroundProcessWith`.

## Existing Brewery
Nothing by hand: no Brewery file, setting or behaviour changes.

## Alternatives considered
- **Keep the integration tests and add the unit tests:** the real programs would stay for what the unit tests hold.
