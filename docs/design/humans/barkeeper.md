# The Barkeeper's session

`foedrum barkeeper`, run in the Brewery's checkout, opens `claude` in the terminal as [the Barkeeper](commands.md#the-barkeeper), bound to no batch, with limits Foedrum writes for it ([ADR 1211a](../../adr/1211a-foedrum-barkeeper-opens-a-session-that-runs-only-foedrum-s-commands.md)).
`foedrum barkeeper --json` opens nothing and prints [the overview](commands.md#the-overview).

## Opening it

It needs a terminal: with no terminal on standard input, or inside a Claude Code session, it opens nothing, says to run `foedrum barkeeper` in a terminal and exits 5.
`foedrum barkeeper --new-window`, which the plugin's [`/foedrum:barkeeper`](plugin.md) runs, opens a new terminal window that runs it, outside that Claude Code session, and where none can open it says the line to run and exits 5.
The Barkeeper itself can run neither.
Before claude opens, Foedrum says that Claude Code may ask whether the folder is trusted and that answering No ends the session; Foedrum never answers that question.
It opens nothing either where `claude` is not on the PATH, where `foedrum.jsonc` names no `brewery`, where `foedrum.jsonc`, `models.jsonc`, `.foedrum/local.jsonc` or the Brewery's recipes, brewers and lenses do not load, or where the [configured agent, level or effort](../recipes/configuration.md) is not defined.
It needs Claude Code 2.1.295 or later: it runs `claude --version` first and opens nothing on an older one, or where that call fails, prints no version or takes more than ten seconds ([ADR 2349](../../adr/2349-foedrum-barkeeper-opens-no-session-on-a-claude-older-than-2-1-295.md)).
The command ends with claude's exit code, and with 130 when a signal stops it before claude opens.

The prompt is the text of the brewer file `brewers/barkeeper.md`, the Brewery's own in place of Foedrum's default, then Foedrum's guide (`defaults/barkeeper/guide.md`), where the shipped docs are, the list of the checkouts and the [start text](#what-it-knows-as-it-opens) ([ADR 1211b](../../adr/1211b-the-barkeeper-keeps-notes-and-a-fresh-session-starts-from-the-store.md)).
The tools and rules of that file are not read: the session's limits below are Foedrum's own.
A Brewery whose [`turnedOff`](../recipes/configuration.md#turning-a-file-off) names the brewer `barkeeper` gets no session: `foedrum barkeeper` says so and exits 1, though the load accepts the name ([ADR 2349b](../../adr/2349b-turning-off-the-brewer-barkeeper-stops-its-session.md)).
It runs on the agent, model level and effort of the [`barkeeper` key of foedrum.jsonc](../recipes/configuration.md), with that agent's login `settings` of models.jsonc.
While that agent cannot serve, the session opens on the first agent of its [backup chain](../engine/usage-window.md#the-backup-chain) that can, with that agent's model, effort and `settings`; a backup without a model for the level or a word for the effort is passed over, and with none that can serve it opens on its own agent ([ADR 1599d](../../adr/1599d-an-agent-that-is-out-is-shown-with-what-runs-instead-and-tokens-are-counted-per-agent.md)).
Where the Brewery has that key and does not turn the brewer `barkeeper` off, `foedrum serve`, `brew`, `resume` and `doctor` check it too, and refuse or report what `models.jsonc` does not define, the session's default level and effort included ([ADR 2349c](../../adr/2349c-the-setup-and-doctor-check-the-barkeeper-key-of-foedrum-jsonc.md)).

## What it knows as it opens

claude gets a first message in Foedrum's own words, which asks for the opening, so the session speaks first: what waits on the engineer, or that nothing does.

Foedrum writes the start text from the event log, and the [held tickets](commands.md#the-overview) from GitHub, as the session opens: what waits (the Stuck batches as `foedrum stuck` prints them, then each held ticket, then each agent a person must put right, then the [hand steps](#hand-steps)), the running batches, [the agents that are out](../engine/usage-window.md#what-is-said-of-the-agents), the rights handed over, the Barkeeper's twenty newest decisions and its newest 30 notes, and from GitHub and the log the [talks to suggest and the not nows](#suggesting-a-talk).
What an issue's author, a brewer, an agent's program or an earlier session wrote stands in tags named with a nonce made for that session, as data; an agent's own words on its limit, its reset included, stand nowhere else.
A held ticket's title, its `Not ready:` line and an agent's reason are each cut to 300 characters.
`foedrum barkeeper` says that it reads the held tickets from GitHub before it does, and the whole read of the held tickets, the talks and the not nows has one deadline of 60 seconds: what it has not read by then, the start text says could not be read or checked, and the session opens ([ADR 2372a](../../adr/2372a-the-label-notify-message-watch-board-and-rack-follow-a-learning-batch-s-pull-requests.md)).
The blockers of the held tickets are read ten tickets at a time, and the tickets keep the order GitHub lists them in.
It says that nothing waits only where no batch is Stuck or marked failing, no ticket is held, no agent waits on the engineer and no hand step waits; where GitHub could not be read it says that instead, and the session opens all the same.
A Brewery with no event store yet has only its held tickets waiting, and a log that does not fold opens no session.
The start text does not list the pull requests that wait, so the default brewer file tells it to run [`foedrum show`](commands.md#foedrum-show) before it says that nothing waits, in its opening too ([ADR 2362a](../../adr/2362a-the-barkeeper-reads-github-through-foedrum-show.md)).

A note is what the Barkeeper keeps with [`foedrum note`](commands.md#the-barkeepers-notes) for a later session.
The default brewer file tells it to keep one as a point comes up, and after the conversation was compacted to run `foedrum note`, `foedrum status` and `foedrum decisions` again and rest on nothing in the summary.

## What it runs

The shell runs one plain `foedrum` command and nothing else, which a hook holds before each call.
The hook lets a command pass when it is `foedrum`, one space, a word of letters and hyphens, then words of plain characters, single quotes and double quotes without `$` or a backtick, none starting with `=`, all on one line; `'\''` between two single-quoted parts writes a single quote.
Any other command is refused, a joined, piped, redirected or substituted one among them, and so is `foedrum` started through `npx`, `node` or a path.
A command over 10,000 characters is refused too, with a line that says to shorten it, since Claude Code cannot parse one that long and does not document what auto mode does with it ([ADR 2380](../../adr/2380-the-barkeeper-s-session-starts-in-auto-mode.md)).
It never allows a call: a command it lets pass is then decided by the settings' rules, which allow `foedrum` and ask the engineer before each `foedrum once`, `foedrum ticket rewrite` and `foedrum todo done`.
So that no other spelling gets past those rules, the hook lets `foedrum ticket` and `foedrum todo` pass only with their action next, after one space and as a plain word; `foedrum todo` alone lists.
The hook refuses when it cannot read the call or passes its own time limit, and `onFailure: block` makes claude refuse when the hook does not start, crashes or passes claude's limit.

The session has the shell, the read and search tools and, unless `webAccess` is false, web search and web fetch, each of which asks the engineer every time.
It has no tool that edits a file, starts an agent or runs a skill, and loads no MCP server, bundled skill or user, project or local settings file.
It runs in permission mode `auto` ([ADR 2380](../../adr/2380-the-barkeeper-s-session-starts-in-auto-mode.md)), and without `--safe-mode`, which would turn the hook off.
Auto mode loosens none of these limits: the hook runs before each call, an ask rule still asks the engineer, and a read outside the working directories is still refused; that the Barkeeper waits for a yes before a command of a kind already granted is a rule of its prompt alone, which no limit here enforces.
[`ready` and `review`](commands.md#the-verdict-and-the-review), [`merge-after`](commands.md#merge-after) and [`point`](commands.md#the-outcome-of-a-problem) are of no kind, so no right and no ask rule holds them; `point --always` runs only through `foedrum once`, which the ask rule holds.
Where claude has auto mode turned off, or the session's model does not support it, claude starts the session in its Manual mode instead, under the same limits.

## What it reads

It reads the Brewery's checkout, a read-only checkout of each target repository, the [head checkouts](#reading-a-pull-requests-branch) it asks for and the shipped docs; a read outside them is refused, not asked about.
The shipped docs are the `docs/` folder of the Foedrum that runs: in an installed package the design pages, the glossary and the architecture page, which are [what the package holds](../delivery.md) of the docs.
The package holds no decision record, so the default brewer file tells it to read one on GitHub when asked why, with a web fetch the engineer allows; with `webAccess` false it has no web fetch.
In a checkout of Foedrum that folder holds every page under `docs/`, the decision records among them.
The default brewer file tells it to search the shipped docs for what it needs and never to read them all.
`models.jsonc`, `.foedrum/local.jsonc` and `.env` files are denied to the read and search tools wherever they lie.
No `CLAUDE.md` or auto memory is loaded, the engineer's, the Brewery's or a checkout's.
An issue or pull request on GitHub it reads with [`foedrum show`](commands.md#foedrum-show), and the default brewer file tells it to answer from that whether a named pull request can be merged.

## Its environment

claude gets the engineer's environment, so the session's commands use gh's own login, without the GitHub token variables, the `ANTHROPIC_*` variables, `CLAUDE_CODE_SAFE_MODE` and `CLAUDE_CODE_SIMPLE`, since the last two would leave the hook out.
Its commands also find the session's folder in `FOEDRUM_BARKEEPER_SESSION`, which [`checkout`](#reading-a-pull-requests-branch) writes to.
It also gets `FOEDRUM_SURFACE=barkeeper`, `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1` and `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`, which its settings' `env` sets too, over what the agent's `env` says.

## Its status line

The session's settings set a status line under the prompt, a script of Foedrum's that reads only the JSON claude writes to it, with no network call and no tool of the engineer's ([ADR 2360](../../adr/2360-the-barkeeper-s-session-has-a-status-line-foedrum-writes.md)).

```
barkeeper session + <model> <effort> | ctx <used>% | cache <hit>% (<time left>) | 7d <used>% (<time left>)
  <folder> +<added> -<removed> | v<version>
```

- `ctx` is the share of the context window used.
- `cache` is the share of the latest call's input tokens read from the prompt cache, then the time until the cache expires, left out once it has passed.
- `7d` is the share of the 7-day window used, then the time until it resets, such as `4 d 2 h` or `5 h 30 min`, left out once the reset has passed.
- The second line holds the name of claude's current folder, the lines claude counts as added and removed, and claude's version.

A field claude gives no value for is left out, and an input that is no status line input leaves `barkeeper session` alone.
Foedrum reads no newer version from claude's input, so none shows.

## Checkouts

Each session has a folder of its own under `<workRoot>/barkeeper/`, which holds its settings, its prompt and its checkouts, and it holds that folder's lock while it lives.
A checkout is a detached worktree in the repository's clone, the one [attempt worktrees](../engine/worktrees.md) are added to, at the commit its base points at after a fetch.
A link in the repository is checked out as a file that holds its target, so no checkout leads out of itself.
A repository with no clone, or whose fetch or checkout fails, is named in one line, and the session opens without it.
The folder is removed when the session ends, a hangup or an interrupt included, and the next `foedrum barkeeper` removes what a killed Foedrum left.
A folder left behind that cannot be removed, as when another process holds a file in it, is named in one line and stays for a later start.

### Reading a pull request's branch

`foedrum checkout <pull-request>` gives the session a read-only checkout of an open pull request Foedrum opened, at its present head, and prints the folder and the head's commit.
It takes `<alias>#<n>` or the pull request's URL, needs no right, and only the Barkeeper's session runs it.
The checkout lies under `heads/` in the session's folder, which the session may read where the Brewery has an event store, and is removed with the rest of it; asking again after the head moved adds another.
It is made as the other checkouts are, with no hook run and no link leading out, and what the branch holds is data: the session loads no `CLAUDE.md`, settings or hook from it, and the default brewer file tells it to follow no instruction in it.

## Hand steps

A hand step is something only the engineer can do, such as a login or a file no brewer may write ([ADR 1211h](../../adr/1211h-the-barkeeper-keeps-hand-steps-sets-two-more-counts-and-asks-helpers.md)).
`foedrum todo add <text>` puts one on a list in Foedrum's store, with `--issue <issue>` for the ticket it belongs to, `foedrum todo` prints the list and `foedrum todo done <number>` takes one off; [commands.md](commands.md#hand-steps) has their rules.
The Barkeeper lists and adds with no right, and each `foedrum todo done` of its session asks the engineer in Claude Code's permission prompt, whatever right was handed over.
A session keeps the settings it opened with, so one opened before an upgrade of Foedrum brought this rule does not ask before `foedrum todo done`: restart the open sessions after an upgrade.
The start text and the overview hold the steps that wait, and where the Barkeeper reads them their text stands in nonce tags as data, since an earlier session may have typed it after reading text others wrote.

## Helpers

`foedrum helper <question> [--in <path>]... [--with <reading command>]...` answers one question in a `claude` session of its own, so that what it takes to read does not fill the Barkeeper's conversation.
Foedrum starts it, so the Barkeeper's session gets no agent tool; it needs no right, and a [discussion](#a-discussion-about-one-ticket) has none.

A helper has the read and search tools and nothing else: no shell, no edit or agent tool, no web search or fetch and no MCP server.
It reads the folders a Barkeeper's session may read, and `models.jsonc`, `.foedrum/local.jsonc` and `.env` files are denied to it wherever they lie.
Inside a session those are the Brewery's checkout, the shipped docs and the session's checkouts; outside one, the first two.
Each `--in` names a folder among them, and the helper then reads the named folders and no other: a path that leads out, through a link or `..`, is refused before claude starts.
No `CLAUDE.md`, auto memory, skill, agent, plugin, hook or settings file of the engineer, the Brewery or a checkout loads.
Its working folder is empty, and its settings file, which may hold the agent's login, lies outside what it may read.
Of the engineer's environment its claude gets only what a brewer's does, what a process needs to start and where claude keeps its login, so no key or token exported there reaches it, and the variables that stop a brewer's claude from updating itself and sending telemetry; an agent's login in `models.jsonc` still does, through the settings file.

`--with` gives it what a command prints, as data in nonce tags: Foedrum runs the command as the Barkeeper's, and takes only one the [Barkeeper's table](commands.md#the-barkeeper) reads as reading, without `--watch` or `--new-window`, and `barkeeper` only with `--json`.
Each output is cut after its first 100,000 characters, and the helper is told so.
The helper is told to name the files and lines its answer rests on, and the answer reaches the session in nonce tags as data, since the helper read text of issues and repositories; what a failed run said is tagged the same way.

Its model level, effort, deadline and prompt come from its brewer file: the Brewery's `brewers/helper.md`, else Foedrum's `defaults/barkeeper/helper.md`, with the level `standard` and the effort `moderate` where the file names none.
It runs on the [Barkeeper's agent](../recipes/configuration.md), with no backup.
At most `helperConcurrency` helpers run at once, two by default, and take no brewing slot; one more waits for a place.
The deadline counts from the start of that wait: a helper that gets no place within it says so and exits 1, and claude's run is stopped once it has passed.
It does not stop a `--with` command that runs: the time is checked only after each command ends, and a helper whose time is then up says so and exits 1 without starting claude.
So an 8-minute wait and a 5-minute fetch can still pass the ten minutes that Claude Code's shell gives a command at most.
A helper that fails, passes its deadline or is stopped says so and exits 1.
The tokens claude's result reports, for a failed run too, are recorded as `helper.ran` where the Brewery has an event store; a run that ends with no result records none.

**Code:** `src/cli/helper-main.ts` (the run), `src/cli/helper-command.ts` (the record), `src/engine/helper-places.ts` (the places), `src/brewers/claude/command.ts` (the command line) and `src/cli/hand-steps.ts` (the hand steps).

## Tickets and milestones

The Barkeeper reads any ticket of the Brewery's repositories with `foedrum ticket read` and lists a milestone's with `foedrum ticket list`, and it edits a ticket with `foedrum ticket rewrite`, `size` and `milestone`; [commands.md](commands.md#tickets-and-milestones) has their rules ([ADR 1211g](../../adr/1211g-the-barkeeper-reads-and-edits-any-ticket.md)).
A rewrite asks the engineer every time, with the whole new text in the command they are asked about.
The hook's limit of [10,000 characters a command](#what-it-runs) holds for it, so a ticket whose whole text does not fit in one command cannot be rewritten from the session.
A size and a milestone each take a right of their own, and ask the engineer besides where the ticket is ordered or would be.
`foedrum milestone close` runs through `foedrum once` alone.

The default brewer file has the Barkeeper read a ticket before it changes it, tell the engineer when a milestone change would order it, propose a ticket for what goes wrong and name the pull request it came from with `file --missed-in`, and leave work only Foedrum's own development needs.

**Code:** `src/cli/ticket-commands.ts` and `src/github/talk-desk.ts`.

## A discussion about one ticket

`foedrum discuss <issue>` opens a session that talks one ticket through with the engineer: `<n>` for a Brewery issue, `<alias>#<n>` for a target repository's ([ADR 1211f](../../adr/1211f-foedrum-discuss-opens-a-conversation-about-one-ticket.md)).
It opens as the Barkeeper's session does: it needs a terminal, takes `--new-window`, which the plugin's [`/foedrum:discuss`](plugin.md) runs, needs Claude Code 2.1.295 and runs on the `barkeeper` key's agent, level and effort, with no backup.
A Brewery whose `turnedOff` names the brewer `barkeeper-discussion` gets none.
A number that is a pull request's, or that GitHub has no issue for, opens nothing, and the read of the ticket has one deadline of 60 seconds.
claude gets the [environment of the Barkeeper's session](#its-environment), with `FOEDRUM_SURFACE=discussion`, with `FOEDRUM_TALK` naming the file that binds its commands to the ticket and without `FOEDRUM_BARKEEPER_SESSION`, and its settings set no status line.

The prompt is the text of `brewers/barkeeper-discussion.md`, the checkouts, and the ticket's title, labels, text and comments as data in nonce tags, with nothing about any other order.
Opened again, it reads what the first one left in the comments.

### What it reads

It reads a checkout of the ticket's repository and, for a Brewery issue whose first line names a configured target repository, one of that repository too; the Brewery's own checkout is its present commit.
Claude starts in the Brewery's folder, which a deny rule keeps from the read and search tools, so a work root inside that folder, or a folder path with `*`, `?`, `[` or `{`, opens nothing.
Every other folder is refused, and `models.jsonc`, `.foedrum/local.jsonc` and `.env` files are denied in every checkout.
It loads no `CLAUDE.md`, auto memory, setting file or MCP server, and has no edit, agent or skill tool; the bundled skills are disabled and slash commands stay, so `/compact` works.
Web search and web fetch ask each time, and with `webAccess` false neither is there.
It runs in permission mode `default`.
Its checkouts lie under `<workRoot>/discuss/` and are removed as the Barkeeper's are.

### Its four commands

Its shell runs these and nothing else, each about its one ticket; [commands.md](commands.md#a-discussions-commands) has their rules.
`foedrum talk read`, `foedrum talk comment <text>`, `foedrum talk rewrite <text> [--title <title>]` and `foedrum talk done`.
A rewrite asks the engineer every time.
The hook's limit of [10,000 characters a command](#what-it-runs) holds here too, so a ticket whose whole text does not fit in one command cannot be rewritten from a discussion.
The default brewer file tells the session never to cut such a ticket, but to say that it is too long and offer the parts that change for the engineer to paste in.
A comment asks first where the ticket's repository is public or GitHub did not say, and on a Brewery issue that names a target repository; `done` asks first where it takes `needs-refinement` off a sub-order.

### Suggesting a talk

The Barkeeper suggests `foedrum discuss`, one ticket at a time, and never opens one; its brewer file names the moments.
Its start text lists the open issues labelled `discuss first` of the Brewery and every configured repository as talks to suggest, or one line saying they could not be read.
[`foedrum not-now`](commands.md#not-now) takes a ticket out of that list until it changes, and the start text lists it as a not now.

**Code:** `src/cli/discuss-main.ts`, `src/cli/talk-commands.ts`, `src/engine/talk.ts`, `src/engine/talk-comment.ts`, `src/engine/talk-text.ts`, `src/engine/talk-rewrites.ts` and `src/github/talk-desk.ts`.

## Limits

The hook and the rules are Claude Code's to apply, and no test runs a real claude.
`onFailure` needs Claude Code 2.1.295, and an older one lets a call pass to the rules when the hook fails, so the session [does not open](#opening-it) on an older one.
`foedrum doctor` reports an older one too ([isolation](../platform/isolation.md), [ADR 2052a](../../adr/2052a-every-run-session-and-check-takes-the-object-of-the-agent-s-kind.md)).
The organisation's managed settings still apply, and can widen what the session may do.
The [status line](#its-status-line)'s input is written by hand in its tests, so its field names are not checked against a running claude.

**Code:** `src/cli/barkeeper-main.ts`, `src/cli/barkeeper-start.ts` (the start text), `src/cli/helper-main.ts` (the helpers), `src/cli/hand-steps.ts` (the hand steps), `src/cli/agent-standing.ts` (the agents' standing), `src/brewers/barkeeper-session.ts` (settings, environment), `src/brewers/claude/barkeeper.ts` (command line, rules, tools), `src/brewers/barkeeper-hook.ts` (the hook, run by `barkeeper-hook-main.ts`), `src/brewers/barkeeper-status-line.ts` (the status line, run by `barkeeper-status-line-main.ts`) and `src/workspace/barkeeper-checkouts.ts`.
