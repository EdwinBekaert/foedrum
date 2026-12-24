# 0505. The stop text cuts by code points, names the failed checks and fills the `Next:` line, and a retry after a resumed answer says so

Date: 2026-12-02 · Status: Accepted · Amends [0428](0428-a-failed-check-a-stuck-batch-and-the-watch-board-say-what-happened-and-what-follows-in-plain-words.md) (the `Next:` line takes `<recipe> "..."` and fills in the repository and head of a failed pull request's rewind, not `"<reason>"` and `<owner/name>=<commit>`), [0467](0467-a-stuck-batch-says-what-happened-what-you-decide-and-each-option-in-foedrum-stuck-and-the-status-comment.md) (the stop's one line cuts by code points, `foedrum stuck` names the failed checks of a pull request, the `Next:` line fills in what the option lines fill in, and a refused push offers no rewind, so its Consequences' sentence about that rewind is dropped) and [0486](0486-an-answer-resumes-the-session-that-asked-for-every-brewer.md) (the fresh retry of an answered attempt that resumed and failed has a starts-again line of its own, and an existing Brewery need do nothing) · Amended by [2131](2131-an-attempt-that-cannot-reach-github-at-its-start-waits-and-tries-again-and-spends-no-attempt.md)

## Context
The pull requests of Brewery #63 (#1233, the four-part stop text) and Brewery #73 (#1268, an answer resumes the session that asked) opened with minor findings the maintainer asked to be fixed in a later change, not another round: ADR 0467 explains why a refused push's rewind keeps its placeholders, but a refused push offers no rewind (`stuckOptions` gives it `answer` and `cancel`); the one line's cut counted UTF-16 units and could split an emoji; `foedrum stuck` said a pull request "failed its checks" without naming them, with the pull request's address first, so the cut dropped the end; the `Next:` line kept `<owner/name>=<commit>` and `"<reason>"` where the option lines fill in the repository, the commit and `"..."`; and a fresh retry after an answered attempt that resumed and failed was told "the run that asked could not be continued", which is not what happened to it.

## Decision
- **A refused push offers no rewind, so ADR 0467 explains nothing about its placeholders.** The sentence in its Consequences about a refused push's rewind and the comment in `src/engine/stuck-text.ts` that repeated it are dropped. ADR 0467 stays as it was written; this record is the correction.
- **The one line cuts by code points.** A sentence of at most 120 code points is kept whole; a longer one keeps its first 119 and the ellipsis, so a character outside the BMP (an emoji) is never split.
- **`foedrum stuck` names the failed checks** of a pull request that failed with no recorded cause, as the status comment does: each check as `name (conclusion)`, then `and N more`, then `failed for <pull request> on <head>, at <step> after <rounds>`. The reason leads, so the one line's cut keeps it.
- **The `Next:` line fills in what the option lines fill in**, from the same function (`takes`, `src/engine/stuck-text.ts`): the rewind of a pull request that failed its checks has its repository and head, and `recipe` takes `<recipe> "..."` at every stop.
- **A fresh retry of an answered attempt that resumed the asking session and failed** (claude started the resumed session, as `resumeOf` asks of an attempt it resumes: the attempt finished with claude's report or a limit stopped it; a resume that found no session never continued the run) is told that the run that asked was continued and that attempt failed, then that it starts again from the task tree's commit. The line "could not be continued" stays for an answered attempt that started fresh and for the fresh retries of it.

## Consequences
- An existing Brewery must do nothing: no configuration, recipe or event changes. Its next stop and its next starts-again line read as above.
- The `Next:` line and the option lines of a stop can no longer differ in what they fill in.
- Not done here: a refused push still records a commit and no repository, which no option needs.

## Alternatives considered
- **Edit ADR 0467 and ADR 0486.** A decision record is not edited once merged; a new record amends them.
- **One starts-again line for both paths.** It would say the run could not be continued where it was continued and its attempt failed.
