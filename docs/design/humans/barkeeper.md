# The Barkeeper's session

`foedrum barkeeper`, run in the Brewery's checkout, opens `claude` in the terminal as [the Barkeeper](commands.md#the-barkeeper), bound to no batch, with limits Foedrum writes for it ([ADR 1211a](../../adr/1211a-foedrum-barkeeper-opens-a-session-that-runs-only-foedrum-s-commands.md)).
`foedrum barkeeper --json` opens nothing and prints [the overview](commands.md#the-overview).

## Opening it

It needs a terminal: with no terminal on standard input, or inside a Claude Code session, it opens nothing, says to run `foedrum barkeeper` in a terminal and exits 5.
`foedrum barkeeper --new-window`, which the plugin's [`/foedrum:barkeeper`](plugin.md) runs, opens a new terminal window that runs it, outside that Claude Code session, and where none can open it says the line to run and exits 5.
The Barkeeper itself can run neither.
Before claude opens, Foedrum says that Claude Code may ask whether the folder is trusted and that answering No ends the session; Foedrum never answers that question.
It opens nothing either where `claude` is not on the PATH, where `foedrum.jsonc` names no `brewery`, where `foedrum.jsonc`, `models.jsonc`, `.foedrum/local.jsonc` or the Brewery's recipes, brewers and lenses do not load, or where the [configured agent, level or effort](../recipes/configuration.md) is not defined.
The command ends with claude's exit code, and with 130 when a signal stops it before claude opens.

The prompt is the text of the brewer file `brewers/barkeeper.md`, the Brewery's own in place of Foedrum's default, with the list of the checkouts after it.
The tools and rules of that file are not read: the session's limits below are Foedrum's own.
[`turnedOff`](../recipes/configuration.md#turning-a-file-off) accepts the brewer `barkeeper` and does not stop the session, which opens with that file all the same.
It runs on the agent, model level and effort of the [`barkeeper` key of foedrum.jsonc](../recipes/configuration.md), with that agent's login `settings` of models.jsonc.

## What it runs

The shell runs one plain `foedrum` command and nothing else, which a hook holds before each call.
The hook lets a command pass when it is `foedrum`, one space, a word of letters and hyphens, then words of plain characters, single quotes and double quotes without `$` or a backtick, none starting with `=`, all on one line.
Any other command is refused, a joined, piped, redirected or substituted one among them, and so is `foedrum` started through `npx`, `node` or a path.
It never allows a call: a command it lets pass is then decided by the settings' rules, which allow `foedrum` and ask the engineer before each `foedrum once`.
The hook refuses when it cannot read the call or passes its own time limit, and `onFailure: block` makes claude refuse when the hook does not start, crashes or passes claude's limit.

The session has the shell, the read and search tools and, unless `webAccess` is false, web search and web fetch, each of which asks the engineer every time.
It has no tool that edits a file, starts an agent or runs a skill, and loads no MCP server, bundled skill or user, project or local settings file.
It runs in permission mode `default`, never `auto`, and without `--safe-mode`, which would turn the hook off.

## What it reads

It reads the Brewery's checkout and a read-only checkout of each target repository; a read outside them is refused, not asked about.
`models.jsonc`, `.foedrum/local.jsonc` and `.env` files are denied to the read and search tools wherever they lie.
No `CLAUDE.md` or auto memory is loaded, the engineer's, the Brewery's or a checkout's.

## Its environment

claude gets the engineer's environment, so the session's commands use gh's own login, without the GitHub token variables, the `ANTHROPIC_*` variables, `CLAUDE_CODE_SAFE_MODE` and `CLAUDE_CODE_SIMPLE`, since the last two would leave the hook out.
It also gets `FOEDRUM_SURFACE=barkeeper`, `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1` and `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`, which its settings' `env` sets too, over what the agent's `env` says.

## Checkouts

Each session has a folder of its own under `<workRoot>/barkeeper/`, which holds its settings, its prompt and its checkouts, and it holds that folder's lock while it lives.
A checkout is a detached worktree in the repository's clone, the one [attempt worktrees](../engine/worktrees.md) are added to, at the commit its base points at after a fetch.
A link in the repository is checked out as a file that holds its target, so no checkout leads out of itself.
A repository with no clone, or whose fetch or checkout fails, is named in one line, and the session opens without it.
The folder is removed when the session ends, a hangup or an interrupt included, and the next `foedrum barkeeper` removes what a killed Foedrum left.
A folder left behind that cannot be removed, as when another process holds a file in it, is named in one line and stays for a later start.

## Limits

The hook and the rules are Claude Code's to apply, and no test runs a real claude.
`onFailure` needs Claude Code 2.1.295; an older one lets a call pass to the rules when the hook fails.
The organisation's managed settings still apply, and can widen what the session may do.

**Code:** `src/cli/barkeeper-main.ts`, `src/brewers/barkeeper-session.ts` (command line, settings, environment), `src/brewers/barkeeper-hook.ts` (the hook, run by `barkeeper-hook-main.ts`) and `src/workspace/barkeeper-checkouts.ts`.
