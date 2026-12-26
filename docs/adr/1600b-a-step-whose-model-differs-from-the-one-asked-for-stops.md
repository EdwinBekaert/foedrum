# 1600b. A step whose model differs from the one asked for stops and asks

Date: 2026-12-26 · Status: Accepted · Amends [1600a](1600a-each-agent-is-one-object-and-claude-is-the-first.md) (the object's facts are typed and the engine reads no words of its program), [0047](0047-the-claude-brewer-runner-its-stream-endings-and-progress.md) (a refused model and a refused key are facts of their own, and a message's model is read), [0048](0048-retried-pre-stream-failures-commit-detection-and-out-doc-identity.md) (a refusal of the key on stderr is the refused key fact), [0091](0091-a-run-out-usage-window-blocks-on-the-environment.md), [0129](0129-a-spend-limit-or-a-too-low-credit-balance-blocks-on-the-environment.md), [1597](1597-an-agent-is-named-in-models-jsonc-the-brewery-names-the-one-its-brewers-run-on-and-a-usage-limit-waits-for-the-engineer.md) and [2118](2118-foedrum-looks-only-for-weekly-usage-windows.md) (a run-out limit is one typed fact, recorded on `step.finished`), [0116](0116-the-driver-records-each-attempt-s-session-and-claude-s-report-goes-on-step-finished.md) and [1671c](1671c-a-brewer-attempt-records-its-agent-and-no-login-source.md) (the report is `program`), and [0117](0117-a-retry-resumes-the-session-of-the-attempt-before-it-in-that-attempt-s-worktree.md) (a lost session is a mark on the outcome)

## Context
A recipe step names a model level, and `models.jsonc` says which model that is for the agent. Nothing checked that this model then ran: a run on another one, such as a fallback the program chose itself, ended as any other, and its work and its cost were taken for the level's.

[ADR 1600a](1600a-each-agent-is-one-object-and-claude-is-the-first.md) made each agent an object, but the engine still knew claude's words: it read the turn limit from an error text and a lost session from how a reason began. A second agent would have ended those ways differently, or not at all.

## Decision
- **An agent's object turns its program's texts into typed facts**: out of tokens (a usage window, a spend limit or a low credit balance) with the models it holds for, a refused key, out of turns, a refused model, a switched model and a lost session. `settleAttempt` reads those facts alone, and names the program by the object's name.
- **An Opus or a Sonnet limit holds for that model family.** A weekly limit, a spend limit and a low credit balance hold for every model.
- **Each message of the main thread is compared with the model asked for**, on a fresh run, a resumed one and a send-back. The first from another model stops the run, and the attempt is blocked on the environment: `strong of claude_sub asks for opus, but claude-sonnet-5-5 ran`. A helper agent's messages and claude's own `<synthetic>` ones are not compared.
- **An alias is held to its family**, since what it stands for changes with claude's version; a full id is held to itself, with or without the 1M context mark, a date or `latest`, or a provider's prefix and version; a cloud resource's or a gateway's name is the id it ends in, a dot in its version read as a dash. Where the run's variables set `ANTHROPIC_DEFAULT_<FAMILY>_MODEL`, the alias is the model named there when the name holds `claude`, and otherwise that name or a model of the family. `opusplan` is held to Opus or Sonnet, and `default` and `best` to nothing ([how a brewer runs](../design/recipes/how-a-brewer-runs.md)).
- **A refused model blocks the step**, naming the model, the level and the agent.
- **A refused key is that fact and nothing more.** claude's words for it may quote part of the key, so the fact carries none of them, its rule is the first of `settleAttempt`, ahead of every rule that quotes a run's words, its summary is fixed, and `step.finished` records `refusedKey: true`. A failed call counts only when it ends the run: not a helper agent's, and not one before a successful `result`.
- **What the engine does take from an agent's text** (an error, a lost session, a limit, a reset, a model's name) is one line, replaced whole when it looks like a secret, and only then cut at 200 characters, in claude's reader as in the engine.
- **`step.finished` records `outOfTokens` or `refusedKey`** on those ends and on no other, and the program's version and model as `program`, which replaces `claude`.
- **A lost session is the failed outcome's `lostSession`**, never the start of its reason.

## What an existing Brewery must do
Stored events written before this change that hold a `claude` report on `step.finished` stop parsing. Before the first publish no compatibility or migration code is kept (CLAUDE.md), so the Brewery's events are changed by hand once, after this merges and with no `foedrum serve` or `foedrum brew` running, in its store (`.foedrum/index.db`) and its state branch: in every `step.finished` event, rename the key `claude` to `program`. Its value does not change. The store's `events` table refuses an update through its trigger `events_no_update`, so that trigger is dropped for the change and created again as it was. The state branch takes the change as a new commit made in its state worktree and pushed, since a store with unpushed events stops as diverged on a commit its worktree does not hold, and never as rewritten history, on which Foedrum stops too ([ADR 0024](0024-state-branch-layout-outbox-and-divergence.md)). Until the change is made, `foedrum doctor` says on its `Tasting:` line that the event log cannot be read.

A failed outcome stored before this change has no `lostSession`, and needs no change: it is read as any other failure.

## Consequences
- A step can stop where it went on before, when the program runs another model than the one the level names. The engineer retries it, or names in `models.jsonc` a model the agent runs.
- A wrong comparison would stop every batch of a Brewery, so an alias is compared by family and not by one id.
- The attempt that stopped is blocked whatever out doc it wrote, as a send-back's first run may have; its worktree and session stay, for a retry to resume as after any other end.
- An interactive session has no stream, so its model is not compared.
- A second agent's limit, refused model, turn limit and lost session end as claude's do, once its object says the facts.

## Alternatives considered
- **Compare the model of the init event, or of the result's `modelUsage`.** The first says what was asked, not what answered; the second comes when the work is done, and counts helper agents' models too.
- **Record the switch and go on.** The step's work would be taken for the level's, and nobody would be asked.
- **Hold an alias to one id.** Every new model of claude would stop every batch until Foedrum learnt it.
- **Show what claude said of a refused key with the key cut out.** How claude masks a key is its own, and no test holds it.
