# 1600h. Nothing outside an agent's object names its flags, tools or texts

Date: 2026-12-29 · Status: Accepted · Amends [1208b](1208b-the-guest-tasting-recipe-tastes-a-claimed-pull-request-at-its-approved-head-and-skips-a-proven-dependabot-bump.md) (the level a claimed pull request's check step waits for is the machine's, not the brewers'), [1600a](1600a-each-agent-is-one-object-and-claude-is-the-first.md) (the object's members, listed below), [1600g](1600g-an-agent-says-whether-it-can-serve-and-what-it-cannot-do.md) (the brewers' sandbox level is the object's, no longer the platform's whatever agent runs), [1843](1843-the-diff-lenses-proof-steps-use-only-the-taster-s-reading-tools.md) (the proof steps of the correctness and security lenses still ask only for reading and searching, and no longer name the tool), [1266](1266-a-change-under-claude-is-a-person-s-never-a-brewer-s.md) (the folders are those each object names, and a path's `..` segments are resolved) and [2244e](2244e-an-attempt-s-inputs-and-limits-take-named-options-one-reader-reads-blobs-in-parts-and-no-schema-runs-engine-or-brewer-code.md) (`src/schemas/` reads the list of agents and claude's variable and tool names; the two flags `neverGiven` names are in `src/brewers/claude/tools.ts`)

## Context
The command line, the stream, the settings file, the sessions and the checks of a model already went through claude's object, but its flags, tool names, variables and texts still stood in doctor, `foedrum init`, the commit scan, the Barkeeper's session, the schemas and the brewers' instructions. A second agent would have had to find each of them.

## Decision
No file of `src/` or `defaults/` outside `src/brewers/claude/` names a flag, variable, tool name or text of claude's. `test/unit/claude-stays-inside.test.ts` reads every one of them for the lists `words()` of claude's object gives, with no other file excepted, and checks that each flag of the command lines the object builds and each tool of its rules is listed. The names of its folders, such as `.claude/`, are not in the lists. No code in `src/` outside the agent objects and their list compares an agent's kind.

How a name must stand to count is the test's own rule:

- A flag counts wherever it stands as a whole word, a comment included. A flag other programs take too, such as `--version`, is not in the list.
- A variable counts wherever it stands; a listed name that ends in `_` counts for every name it starts.
- A tool name counts alone in quotes or backticks, as a rule such as `Edit(x)`, and before the word `tool`. In a file under `defaults/` it also counts anywhere as a word, unless it is an ordinary word or a shell's name too: `Read`, `Edit`, `Write`, `Task`, `Agent`, `Bash` and `PowerShell`.
- A text counts wherever it stands. A message of Foedrum's own that only names the program holds none of them.

The object's members:

- `name`: the program's name.
- `permissions`: its own rules and tool list for an attempt's rights.
- `login`: the variables its login needs.
- `lastingRefusal`: whether what it said on stderr is a refusal its next start would meet again.
- `refusedKey` (optional): whether that is a refusal of its login key.
- `runTask`: a run that starts a session.
- `continueTask`: a run that resumes one.
- `read`: the reader of a run's output.
- `openSession`: a session with the engineer.
- `sessionId` (optional): the id of a session, for a program that picks its own.
- `takesSessionId`: whether an id is one it takes.
- `hasSession`: whether it keeps that session on this machine.
- `insideSession`: what a process's variables say of a session it runs inside.
- `sessionVariables`: those variables' names.
- `canServe`: whether it can serve a model.
- `cannot`: what it cannot do.
- `modelNote` (optional): what a person should know before a step runs on a model.
- `ownFolders` (optional): the top-level folders of the people's own setup of it, which no brewer changes. A plan, a finding and a fix round leave a path under one of any agent's to a person.
- `install` (optional): the commands `foedrum init` prints and the content of the program's settings file in a Brewery. claude's also names that file.
- `isolation` (optional): the level its own sandbox reaches on this machine, with doctor's advice. Without it an agent runs at permissions only, in doctor and in serve's attempts. Check steps and setups keep Foedrum's own sandbox.
- `words`: the flags, variables, tool names and texts that are the program's own. claude's object alone has it, for the test.

The check step of a claimed pull request runs a stranger's head in Foedrum's own sandbox, so it waits for the machine's sandboxed level (`machineSandboxed`, `src/platform/check-sandbox.ts`: macOS, or Linux outside WSL 1 with bubblewrap and socat), not for the level the agent's object says. An agent with a sandbox of its own cannot open that step on a machine below the level, and an agent without one does not close it on a machine at it.

What of claude's is needed where no agent is picked stays in its folder, and the caller imports it by name: doctor's lines about its variables, the Barkeeper's command line, rules and variables, a review session's command line and the reading of its stream, the lines it signs a commit with, the names of its login's and forced variables, and its shell and file tools in a brewer's rules.

## Consequences
- An instruction in `defaults/` says what to do, not with which tool.
- An existing Brewery has nothing to change by hand: the change is in the engine and the defaults, and no format of a file a Brewery writes changes.
- claude's level, its advice, doctor's lines, the plugin commands and `.claude/settings.json` are what they were.
- The maintainer does two real runs on the installed claude once after the merge, since the tests run on fakes ([ADR 1618](1618-the-claude-runner-s-real-claude-tests-run-on-the-fakes.md)): one order brewed headless with `foedrum brew`, whose init check passes and whose receipt holds its turns and tokens, and one `foedrum barkeeper` session, whose command line and rules moved, that opens and reads the status.
- What comes later: `tell`, in a sub-order of its own; asking `canServe` before a step, in #1599; the messages, in #2229; and the panel, in #2230.

## Alternatives considered
- **Keep the old modules as re-exports of the moved ones**: an alias nothing but tests would use, before anything is published.
- **Put doctor's wording and the Barkeeper's session on the object**: every agent would have to answer for a session only claude opens.
- **Guard the folder names too**: `.claude/` is in paths a repository holds, which messages and schemas must name.
