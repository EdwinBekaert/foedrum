// What the engine's state claims of the attempt worktrees (docs/design/engine/worktrees.md): which
// batches may still
// brew, and which attempts hold a live lease. The worktree manager removes nothing they claim.

import { type AttemptRef, attemptBranch, type Claims } from '../workspace/attempt-worktrees.ts';
import { attemptKey } from './attempt-key.ts';
import type { Lease } from './event-store.ts';
import { FIX_STEP, fixAttempt } from './fix-session.ts';
import { fixesOf } from './fixes.ts';
import type { Batch, Lane, State, TaskTree } from './fold.ts';
import { latestPush, openOf } from './pull-request.ts';
import { sameRepo, taskTreeStart } from './task-tree.ts';

/**
 * Whether a batch in this lane may still brew. A Stuck batch stays live: a human may take over or
 * resume it.
 */
export const laneStatus = (lane: Lane): 'live' | 'ended' => {
  switch (lane.kind) {
    case 'ordered':
    case 'brewing':
    case 'conditioning':
    case 'stuck':
      return 'live';
    case 'on_tap':
    case 'cancelled':
      return 'ended';
    default: {
      const unknown: never = lane;
      throw new Error(`Unknown lane ${JSON.stringify(unknown)}`);
    }
  }
};

/** The out doc of an attempt's brewer, or undefined when it has none or it cannot be found. */
export type OutDocOf = (attempt: AttemptRef) => string | undefined;

// The out doc of every attempt of an ended batch whose brewer names one: a step run again under
// another recipe may have another brewer. A live batch keeps its worktrees anyway.
const outDocsOf = (state: State, outDoc: OutDocOf): Map<string, string> => {
  const outDocs = new Map<string, string>();
  for (const batch of state.batches.values()) {
    if (laneStatus(batch.lane) !== 'ended') continue;
    for (const step of batch.steps.values()) {
      for (const attempt of step.attempts.keys()) {
        const file = outDoc({ batchId: batch.id, stepId: step.id, attempt });
        if (file !== undefined) outDocs.set(`${batch.id}/${step.id}/${attempt}`, file);
      }
    }
  }
  return outDocs;
};

// The worktree of every attempt of a batch that recorded one, in the order of its steps, with
// its branch, built from the attempt.
const worktreesOf = (batch: Batch) =>
  [...batch.steps.values()].flatMap((step) =>
    [...step.attempts.values()].flatMap((attempt) =>
      attempt.phase !== 'scheduled' && attempt.worktree !== undefined
        ? [
            {
              repo: attempt.worktree.repo,
              commit: attempt.worktree.commit,
              branch: attemptBranch({
                batchId: batch.id,
                stepId: step.id,
                attempt: attempt.attempt,
              }),
            },
          ]
        : [],
    ),
  );

// The branches that hold a batch's task tree in a repository, with its revision: the task tree's
// attempt's branch, or for a rewind the branch of the last attempt made at its commit. When none
// was (the tip of a step an action step came after, or a failed attempt's work), only git can tell
// which branch holds the commit, so every attempt branch of the repository is named.
const taskTreeBranchesOf = (
  batch: Batch,
  taskTree: TaskTree,
): { repo: string; branches: string[]; revision: string } | undefined => {
  switch (taskTree.kind) {
    case 'attempt': {
      const branch = attemptBranch({ batchId: batch.id, ...taskTree });
      const revision = taskTreeStart(batch, { repo: taskTree.repo, base: '' });
      return { repo: taskTree.repo, branches: [branch], revision };
    }
    case 'rewound': {
      // A rewind of a Brewery order names one commit per repository; its attempts wrote in one.
      const worktrees = worktreesOf(batch);
      for (const [repo, commit] of Object.entries(taskTree.shas)) {
        const inRepo = worktrees.filter((worktree) => sameRepo(worktree.repo, repo));
        if (inRepo.length === 0) continue;
        const made = inRepo.findLast((worktree) => worktree.commit === commit);
        const branches = made === undefined ? inRepo.map(({ branch }) => branch) : [made.branch];
        return { repo, branches, revision: commit };
      }
      return undefined;
    }
    // A fix's commit is on the remote, which holds it: no branch of the clone has to.
    case 'fixed':
      return undefined;
    default: {
      const unknown: never = taskTree;
      throw new Error(`Unknown task tree ${JSON.stringify(unknown)}`);
    }
  }
};

