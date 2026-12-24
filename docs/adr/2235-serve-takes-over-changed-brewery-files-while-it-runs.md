# 2235. Serve takes over changed Brewery files while it runs

Date: 2026-12-24 · Status: Accepted · Amends [0169](0169-house-yeast-rules-reach-a-batch-s-brewers-by-scope-and-lens.md) (a running serve takes changed house-yeast rules of the Brewery over, with no restart), [0841](0841-a-hop-scout-looks-up-an-order-s-outside-questions-before-deep-mash-s-plan.md) (a running serve takes a changed `webAccess` over), [1597](1597-an-agent-is-named-in-models-jsonc-the-brewery-names-the-one-its-brewers-run-on-and-a-usage-limit-waits-for-the-engineer.md) (a changed `agent` counts from the next step, with no restart), [1758](1758-limits-hold-answers-and-continued-stuck-orders-held-pushes-retry-ci-step-named-counts-live.md) (the two counts are read with every other setting, not on their own at every tick), [1802](1802-a-plan-makes-fewer-bigger-sub-orders-and-the-brewery-sets-their-size.md) and [2116](2116-a-plan-aims-at-the-brewery-s-sub-order-size-and-keeps-an-order-whole-up-to-its-most.md) (a running serve takes changed sub-order sizes over), [1893](1893-foedrum-jsonc-schedules-are-run-by-serve.md) (a running serve opens a new entry's first issue at its next read of the schedules, not at its next start) and [2058](2058-serve-starts-the-later-round-of-a-reviewed-pull-request-once-it-is-ready-green-and-quiet.md) (a takeover starts the quiet wait again, as a restart does)

## Context

Serve read its settings once, at its start, so replacing an agent, a model, a recipe or a house rule took a restart, which stops every running step.
Only `concurrency` and `checkConcurrency` were read again while it ran.

## Decision

- **Serve watches the files a start reads:** `foedrum.jsonc`, `models.jsonc`, `.foedrum/local.jsonc`, and the Brewery's recipes, brewers, lenses, `house-yeast/` and `test-maps/`.
  The operating system reports a change, and a check once a minute catches one it did not report.
- **All or nothing:** at the first tick after the files are quiet for a second, they are read and checked together with the checks of a start.
  With a mistake in any of them serve keeps the last good settings and says each problem, and says them again only when they change.
- **From the next step on:** an attempt keeps the settings it began with, and an effect is applied by the settings that called for it.
  An order under way gets the new ones at its next step, and one whose step is gone from its recipe goes Stuck for the engineer.
  What the engine itself decides by, such as where an attempt's end leads by its recipe, `openOrders` and `lessonRepeats`, is what is in force at that moment.
- **Each change is said in one line:** a setting with its old and new value, a file by what it is.
  Of an agent's `settings` only the name of what changed is said, and a line that looks like it holds a secret says no value.
- **A restart is needed** for `brewery`, `githubApi`, the work root, `keepAwake`, and the repositories: which ones, and each one's `source`, `base`, `alias` and clone.
  The store, the driver lock, the worktrees and the GitHub client are bound to these.
  Serve says `needs a restart` and takes over the rest of the same save.
- **The two counts go the same way**, so there is one mechanism.

## Consequences

- An engineer switches agents on a running serve: edit `foedrum.jsonc`, wait for serve to say the change, then `foedrum retry`.
- A count no longer follows `foedrum.jsonc` while another file has a mistake.
- The intake is made anew for new settings, so a line it says once, such as why an order waits, can be said again.
  What it keeps in memory goes with it: the quiet wait before a later round of a reviewed pull request starts again.
- What `foedrum doctor` found of the machine, and Foedrum's own default recipes and brewers, stay as serve started with them.
- `foedrum brew` and `foedrum resume` read the files at their start, as before.
- Existing Brewery: nothing by hand.

## Alternatives considered

- **Restart serve by itself on a change.** It stops the running steps, and a file with a mistake would leave no serve.
- **Read each file where it is used.** A running step would change under its feet, and a half saved set of files would be taken over.
- **Rely on the operating system's reports alone.** It can miss one, on a network drive or past its watch limit.
