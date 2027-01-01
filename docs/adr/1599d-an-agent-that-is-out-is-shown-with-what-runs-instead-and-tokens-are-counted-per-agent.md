# 1599d. An agent that is out is shown with what runs instead, and tokens are counted per agent

Date: 2027-01-01 · Status: Accepted · Amends [0159](0159-foedrum-brewers-reports-each-brewer-s-attempts-outcomes-stuck-batches-and-tokens.md) (`foedrum brewers` also counts tokens per agent and takes a period), [1211a](1211a-foedrum-barkeeper-opens-a-session-that-runs-only-foedrum-s-commands.md) (the session runs on the first agent of its agent's backup chain that can serve), [1211b](1211b-the-barkeeper-keeps-notes-and-a-fresh-session-starts-from-the-store.md) (the start text holds the agents' standing), [1599b](1599b-a-step-runs-on-the-first-agent-of-its-backup-chain-that-can-serve.md) (the Barkeeper's session takes a backup, and a refused key stands under what waits on the engineer), [1671d](1671d-replay-and-doctor-name-the-agent-of-an-attempt.md) (replay's finished line names the agent asked for too) and [2366](2366-the-overview-lists-held-tickets-read-from-github.md) (the overview holds the agents' standing too)

## Context
With a backup chain (ADR 1599b) a step goes on while its agent is out, and only serve's output and the event log say so.
A refused key that has a backup stands nowhere as something the engineer must put right, the Barkeeper's session takes no backup, and no report says what each agent spent.

## Decision

### One reading of the chain's answers
- `foedrum status`, `foedrum barkeeper --json` and the Barkeeper's start text read which agent is out from the backup chain itself, so they say what a start would find.
- **An agent is out** when a brewer step of the Brewery's or a default recipe, or the Barkeeper's session, asks for it by name, it has a backup, and it cannot serve the level asked.
  The line is `<agent> is out, running on <backup>`, with ` for <levels>` where not every level asked of it is out for the same reason, one line for each reason, and without `, running on …` where none of the chain can serve.
  Where the Barkeeper's session passes over the backup that the steps of its level run on, a line ` for the Barkeeper` names its own.
- **A person must put right** an agent in use, backups included, that has no `claude` or no login, or else a refused key that no later reply of that agent cleared.
  It stands under what waits on the engineer, also once the 15 minutes of ADR 1599b have passed and the key is tried again.
  An agent that is only out of tokens does not, since the limit ends by itself.

### The Barkeeper's session takes a backup
- The session opens on the first agent of its agent's chain that can serve, with that agent's model, effort and login `settings`.
  A backup without a model for the level or a word for the effort is passed over.
- When none can serve, it opens on its own agent, whose program says what is wrong.
- A discussion (`foedrum discuss`) takes no backup.

### Replay, doctor and brewers
- `foedrum replay` ends the finished line of an attempt that ran on a backup with `, agent <name>, asked for <name>`.
- Doctor lists the backups of each brewer step's agent under its line, in the order they are tried.
- `foedrum brewers` also gives the tokens per agent, counting an attempt for the agent it ran on.
- `--since` and `--until` take a day as `YYYY-MM-DD` in the machine's time zone, both included, and count the attempts that started in that period; a `--since` after `--until` is refused.

## Consequences
- `status`, where an agent has a backup, and `barkeeper --json` run `claude --version` and `claude auth status` outside any sandbox, as serve does, and no ask starts a model.
- The Barkeeper's session may run on a backup's login.
  Serve's start and doctor do not check the backups of the Barkeeper's agent for its level and effort, unless a brewer step's chain holds them.
- An agent's own words on its limit reach the start text only inside its nonce tags; `barkeeper --json` holds them as plain JSON strings.
- An agent named only by a repository's own recipe is not shown as out.

## Alternatives considered
- **Reading `status` from the event log alone.** It would miss an agent with no login or no `claude`, and could differ from what a start does.
- **Listing an agent that ran out of tokens as waiting on the engineer.** There is nothing for the engineer to put right.