// The branch of every ended batch's task tree that no push recorded, with the commit the batch
// started from (`Batch.starts`): the worktree of its first attempt that succeeded was made there.
// An attempt that failed before it may have started at a base that moved since. A rewound task
// tree is a commit, held by attempt branches.
const unpushedOf = (state: State): Map<string, string> => {
  const unpushed = new Map<string, string>();
  for (const batch of state.batches.values()) {
    const { taskTree } = batch;
    if (laneStatus(batch.lane) !== 'ended' || taskTree === undefined) continue;
    const held = taskTreeBranchesOf(batch, taskTree);
    if (held === undefined) continue;
    const pushed = latestPush(state, batch.id);
    // The revision the latest push of the openPullRequest action records. A push the secret scan
    // refused left nothing on the remote, nor did a round that found the branch moved or gone, nor
    // one that found the branch another's, or that the remote refused.
    if (
      pushed?.from === held.revision &&
      pushed.refused === undefined &&
      pushed.moved === undefined &&
      pushed.gone === undefined &&
      pushed.held === undefined &&
      pushed.rejected === undefined
    ) {
      continue;
    }
    // In the order of the events, which the steps do not follow after a recipe change.
    const startedAt = batch.starts?.[held.repo.toLowerCase()];
    // A rewind to the batch's start holds no commit past it. With no attempt that succeeded, the
    // start is its first attempt's, which a base that moved since can only make keep more.
    if (taskTree.kind === 'rewound' && held.revision === startedAt?.commit) {
      continue;
    }
    const start = startedAt?.succeeded === true ? startedAt.commit : undefined;
    // A batch whose start cannot be found keeps its branch: no tip is ''.
    for (const branch of held.branches) unpushed.set(branch, start ?? '');
  }
  return unpushed;
};

// A leased attempt, every attempt of the sessions it continues, back through `session.resumes`,
// and every attempt whose worktree one of them took over: a resumed attempt runs in the worktree of
// the session it continues, and has none of its own. A lease covers its attempt's session, so a
// session that kept its id when resumed claims every attempt it ran in, later ones too: they all
// run in one worktree.
const continuedBy = (state: State, ref: AttemptRef): AttemptRef[] => {
  const batch = state.batches.get(ref.batchId);
  if (batch === undefined) return [ref];
  const sessions = [...batch.steps.values()].flatMap((step) =>
    [...step.attempts.values()].flatMap((attempt) => {
      if (attempt.phase === 'scheduled' || attempt.session === undefined) return [];
      const of = { batchId: batch.id, stepId: step.id, attempt: attempt.attempt };
      return [{ key: attemptKey.encode(of), ref: of, session: attempt.session }];
    }),
  );
  const claimed = new Map([[attemptKey.encode(ref), ref]]);
  const followed = new Set<string>();
  const pending: (string | undefined)[] = [];
  const claim = ({ key, ref: of, session }: (typeof sessions)[number]): void => {
    claimed.set(key, of);
    pending.push(session.resumes);
    if (session.workingCopyOf === undefined) return;
    const made = { ...of, attempt: session.workingCopyOf };
    claimed.set(attemptKey.encode(made), made);
  };
  const leased = sessions.find(({ key }) => claimed.has(key));
  if (leased !== undefined) claim(leased);
  while (pending.length > 0) {
    const id = pending.pop();
    if (id === undefined || followed.has(id)) continue;
    followed.add(id);
    for (const continued of sessions) if (continued.session.id === id) claim(continued);
  }
  return [...claimed.values()];
};

/** The attempts whose worktrees `lease` claims. */
export const claimedBy = (state: State, lease: Lease): AttemptRef[] => {
  const ref = attemptKey.decode(lease.attemptKey);
  return ref === undefined ? [] : continuedBy(state, ref);
};

// The branch of the task tree of every batch on tap whose pull request is open: a fix round of
// it starts from there.
const openOfState = (state: State): Set<string> => {
  const open = new Set<string>();
  for (const batch of state.batches.values()) {
    const { taskTree } = batch;
    if (taskTree === undefined || openOf(state, batch) === undefined) continue;
    for (const branch of taskTreeBranchesOf(batch, taskTree)?.branches ?? []) open.add(branch);
  }
  return open;
};

// The worktree of each try of a fix that has not ended: its session runs there, and its commit
// waits there for an answer, though no lease holds it.
const openFixTries = (state: State): AttemptRef[] =>
  [...state.batches.keys()].flatMap((batchId) =>
    fixesOf(state, batchId).flatMap(({ n, end }) =>
      end === undefined
        ? ([1, 2] as const).map((time) => ({
            batchId,
            stepId: FIX_STEP,
            attempt: fixAttempt(n, time),
          }))
        : [],
    ),
  );

/** The claims of the folded state and the leases alive now (`EventStore.currentLeases`). */
export const worktreeClaims = (
  state: State,
  leases: readonly Lease[],
  outDoc?: OutDocOf,
): Claims => ({
  batches: new Map([...state.batches].map(([id, batch]) => [id, laneStatus(batch.lane)])),
  // A lease under any other key holds no attempt the engine knows.
  leased: [...leases.flatMap((lease) => claimedBy(state, lease)), ...openFixTries(state)],
  ...(outDoc === undefined ? {} : { outDocs: outDocsOf(state, outDoc) }),
  unpushed: unpushedOf(state),
  open: openOfState(state),
});
