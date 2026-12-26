# 1211a. `foedrum barkeeper` opens a session that runs only Foedrum's commands

Date: 2026-12-26 · Status: Accepted · Amends [0340](0340-a-brewer-s-handover-is-kept-as-a-proposal-and-reaches-no-later-prompt.md) (the default brewer file `barkeeper` asks for no handover), [0377](0377-the-package-ships-the-javascript-tsc-emits-and-ci-starts-the-installed-tarball.md) (CI's import of the emitted modules leaves out the Barkeeper's hook program too), [0457](0457-the-limits-are-one-backstop-claude-s-max-turns-a-hung-process-and-a-wall-clock.md) (that file sets no `maxTurns` and no `stall`), [0841b](0841b-only-the-hop-scout-reaches-the-web-and-it-is-given-the-outside-questions-alone.md) (the Barkeeper's session reaches the web too, asking a person each time, and `webAccess` false takes its web tools away), [2226a](2226a-the-engineer-hands-the-barkeeper-each-right-by-kind.md) (`foedrum barkeeper` opens a session that sets the variable and holds its shell), [2228](2228-the-barkeeper-groups-files-labels-and-closes-issues-and-sends-a-pull-request-back.md) (only `barkeeper --json` is a reading command; the bare one is refused to the Barkeeper) and [2269a](2269a-a-brewery-can-turn-off-a-recipe-brewer-or-lens-in-foedrum-jsonc.md) (turning off the brewer `barkeeper` is accepted and does not stop its session)

## Context

The Barkeeper's rights say which commands of Foedrum it may run, but a session the engineer starts by hand runs any other command too, with their logins in reach.
It reads issue, brewer, repository and web text, which can steer it.
Claude Code's permission rules alone do not hold a shell: an allow rule only approves in advance, and built-in read-only commands run without one.
`--safe-mode`, which keeps a brewer's session clean, turns hooks off.

## Decision

- `foedrum barkeeper` opens `claude` in the Brewery's checkout, bound to no batch, with a command line, settings and environment Foedrum writes. The brewer file `barkeeper` gives its prompt alone.
- No step runs that file and the session writes no out doc, so it sets no `maxTurns` or `stall` and asks for no `handover`.
- A PreToolUse hook holds the shell to one `foedrum` command. It lists what may stand in a command and refuses the rest, so a form nobody thought of is refused. It never answers allow.
- The hook fails closed: exit 2 on a call it cannot read or past its own time limit, and `onFailure: block` for a hook that does not start or crashes.
- The rules allow `foedrum`, ask before `foedrum once`, ask before every web search and fetch, deny the files that hold logins and secrets, and refuse a read outside the Brewery and the checkouts.
- With `webAccess` false it has neither web tool.
- The session loads no setting file, skill, agent, plugin, MCP server, `CLAUDE.md` or auto memory, and has no tool that edits a file.
- It reads each target repository in a checkout of its base made for that session and removed with it, or by the next `foedrum barkeeper` after a kill.
  A link of the repository is checked out as a file that holds its target, so none leads out of the checkout.
  A checkout that cannot be made is named, and the session opens without it.
- The engineer's environment reaches it, since its commands use the engineer's `gh` login, without the GitHub tokens, `ANTHROPIC_*` and the two variables of claude's modes that leave hooks out.
  It takes the login `settings` of its agent of models.jsonc, as a brewer does.
- `turnedOff` accepts the brewer `barkeeper` and takes nothing away: the session opens with its file all the same.
- It takes a terminal of its own, so the plugin's `/foedrum:barkeeper` opens it in a new window.
- A `barkeeper` key of foedrum.jsonc names its agent, model level and effort; without them it is the Brewery's agent, `strong` and `moderate`.

## Consequences

- Steered text in the session can run no program but `foedrum`, whose rights and table hold what it may then do.
- What the engineer approves, a `foedrum once` or a web call, is theirs.
- The hook and rules rest on Claude Code, and the checkouts on git; no test runs a real one of either. Before 2.1.295 a failing hook lets a call go on to the rules.
- The hook refuses some commands that would be harmless, such as a `$` inside double quotes or a backslash outside quotes.
- **Migration:** none until the first publish. `foedrum barkeeper` without `--json` printed the overview as lines, and now opens the session. An existing Brewery need do nothing: the `barkeeper` key is optional, and Foedrum ships the brewer file.

## Alternatives considered

- **Permission rules alone:** read-only shell commands run without a rule, and a prompt can be answered yes.
- **`--safe-mode` with rules:** no hook runs, so nothing refuses another command.
- **`--disable-slash-commands`, as a brewer has it:** it also makes `/mcp` and `/compact` unknown commands, so the bundled skills are switched off in the settings and no Skill tool is given.
- **A list of what a command may not hold:** a form left out of it passes.
- **Read the engineer's clones directly:** their work in progress and untracked files, secrets among them, would be in reach, and the base could be stale.
