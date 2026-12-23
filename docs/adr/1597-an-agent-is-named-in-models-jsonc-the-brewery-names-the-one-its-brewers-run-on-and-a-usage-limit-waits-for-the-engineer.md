# 1597. An agent is named in models.jsonc, the Brewery names the one its brewers run on, and a usage limit waits for the engineer

Date: 2026-12-07 · Status: Accepted · Amends [0046](0046-only-the-runners-settings-the-init-check-and-a-line-by-line-stream.md) (the runner's settings file may carry an agent's login), [0091](0091-a-run-out-usage-window-blocks-on-the-environment.md) and [0206](0206-a-run-out-usage-window-holds-every-brewer-attempt-until-it-reopens.md) (a usage limit makes the batch Stuck again, and holds no brewer), [0153](0153-foedrum-s-defaults-map-their-own-model-aliases.md) and [0397](0397-recipe-steps-name-a-model-level-and-an-effort-of-foedrum-s-own-which-models-jsonc-translates-for-the-agent.md) (the file holds one block per named agent, merged by name, not one fixed `claude` block), [0414](0414-attempt-settings-name-no-login-places-the-agent-s-sandbox-hides-the-person-s-logins.md) (the sandbox hides by name the variables an agent's `env` sets too), [0416](0416-models-jsonc-keeps-a-tasted-list-the-latest-flight-of-each-brewer-recipe-level-and-effort.md) (the tasted list is each agent's), [0419](0419-doctor-lists-the-untasted-models-in-use-and-the-cheaper-levels-a-tasting-could-try.md) (doctor reads the tasted list of the agent in use) and [1399](1399-foedrum-status-counts-the-check-slots-as-the-driver-does-and-names-the-cap-serve-runs-with.md) (no Brett step is held by a closed window, since none closes) · Supersedes [0215](0215-an-opus-or-sonnet-limit-holds-only-the-brewers-of-its-family.md) · Amended by [2118](2118-foedrum-looks-only-for-weekly-usage-windows.md)

## Context
Every brewer runs as one agent, `claude`: `models.jsonc` has one fixed key, and the code reads it by that name.
How claude is logged in is not Foedrum's choice: the runner starts claude with its own settings only (ADR 0046), so a login kept in the person's settings file does not reach a brewer, while a subscription login, or an `ANTHROPIC_*` variable in the engine's environment, does.
The engineer who runs out of subscription tokens has no simple way to go on with API tokens.
Foedrum handles no billing and should not: the engineer decides which agent brews, finds out by trying which brewers on which agent keep the Brewery going, and may also just wait for the next budget cycle.
Today a run-out usage window holds every brewer of every batch until it reopens (ADR 0206, ADR 0215) and nobody is asked, while a spend limit makes the batch Stuck (ADR 0129).

The maintainer decided on 2026-12-07 that a usage limit makes the batches Stuck for the engineer, as a spend limit does, and that each agent holds its own full copy of the levels, efforts and tasted list.

## Decision

### Named agents
- **The top-level keys of `models.jsonc` name agents.** An agent is a strict block: a required `kind` (`claude`, the only kind for now), optional `settings`, and its `models`, `efforts` and `tasted` list as the `claude` block had them.
  A name is a path-safe id (`claude_sub`, `claude_api`).
  The old `claude` block names no kind, so it is refused at `claude.kind`: no compatibility key, nothing is published yet.
- **Foedrum's defaults ship one agent, `claude_sub`**: `claude -p` exactly as the runner calls it, with no settings of its own.
- **Each agent is a full copy.** `claude_api` repeats `claude_sub`'s maps; nothing is inherited from another agent.
  The merge over Foedrum's defaults is by name and entry by entry (ADR 0153): the Brewery's agent of a default's name has its `models`, `efforts` and `settings` over the default's and its tasted entries over the default's by combination; an agent only the Brewery names is whole as written.

### The agent's login is a value in `settings`
An agent may name `settings`, which the runner adds to the attempt's own settings file as written: an `apiKeyHelper` and an `env`.
Foedrum stores no key, reads none, runs no helper and checks nothing about billing.
- **Why a value and not the path of a settings file the engineer keeps outside the Brewery.** The runner passes one `--settings` file and `--setting-sources ""` keeps every other out (ADR 0046); a path would make Foedrum read a file outside the Brewery whose content it cannot check against the strict schema before it is written, where a value is checked once, when `models.jsonc` loads and again when the file is written.
  The Brewery's own file shows everything an attempt gets.
  The cost is that an `env` value written there can hold a key, which a repository would then hold: an `apiKeyHelper` names a script and keeps the key out, and is the way to log in.
