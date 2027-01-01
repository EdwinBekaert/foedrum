# A usage limit

When claude hits a weekly usage limit of its subscription, the batch is Stuck for the engineer, who decides: switch the agent, or wait for the next budget cycle, then retry ([ADR 1597](../../adr/1597-an-agent-is-named-in-models-jsonc-the-brewery-names-the-one-its-brewers-run-on-and-a-usage-limit-waits-for-the-engineer.md)).
The engine holds no other batch, waits for no reset and reads none.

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
- `step.finished` records the fact as `outOfTokens`, beside the blocked outcome; nothing reads it back to hold or wait.
- The 5-hour window is not read, by either name claude gives it (`session limit`, `5-hour limit`): its attempt fails as any other, and the step's retries apply; doctor says so under what claude cannot do: while the 5-hour limit holds, doctor and serve's start may still say claude can serve ([ADR 1600g](../../adr/1600g-an-agent-says-whether-it-can-serve-and-what-it-cannot-do.md)).
- Doctor and serve's start read from the event log the limits and refused keys an agent's attempts recorded, by the agent's name, and tell each that still holds with when it was, a usage window's with the reset as the agent wrote it, on one line; it refuses no start.
  An Opus or Sonnet limit holds for the levels that run on that family, and goes once a later attempt of that agent on a model of the family records output tokens; a weekly, spend or credit limit and a refused key hold for every model and go after any later attempt of the agent that records output tokens.
  Nothing else clears one: a reset that has passed does not, since none is read, and neither does a later attempt's recorded version and model, which claude reports before any reply.
- `finish` records an end blocked on the environment as it does for a spend limit ([ADR 0129](../../adr/0129-a-spend-limit-or-a-too-low-credit-balance-blocks-on-the-environment.md)): `step.finished` with the blocked outcome and `outOfTokens`, then `batch.stuck`.
  The Stuck options are the usual ones for a blocked batch: `retry`, `skip`, `recipe`, `rewind` and `cancel`.
- Nothing is held: another batch's brewer starts at once, also on the same limit, and meets it itself.
  A check step, an action step, an effect and the intake never waited for one.
- A running serve takes the switch over with no restart ([while serve runs](../recipes/configuration.md#while-serve-runs), [ADR 2235](../../adr/2235-serve-takes-over-changed-brewery-files-while-it-runs.md)): a retry after its line `agent claude_sub -> claude_api` is a new attempt on the new agent.
  A step that [names its own agent](../recipes/recipes.md) is switched in its recipe instead, and the line is `recipe <name> changed` ([ADR 1599a](../../adr/1599a-a-brewer-step-may-name-its-agent-which-wins-over-the-brewery-s.md)).
  After either switch, a brewer that resumes ([ADR 0117](../../adr/0117-a-retry-resumes-the-session-of-the-attempt-before-it-in-that-attempt-s-worktree.md)) asks claude to resume the session of the attempt before it under that agent's login.
  Whether another login finds that session is claude's, not tested here; an attempt that cannot resume ends as ADR 0117 says, and the next one starts a fresh session.
- The status comment and `foedrum status` show the Stuck batch with its summary, as for any blocked batch, and no line of their own.
- The usage window's two events, its fold, the supervisor's reopen and the driver's hold of ADR 0206 and ADR 0215 are gone.

**Code, what is remembered of an agent:** `rememberedByAgent` (`src/engine/agent-memory.ts`), read by `readTasting` (`src/cli/doctor-main.ts`), and the reason's wording and which model it holds for in `claudeCanServe` (`src/brewers/claude/serving.ts`)
