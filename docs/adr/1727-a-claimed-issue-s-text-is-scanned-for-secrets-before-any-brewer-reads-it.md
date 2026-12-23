# 1727. A claimed issue's text is scanned for secrets before any brewer reads it

Date: 2026-12-10 · Status: Accepted · Amends [0368](0368-an-issue-changed-after-its-approval-asks-the-engineer-whether-to-continue.md) (a second check stands beside the order check, before the same attempts) and [0373](0373-a-label-approved-order-s-brewers-read-every-comment-made-before-its-approval.md) (what reaches a brewer is the text the scan passed) · Amended by [1729](1729-the-sanitizer-cleans-a-claimed-issue-s-text-of-what-is-aimed-at-an-ai-agent-and-foedrum-edits-it.md) and [2131](2131-an-attempt-that-cannot-reach-github-at-its-start-waits-and-tries-again-and-spends-no-attempt.md)

## Context
A claimed issue's body, its title and every comment made before its approval reach its brewers, whoever wrote them ([ADR 0359](0359-the-intake-takes-an-issue-only-when-someone-in-users-added-its-labels.md), [ADR 0373](0373-a-label-approved-order-s-brewers-read-every-comment-made-before-its-approval.md)). A person who opens an issue, or comments on one, may paste a key or a token into it by mistake. It then reaches a brewer's prompt, and a brewer may write it into a commit or an out doc.
`findSecrets` finds tokens, keys, credential assignments and long random strings, and runs before text goes public ([ADR 0079](0079-the-push-scans-the-batch-s-commits-for-secrets.md), [ADR 0088](0088-out-doc-text-that-looks-like-a-secret-is-left-out-of-the-pull-request-and-the-status-comment.md)). Nothing scanned a claimed issue's text.

The maintainer decided on 10 December: a no-model secret scan of all the text of every claimed issue, a stop when anything is found, showing it, and nothing brews before the scan passes.

## Decision

### The parts
- **The issue's part** is its title, a line break and its body, by its opener, so the title is line 1. It last changed at the latest of its creation, a rename and an edit of its body.
- **Each comment** its brewers would read is a part of its own, by its author, last changed at its `updated_at`: the comments the approval approved ([ADR 0373](0373-a-label-approved-order-s-brewers-read-every-comment-made-before-its-approval.md)), without Foedrum's own marked comments. A comment changed after the approval is not read by a brewer yet, so it is not scanned yet; the order check asks about it first.
- **The scan runs on every part, whoever wrote it:** the opener, a maintainer, a stranger.

### The scan
- `findSecrets` on each part, with no model. A 40-character hexadecimal word is no key when it is a commit of the target repository's clone: the gate asks the clone, as committed (no replace ref, graft or shallow file; no fetch of a missing object), about those words only, never the text.
- **A part is scanned once per change.** `order.checked` records the parts that passed, each at its last change; a part checked at its last change or later is not scanned again. The record is per target issue, read from every batch of that repository and issue, so a second order of the same issue scans only what changed since.
- **When one part holds a hit, nothing of the clean ones is recorded:** the whole scan runs again after the answer.

### Where it sits
- **Before each attempt of a claimed order that reads its issue**, after the order check (`secretInOrder` in `src/engine/driver.ts`): a brewer's attempt and an action's, never a check step's, never a Brewery order's. A changed issue asks the engineer first, and nothing is scanned until the answer; a continue then leads to the scan of what changed, before the next attempt.
- **A hit parks the scheduled attempt** with the engine command `sanitize`: the batch goes Stuck with the reason `sanitize` (the step, the first 10 findings and how many more), its options `answer` and `cancel`, and the attempt waits, scheduled; no attempt is spent.
- **A scan that cannot read the issue starts nothing and spends no attempt:** it throws `the order could not be scanned for secrets: <error>`, as the order check does, and the next tick scans again ([ADR 0368](0368-an-issue-changed-after-its-approval-asks-the-engineer-whether-to-continue.md)).

### The stop
- Each finding says who wrote the part (`a deleted account` when nobody is known), the line and the kind of secret it looks like, never the text. The stop says to revoke the secret now, edit it out of the issue, and delete the original from the issue's edit history on GitHub, since an edit leaves the original there. `foedrum stuck`, `foedrum status`, the status comment and serve's line say it with the same words.
- One question, answered with `foedrum answer <n> continue`, `keep` or `stop`; any other word is refused with the three lines to type, and a note is refused, since no brewer reads the answer.
  - **Continue:** the engineer edited the issue. The step's attempt is scheduled as it was, nothing is recorded as checked, and the scan runs again before it starts: a part edited since is scanned as it is now, and a deleted comment is gone.
  - **Keep:** the engineer judged that what the scan found is no secret. `order.kept` records the parts the stop showed as checked as they stood, with who and from where, nothing is edited, and the attempt starts. A part changed after the keep is scanned again.
  - **Stop:** the batch ends as a cancel does.
- The lane label is `foedrum:awaiting-answer`. A retry or a rewind of the held step starts no attempt on unchecked text, since the scan runs before every attempt, not once per batch.

## Consequences
- **No text of a claimed issue reaches a brewer unscanned, but for the seconds between the scan and the plan's read of the body:** an edit made there reaches that one attempt, and the next attempt's scan finds it. The order check has the same gap ([ADR 0368](0368-an-issue-changed-after-its-approval-asks-the-engineer-whether-to-continue.md)).
- **A Brewery issue's own text is not scanned:** its body and the comments of its maintainers, which its brewers also read ([ADR 0373](0373-a-label-approved-order-s-brewers-read-every-comment-made-before-its-approval.md)), are written by the Brewery's own people, and the decision asked for the text of a claimed issue, which anyone who may comment on a target repository's issue can write. The gate never runs for a Brewery order.
- **An edit in the same second as the change a part was checked at is not scanned:** GitHub dates a change to the second, and a part checked at its last change is not scanned again, so the edit that follows in that second is told apart by no time. The order check has the same limit with its one-second rule ([ADR 0368](0368-an-issue-changed-after-its-approval-asks-the-engineer-whether-to-continue.md)).
- **A secret still sits in the issue's edit history after the engineer edits it out;** only GitHub can delete it, so the stop says so. A person can always keep a hit that is no secret.
- **The scan stops what looks like a secret, not only what is one,** so a long random string that is no key costs the engineer one answer, `keep`.
- **What a scan costs:** the same reads the order check makes (the issue, its events, its edits through one GraphQL query, its comments), once per attempt, and one `git cat-file` in the clone when a part holds a 40-character hexadecimal word.
- **A claimed issue of more than 500 comments** cannot be recorded as checked in one event; no such issue has been met.
- **An older Foedrum cannot read `sanitize`, `order.checked` or `order.kept`.** Nothing is kept for data written before the first publish.

## Alternatives considered
- **Scan once at the claim:** it misses text written after the claim, which reaches the next attempt.
- **Ask a model whether a hit is one:** a model reads the key it is asked about, and the scan would then no longer be a no-model check.
- **Scan only the comments of the opener or of the maintainers:** the order's text reaches the brewers whoever wrote it, so a stranger's comment is scanned too.
- **Edit the text out for the brewers instead of stopping:** the key stays on GitHub, where only the engineer can revoke it and delete its history.
- **Record the clean parts when another part holds a hit:** the stop's answer would then rest on a partly recorded scan; recording nothing keeps one rule, scan again.