- **Only a login.** The schema takes `apiKeyHelper` and `env` and no other key, so an agent adds neither a rule, a hook nor a model.
  An `env` name the runner forces on a brewer, a GitHub token or `ANTHROPIC_MODEL` is refused at its name, in any case: claude applies a settings file's `env` over the brewer's minimal environment (ADR 0046), so an agent adds a login and never undoes that environment, a brewer's `PATH`, `HOME` or git configuration, or the model.
  The other `ANTHROPIC_*` names (`ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`) pass.
  One check sits where `models.jsonc` loads and again where the settings are built, so the attempt's file never holds what the schema refuses.
- **The sandbox hides by name each variable an agent's `env` sets** from sandboxed commands, beside the `ANTHROPIC_*` variables serve passes to claude (ADR 0414), since a sandboxed command would inherit them.
  A key that reaches claude through an `apiKeyHelper` is no variable of claude's environment, so the sandbox has nothing to hide for it.

### The Brewery names its agent
- `foedrum.jsonc` takes `agent`, a name, default `claude_sub`. Every brewer step runs on it.
- Serve, brew, resume and doctor refuse a start whose `agent` names no agent of the merged `models.jsonc`, in one line that names it and the agents the file defines.
  Each step's level and effort is checked against that agent's maps, not another's, with the line `which the agent "<name>" in models.jsonc has no model for` (or `effort for`).
- `foedrum doctor` prints `Agent: <name>` when `foedrum.jsonc` reads, and its `Tasting:` line reads that agent's tasted list.

### A usage limit waits for the engineer
- **A usage limit ends the attempt blocked on the environment**, as a spend limit does (ADR 0129): its summary names the limit and its reset as claude wrote it and says what the engineer does, `no request goes through until then, so switch the agent or wait, then retry the step`.
  The batch is Stuck with the usual options; nothing else is held and nothing waits for a reset.
- **What read the hold, and what replaces it.** The decider's `finish` closed the window and rescheduled the step, `reopen` opened it, and `expire` refused a scheduled attempt while any window was closed; the supervisor issued `reopen` and held every unstarted deadline; the driver's `heldByWindow` skipped each brewer's start by its model family; the status comment and `foedrum status` showed the window and `foedrum replay` listed its events; the check slots did not queue a check behind a Brett step a window held.
  All are removed, with the events `usage.window_closed` and `usage.window_opened`, `usageLimited` on `step.finished`, the fold's `usageWindows`, the family lookup and the reset reader.
  A Stuck usage limit shows as any blocked batch does: in the status comment's Stuck section, `foedrum stuck` and `foedrum status`, with its summary.
  The ending still carries `usageLimit` (the limit and its reset) from the runner's reading of the stream; the decider no longer reads it.

### A running batch, and a resumed session, when the agent changes
- **The agent is read once, when serve starts.** `foedrum.jsonc` is read in the setup, so changing the name and restarting serve is the whole switch; a running serve never sees the new name.
  `foedrum brew` and `foedrum resume` read it when they run.
- **An attempt uses the agent of the setup in force when it starts**, not the one in force when its step was scheduled: its plan is built at its start from the setup's agent.
  The recipe is the other way (ADR 0260, ADR 0265, ADR 0309): a brewer stays in the recipe it was scheduled under, since a recipe is the batch's own, while an agent is the Brewery's.
  A step scheduled before the restart and started after it runs on the new agent.
- **A resumed session** (ADR 0117) is continued under the new agent's login: the attempt asks claude to resume the session id of the attempt before it with the new settings.
  The same `claude` with another login probably keeps the session's files, which is a guess no test here checks: no test starts claude.
  When claude cannot find the session, the attempt ends as ADR 0117 says, a retryable failure that starts a fresh session on its retry.
  The plan test shows a resumed attempt gets the same extra settings as a new one.

## Consequences
- The engineer switches agents by editing `foedrum.jsonc` and restarting serve, and retries the Stuck batches; a batch Stuck on a limit is never retried by Foedrum itself.
- A run-out window no longer holds the Brewery's other work: a batch whose brewer meets the same limit is Stuck too, one at a time, until the engineer switches or waits.
- Nothing in the event log reads a window: a log written before this change has events the fold refuses, which pre-publish needs no reader for.
- The Brewery's own `models.jsonc`, if it has one, renames its `claude` key to `claude_sub` and adds `"kind": "claude"` by hand.
  `foedrum.jsonc` needs no line.
- Not here: an agent per recipe step or per brewer, other vendors' agents, anything that reads credit, cost or a date.

## Alternatives considered
- **A path to a settings file the engineer keeps outside the Brewery.** Foedrum would read a file it cannot check before writing it, and a second place would hold what an attempt gets.
- **An agent that inherits another's maps.** The maintainer decided on a full copy: an agent's maps are its own to change, and the merge needs no inheritance rule.
- **Keep the hold and add the agent.** The engineer would still not be asked, and the hold hides a limit that switching the agent ends at once.
- **Read the agent when each attempt is scheduled.** It would make a restart no longer the whole switch, and give one batch two agents' maps in one recipe.
