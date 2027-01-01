# A usage limit

When claude hits a weekly usage limit of its subscription and the agent names no [backup](#the-backup-chain), the batch is Stuck for the engineer, who decides: switch the agent, or wait for the next budget cycle, then retry ([ADR 1597](../../adr/1597-an-agent-is-named-in-models-jsonc-the-brewery-names-the-one-its-brewers-run-on-and-a-usage-limit-waits-for-the-engineer.md)).
The engine holds no other batch and waits for no reset.

Without a backup:

```mermaid
flowchart LR
  L["an attempt ends:<br/>You've hit your Opus limit · resets 3:45pm"] --> B["blocked on the environment,<br/>step.finished with the summary and outOfTokens"]
  B --> S["batch.stuck: the step waits for a person"]
  S -->|"switch the step's agent,<br/>foedrum retry once serve said it"| R["a new attempt on the new agent"]
  S -->|"wait for the reset, foedrum retry"| R
```

- An agent's object says a run-out limit or balance as one typed fact, out of tokens: a usage `window` with its reset, a `spend` limit or `credit`, and the models it holds for ([ADR 1600b](../../adr/1600b-a-step-whose-model-differs-from-the-one-asked-for-stops.md)).
  claude's Opus and Sonnet limits hold for that model family (`models: "opus"` or `"sonnet"`); its weekly limit, a spend limit and a low credit balance name none, and hold for every model.
- claude's reader takes the three weekly limits (`weekly`, `Opus`, `Sonnet`) as a `window` ([how a brewer runs](../recipes/how-a-brewer-runs.md), [ADR 0091](../../adr/0091-a-run-out-usage-window-blocks-on-the-environment.md), [ADR 2118](../../adr/2118-foedrum-looks-only-for-weekly-usage-windows.md)).
  The summary names the limit and its reset as claude wrote it, and what the engineer does: `claude hit its <limit> limit, which resets <reset>: no request goes through until then, so switch the agent or wait, then retry the step`; another agent's names its own program.
- `step.finished` records the fact as `outOfTokens`, beside the blocked outcome; only the [backup chain](#the-backup-chain), [what is said of the agents](#what-is-said-of-the-agents), doctor and serve's start read it back.
- The 5-hour window is not read, by either name claude gives it (`session limit`, `5-hour limit`): its attempt fails as any other, and the step's retries apply; doctor says so under what claude cannot do: while the 5-hour limit holds, doctor and serve's start may still say claude can serve ([ADR 1600g](../../adr/1600g-an-agent-says-whether-it-can-serve-and-what-it-cannot-do.md)).
- Doctor and serve's start read from the event log the limits and refused keys an agent's attempts recorded, by the agent's name, and tell each that still holds with when it was, a usage window's with the reset as the agent wrote it, on one line; it refuses no start.
  An Opus or Sonnet limit holds for the levels that run on that family, and goes once a later attempt of that agent on a model of the family records output tokens; a weekly, spend or credit limit and a refused key hold for every model and go after any later attempt of the agent that records output tokens.
  Nothing else clears one of these lines: a reset that has passed does not, and neither does a later attempt's recorded version and model, which claude reports before any reply.
  A backup chain holds the same facts only for a time (below).
- `finish` records an end blocked on the environment as it does for a spend limit ([ADR 0129](../../adr/0129-a-spend-limit-or-a-too-low-credit-balance-blocks-on-the-environment.md)): `step.finished` with the blocked outcome and `outOfTokens`, then `batch.stuck`, or, with a backup to go on with, the step's next attempt ([moving on](#moving-on)).
  The Stuck options are the usual ones for a blocked batch: `retry`, `skip`, `recipe`, `rewind` and `cancel`.
- No batch is held: another batch's brewer starts at once, on the same limit too when its agent has no backup, and meets it itself.
  A check step, an action step, an effect and the intake never waited for one.
- A running serve takes the switch over with no restart ([while serve runs](../recipes/configuration.md#while-serve-runs), [ADR 2235](../../adr/2235-serve-takes-over-changed-brewery-files-while-it-runs.md)): a retry after its line `agent claude_sub -> claude_api` is a new attempt on the new agent.
  A step that [names its own agent](../recipes/recipes.md) is switched in its recipe instead, and the line is `recipe <name> changed` ([ADR 1599a](../../adr/1599a-a-brewer-step-may-name-its-agent-which-wins-over-the-brewery-s.md)).
  After either switch, a brewer that resumes ([ADR 0117](../../adr/0117-a-retry-resumes-the-session-of-the-attempt-before-it-in-that-attempt-s-worktree.md)) asks claude to resume the session of the attempt before it under that agent's login.
  Such a switch gives claude no `--allow-account-switch` ([moving on](#moving-on)).
  Whether another login finds that session is claude's, not tested here; an attempt that cannot resume ends as ADR 0117 says, and the next one starts a fresh session, which [takes the worktree over](../recipes/how-a-brewer-runs.md#a-worktree-taken-over) when the session may be under another agent's login.
- The status comment and `foedrum status` show the Stuck batch with its summary, as for any blocked batch, and no line of their own.
- The usage window's two events, its fold, the supervisor's reopen and the driver's hold of ADR 0206 and ADR 0215 are gone.

**Code, what is remembered of an agent:** `rememberedByAgent` (`src/engine/agent-memory.ts`), read by `readTasting` (`src/cli/doctor-main.ts`), and the reason's wording and which model it holds for in `claudeCanServe` (`src/brewers/claude/serving.ts`)

## The backup chain

An agent of `models.jsonc` may name a [`backup`](../recipes/configuration.md#the-models), and that one its own, which makes a chain ([ADR 1599b](../../adr/1599b-a-step-runs-on-the-first-agent-of-its-backup-chain-that-can-serve.md)).

- Before each brewer attempt whose agent has a backup, the chain is asked in order, and the attempt starts on the first that can serve the step's model level.
  So a step goes back to its own agent by itself, and an agent without a backup is not asked.
- An agent is passed over when it has no model for the work, when it lacks the effort named for a [review](../humans/commands.md#the-verdict-and-the-review), or when its [agent object](../recipes/how-a-brewer-runs.md#the-agent-object) says it cannot serve it: `claude` is not installed, reports no version or is not logged in, or the event log still holds a limit or a refused key against it.
  So is one whose program is older than the version its object needs, `claude` older than 2.1.295 ([ADR 2052a](../../adr/2052a-every-run-session-and-check-takes-the-object-of-the-agent-s-kind.md)).
- Each agent's own program is asked `--version` and, unless the agent logs it in itself, the login check its object names (`claude auth status`).
  Both run outside any sandbox, with the 10-second deadline, and each answer is kept for a minute.
  An ask cut off at its deadline holds nothing against an agent, and none starts a model.
- What the log holds is cleared as for doctor (above), and also ends in time.
  A usage window's limit holds until its reset: the moment claude's `rate_limit_event` gave for that window, recorded as `resetsAt`, or else the text, such as `3:45pm`, `Mon 12:00am`, `6pm (Europe/Paris)` or `Dec 28, 2pm (UTC)`.
  The text is read in the time zone it names, or else the machine's, as the next moment that matches, or the one just past for up to an hour.
  A spend limit, a low credit balance, a refused key and a reset of another form, already past when the limit was met or more than 8 days after it, hold for 15 minutes; the next attempt after that tries the agent.
- `foedrum retry` of a batch tries an agent whose key was refused before the retry again at once, for that batch's attempts alone.
- `step.started` records the agent the attempt ran on, with `asked` when it is another, and serve says for each agent passed over why, and when it is tried again where the log holds it.
- When no agent of the chain can serve, no worktree is made, and the batch is Stuck on the environment with each agent's reason and until when; the attempt is recorded `unserved` and costs no try.

### Moving on

- An attempt that ends with a run-out limit or balance or a refused key, whose asked agent has a backup, is recorded `movedOn`, costs no try, and its step is scheduled again at once.
  An attempt passes over the agents of the moves right before it that ended in the last 15 minutes, whatever the log holds against them.
  A try that could not reach GitHub, or that lost the session on another agent, does not end that run of moves; any other attempt does, an `unserved` one too, so a person's retry then asks each agent again.
- The attempt after it resumes the session in its worktree, whatever the brewer's `retryMode`.
  On an agent of another kind than the session started on, it starts a new session there instead, which [takes the worktree over](../recipes/how-a-brewer-runs.md#a-worktree-taken-over) ([ADR 1599c](../../adr/1599c-a-new-session-takes-over-the-worktree-of-one-that-cannot-go-on.md)).
  A run that moved on before claude opened its session, as when a backup's key is refused at the start, is passed over: the attempt after it resumes and is told what that run would have, the comments and reviews that run was told included.
  A resume that finds no session, on another agent than one whose login the session may be under, costs no try, and the next attempt starts a fresh one there, which takes the worktree over.
- The session may be under the login of each earlier run of it, back to the latest one claude reported.
  A resume that never reached claude is left out, and one that was cut off, which may have reached it, keeps the login before it too.
- A resume gives claude `--allow-account-switch` when one of those logins is another agent than the one it runs on, all of them are of the asked agent's chain, and claude, asked for its version before that start (an answer kept for a minute), reports 2.1.341 or later; an older one rejects the flag.
  The version the run before reported is not read, since a run that was cut off reported none.
  No other resume gets it, so a changed agent of a step or of the Brewery consents to no account switch.
- The 5-hour limit is not read, so it moves nothing.

A [review session](../humans/commands.md#the-verdict-and-the-review), a [small fix](../humans/commands.md#a-small-fix) and [the sanitizer](../recipes/brewers.md#the-sanitizer) take the first agent of the Brewery's agent's chain that can serve, and fail when none can.
They record no limit or refused key, so what they meet holds no agent back.
[The Barkeeper's session](../humans/barkeeper.md) takes the first agent of its own agent's chain that can serve too.

### What is said of the agents

`foedrum status` (without an order or `--watch`), [`foedrum barkeeper --json`](../humans/commands.md#the-overview) and [the Barkeeper's start text](../humans/barkeeper.md#what-it-knows-as-it-opens) read the chain's answers ([ADR 1599d](../../adr/1599d-an-agent-that-is-out-is-shown-with-what-runs-instead-and-tokens-are-counted-per-agent.md)).

- An agent is **out** when a brewer step of the Brewery's or a default recipe, or the Barkeeper's session (unless the Barkeeper is turned off), asks for it by name, it has a backup, and it cannot serve the level asked.
  The line is `claude_sub is out, running on claude_api`.
  It says ` for <levels>` after `out` where not every level asked of that agent is out for the same reason, as with a limit of one model family, one line for each reason, and has no `, running on …` where none of the chain can serve.
  A line of its own, `claude_sub is out for the Barkeeper, running on claude_spare`, says so where the Barkeeper's session passes over the backup that the steps of its level run on, since that one has no word for the session's effort.
  It goes once the agent can serve again.
- A person must put right an agent in use, backups and the Barkeeper's included, whose `claude` is not installed, older than 2.1.295 or not logged in, or else whose key was refused and no later attempt of it recorded output tokens.
  Such an agent stands under what waits on the engineer, with why and the fix, also while it is tried again after the 15 minutes.
  An agent that is only out of tokens does not.
- `status` says which agents are out and no more, and asks claude nothing where no agent has a backup.
  Where the Brewery's files give no reading, it says `the agents could not be read: <why>`.

**Code, what is said of the agents:** `readStanding` and `standingOf` (`src/cli/agent-standing.ts`) and `needsPerson` (`src/cli/agent-chain.ts`)

**Code, the backup chain:** `createAgentChain`, `chainBackups` and `defaultAgentFor` (`src/cli/agent-chain.ts`), `createChainMemory` and `heldUntil` (`src/engine/agent-memory.ts`), the pick at each start in `src/engine/driver-starts.ts`, what a move resumes and which attempts cost no try in `src/engine/session-resume.ts` and `countedAttempts` (`src/engine/decide.ts`), and the account switch in `src/brewers/attempt-plans.ts`
