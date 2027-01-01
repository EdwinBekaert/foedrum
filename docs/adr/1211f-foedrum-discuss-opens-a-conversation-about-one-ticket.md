# 1211f. `foedrum discuss` opens a conversation about one ticket, which may rewrite it

Date: 2027-01-01 · Status: Accepted · Amends [1211a](1211a-foedrum-barkeeper-opens-a-session-that-runs-only-foedrum-s-commands.md) (a second session of the Barkeeper's kind, in permission mode `default`, whose shell runs four commands about one ticket, and whose hook takes `'\''`), [0368](0368-an-issue-changed-after-its-approval-asks-the-engineer-whether-to-continue.md) (an approved rewrite asks no continue or stop), [1211b](1211b-the-barkeeper-keeps-notes-and-a-fresh-session-starts-from-the-store.md) (the start text lists talks to suggest and not nows), [2226a](2226a-the-engineer-hands-the-barkeeper-each-right-by-kind.md) (`foedrum not-now` needs no right), [2226d](2226d-the-barkeeper-changes-the-counts-and-gives-the-nipper-small-work.md) (`nipper` refuses an issue that holds a discussion's comment, and takes an approved rewrite as the engineer's text) and [2425](2425-an-order-s-approval-is-checked-where-its-text-is-read.md) (an approved rewrite is no change the order check asks about)

## Context

The Barkeeper has one conversation, about everything that waits. A ticket that leaves a choice open needs a long talk with the code at hand, and nobody but the engineer could bring what was decided into the ticket's text.

## Decision

- `foedrum discuss <issue>` opens a claude session bound to that ticket, on the Barkeeper's agent, model and effort, with its hook, no setting source, strict MCP, no edit or agent tool, and no `CLAUDE.md` or auto memory. It runs in permission mode `default`, so nothing is decided for the engineer. It keeps slash commands, so `/compact` works, and disables the bundled skills.
- It reads a read-only checkout of the ticket's repository and, for a Brewery issue, of the target repository its first line names. A path rule denies it the Brewery's folder, which claude starts in.
- Its shell runs `foedrum talk read`, `comment`, `rewrite` and `done`. `FOEDRUM_SURFACE=discussion` and a file in the session's folder bind them to the ticket, so no command takes an issue number, and every other `foedrum` command is refused in it.
- `rewrite` always asks in the permission prompt, which shows the whole command. It is refused when the title or text changed since the session last read them, and while an order of the ticket runs. Foedrum's marker lines and a Brewery issue's target line stay.
- A rewrite the engineer approved counts as the engineer's text. Since gh's login makes it, the ledger keeps the time of each change it made, and the order check, a pull request's title and `nipper` leave exactly those out.
- A comment ends in a marker, so no brewer reads it, and `nipper` refuses an issue that holds one unless asked through `foedrum once`. It asks first where the repository is public or GitHub did not say, and on a Brewery issue that names a target repository.
- Mentions, closing keywords, issue links and markers a text adds are made harmless before it goes out, and a text with a secret-shaped part is refused.
- The Barkeeper suggests a talk and never opens one. `foedrum not-now <issue>`, which needs no right, holds a suggestion back until the ticket's title, text, labels or comments change.
- The talks, the not nows and the rewrites are `effect.applied` entries of the issue ledger, so the log gains no event type.

## Consequences

- A ticket's text reaches a model that reads code, may ask for web requests and posts on GitHub under the engineer's login. What holds it: the four commands, the prompt before each rewrite, web request and public comment, and the engineer reading those prompts. A comment on a private ticket with no target line goes out unasked.
- GitHub has no conditional write, so a change made between a rewrite's read and its write is overwritten.
- A change a rewrite made that GitHub does not yet list when the command reads the changes is not recorded, so the order check asks about it. Neither is one whose changes cannot be read after the write, and there the command says that the ticket was rewritten but not recorded.
- A ticket whose whole text does not fit in the hook's 10,000 characters a command cannot be rewritten from a discussion.
- Mentions and links that a text adds are made harmless inside fenced code too, since only inline code spans are left as typed.
- The session opens only where claude is 2.1.295 or later, as the Barkeeper's does. No test runs a real claude.
- **Migration:** none until the first publish.

## Alternatives considered

- **Comments only:** the decisions then stay beside a ticket that says something else, and the brewers read the ticket.
- **A command that takes a file:** the session may not write one, and a file could be any file.
- **Counting every change of gh's login as the engineer's:** a brewer or a script under that login would then pass the order check.
- **The Barkeeper's session talking it through:** it holds everything that waits, and its rights reach every order.
- **`--disable-slash-commands`:** it makes `/mcp` and `/compact` unknown.
