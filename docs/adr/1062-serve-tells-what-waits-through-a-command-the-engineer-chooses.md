# 1062. `serve` tells what waits through a command the engineer chooses

Date: 2026-12-24 · Status: Accepted · Amends [0063](0063-foedrum-serve-its-configuration-and-wiring.md) (the `notify` and `quietHours` keys of .foedrum/local.jsonc, which `doctor` reads too) and [0033](0033-chaos-tests-effects-found-by-key-and-leases-at-start.md) (an effect whose target cannot be asked for its key)

## Context
When a batch goes Stuck, Foedrum edits its status comment and sets a label, and its reminder edits the same comment (ADR 0025, ADR 0330). Foedrum writes as the person's own `gh` login, and GitHub, as we know its behaviour and did not check with Foedrum, notifies nobody of an edited comment, a label or a person's own comment. What waits stays unseen until the engineer looks.

The maintainer settled on 2026-12-23 that one setting names a command and Foedrum runs it with a short message. The engineer chooses the service behind it, so Foedrum knows none and keeps no login or key for one.

## Decision

### The setting
`.foedrum/local.jsonc` takes `notify`, a command line with a per-platform form as a check's has, and `quietHours`, two local times. No committed file can name the command, since it runs on the machine. `foedrum serve` follows both while it runs, as it does its other settings (ADR 2235): what it holds then goes by the new ones. It says `notify changed` and never the command, whose address can be secret. Without `notify` nothing changes.

### What waits
After each tick serve reads from its state each Stuck batch (a question, a plan to approve or a stop, as its lane label sorts them) and each pull request of a batch on tap that is ready to merge. The one Foedrum follows, a draft until its merge brief (ADR 0350), is ready once that brief is current. Any other with no recorded end, one someone else pushed to included, gets no brief and waits at once. Serve switches no agent by itself (ADR 1597), and a weekly usage limit that ran out ends its attempt blocked on the environment, so its batch is Stuck: a stop.

### The message
It goes to the command's standard input, never its command line, and says for each thing the order's name, what it asks and the address. It holds no title and no text of an issue or a model, since it may go to an outside service.

### When
What comes within a minute goes in one message, and what comes in quiet hours goes together after them. What no longer waits by then is dropped. Each thing is recorded in the effect ledger (`notify.stop.<remindAt>`, `notify.merge.<attempts>.<url>`) once its message goes, so a serve started again tells only what was never sent: a reminder of a stop has a new time and is told again, and a pull request whose batch brewed again is ready once more.

### Failure
A command still running after 30 seconds is stopped with its process tree. That and an exit code other than 0 are one line of serve's output. No tick waits for the command, and a failed message is not sent again.

`foedrum notify --test` sends an example, and `foedrum doctor` prints a `Notify:` line.

## Consequences
- The command runs as the user with serve's environment, in no sandbox.
- An existing Brewery need change nothing. The first serve after a machine names a command tells everything that waits then.
- A pull request Foedrum follows is not told when its batch comes on tap: while it has no current merge brief, it sends nothing.
- The record is written when the command starts, not when it ends: a message the command lost is not repeated, except by a stop's reminder.
- A serve that a wind-down ends does not wait out the minute: it sends what it holds, unless quiet hours hold it, and waits for the command before it stops. What quiet hours hold then, or a serve that ends another way still holds, goes with the next serve if it still waits.
- `foedrum brew` sends nothing: the person who runs it reads its terminal.
- The notifier takes the kinds handed over and what is left to the engineer, and serve passes neither yet: when the Barkeeper's hand-over comes (#2226), it will set them.
- Nothing is sent when serve itself no longer runs: when #2227 comes, the Barkeeper's watcher will send that message.
- A failed command is named in serve's output only: when #2230 comes, the panel will name it too.

## Alternatives considered
- **A service built in:** rejected by the maintainer. Foedrum would keep its key.
- **The message as an argument of the command:** rejected. A shell reads the line, and text in it could become a command.
- **A table of the store instead of the ledger:** rejected. The ledger already records once, and a message is an effect outside Foedrum.
- **Record a thing once its command succeeded:** rejected. It would need retries and their limit, which the order does not ask for.
