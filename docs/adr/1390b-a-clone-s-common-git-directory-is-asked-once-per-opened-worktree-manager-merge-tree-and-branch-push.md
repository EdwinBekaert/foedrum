# 1390b. A clone's common git directory is asked once per opened worktree manager, worktree merge, merge tree and branch push

Date: 2026-12-06 · Status: Accepted

## Context
The count in `docs/design/engine/git-use.md` shows `rev-parse --path-format=absolute --git-common-dir` asked 23 times in one batch, in 2 questions: by the worktree merge for each of its git calls, by `withOwnGitDir` for each git directory of Foedrum's own, and by the worktree manager for each attempt start and cleanup.
Each ask is a git process whose answer is the same as the one before it.
The page's rule that an answer can never change holds for a question that names only full shas; this question names none, so it needs its own reason.

## Decision
- **A clone's common git directory is kept for the life of the opener that asked it.** `openWorktreeMerge`, `openAttemptWorktrees`, `openMergeTree`, `openMergedTree`, `openCommitTree`, `openBranchCommit` and `openBranchPush` each make one memo (`asked`, and `ownNamesOf` for the directory with the object format, in `src/workspace/clone-git.ts`). Two openers on one clone each ask once; no answer is kept in a process-wide cache.
- **It can be kept because git keeps the clone there.** A clone made again at the same path keeps its git directory in the same place, and a clone moved to another path is not the clone the opener was opened for.
- **Only the directory is kept.** The worktree records under it change with every `worktree add` or removal, so each call reads them again.
- **A failed ask is not kept.** A git failure, or an answer that names no directory, is thrown to its caller, and the next call asks again. Calls that start together share one ask, which runs under the signal of the call that started it: a call that joined it stops waiting on its own signal, and asks again under it when the starter's abort ended the ask.
- **The state branch's own ask stays.** It is not in the count's row for this fix.

## Consequences
- Each opener asks once per clone: a base merge's nine asks, a push's base fetches and each merge tree's own git directory no longer start a process for it.
- A clone moved under a running opener is not noticed by that opener; the serve's openers that live for the whole run (`shell.push`, `shell.merge`) keep the directory they first read.

## Existing Brewery
Nothing by hand: no Brewery file, setting or behaviour changes.

## Alternatives considered
- **A generic memo over the `Git` port for commands with full shas:** one place would have to know which commands and options are content-addressed (output limits, stdin); this order asks for each question with its own reason.
- **A process-wide memo by clone path:** a clone replaced at the same path would keep its old directory with no opener to end it.
- **Memoizing the worktree list or the records:** a `worktree add` between two attempts changes them.
