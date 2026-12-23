# 1977. The retry of an interactive session whose out doc was refused continues that session

Date: 2026-12-18 · Status: Accepted · Amends [0222](0222-a-recipe-s-brewer-step-may-be-interactive.md) (a retry of an interactive step opens a fresh session, unless its session's out doc was refused) and [0486](0486-an-answer-resumes-the-session-that-asked-for-every-brewer.md) (its "interactive step is unchanged" holds for an answer only) · Amended by [2131](2131-an-attempt-that-cannot-reach-github-at-its-start-waits-and-tries-again-and-spends-no-attempt.md)

## Context
An interactive step's out doc is read only once the person has closed claude, as every attempt's is, and a refused one fails the attempt.
The retry then opened a new session ([ADR 0222](0222-a-recipe-s-brewer-step-may-be-interactive.md)), with the reason in its prompt and none of the conversation.
In the stocktake walk-through of PR #1975 the engineer settled all 7 findings with the session, which then wrote a plan with a key no order has; the plan was refused once the session had ended, and the retry made the engineer settle the 7 findings again.
A headless brewer is sent back inside its own session ([ADR 0117](0117-a-retry-resumes-the-session-of-the-attempt-before-it-in-that-attempt-s-worktree.md)); an interactive one was not.

## Decision
- **A retry of an interactive attempt whose session exited and left an out doc that was missing or invalid continues that session**, in the worktree that made it, whatever the brewer's `retryMode`.
  The attempt's own reason says it: `settleAttempt` words it `the out doc <file> is missing` or `the out doc <file> is invalid: <reason>`, and a reason that only quotes those words later is another failure.
  Only the attempt right before the retry counts, so a refusal followed by another failure opens a new session.
- **An interactive session has no claude report, so such an end counts as a session claude started.**
  `resumeOf` then answers as for any retry: the recorded session and its worktree, or a fresh start with the reason it could not resume, as ADR 0117 says.
- **Every other end of an interactive attempt opens a new session as before**: it could not start, its setup failed, its process failed or was killed, it was stopped.
- **The first message of the resumed session says the out doc was refused.**
  `resumeArgs` takes an optional first message, one line that is no option, right after `--resume <id>` as `interactiveArgs` puts it for a new session.
  The runner writes the plan's whole prompt to the prompt file the message points at: the words for a refused out doc (`goOn`: fix the out doc, change nothing else unless the engineer says so) and the retry input with the exact reason.
- **The runner opens a plan by its session's kind**: a resumed plan of an interactive step opens with `--resume`, a new one with `--session-id`.

## Consequences
- What the engineer settled in the session is kept; the session fixes its out doc and ends.
- The out doc the session wrote is cleared before it is resumed, as before any attempt: the session writes it again from its conversation.
- The brewer text of a stocktake walk-through can say that a refused plan comes back to the same conversation with the reason.

## Alternatives considered
- **A command the session calls to check its out doc before it ends.** It catches a refusal sooner, but needs a new command and a tool permission for every interactive brewer, and the model has to remember to call it; resuming covers every interactive brewer and every refusal. The command can come later on top of this.
- **A marker on the attempt's outcome.** It would change the event schema for what the reason already says, which a reader of the log sees too.
