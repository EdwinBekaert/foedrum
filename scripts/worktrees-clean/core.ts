// Decides what the worktree cleanup removes, from facts gathered by the shell (ADR 0021).

import { parseArgs } from 'node:util';
import type { RecordFact } from '../../src/workspace/worktree-records.ts';
import { dirtyReason, type FolderState, removalOf } from '../../src/workspace/worktree-removal.ts';

export type { FolderState, RecordFact };

export interface WorktreeFact {
  path: string;
  // The path below .claude/worktrees/ with `/` separators, or undefined outside it, where its
  // state is `unchecked`.
  inside: string | undefined;
  branch: string | undefined;
  lockReason: string | undefined;
  state: FolderState;
  record: string | undefined;
}

export interface BranchFact {
  name: string;
  merged: boolean;
  upstream: string | undefined;
  upstreamGone: boolean;
}

// A folder directly under .claude/worktrees/: whether git lists it as a worktree, and whether
// anything in it, at any depth, is not a folder (a file, a link, a .git).
export interface FolderFact {
  name: string;
  path: string;
  listed: boolean;
  holdsFiles: boolean;
}

export interface Facts {
  worktrees: WorktreeFact[];
  branches: BranchFact[];
  records: RecordFact[];
  folders: FolderFact[];
}

// `branch` on a worktree action is deleted after the action succeeds.
export type Action =
  | {
      kind: 'remove';
      label: string;
      path: string;
      record: string | undefined;
      unlock: boolean;
      branch: string | undefined;
    }
  | { kind: 'finish'; label: string; path: string; record: string; branch: string | undefined }
  | { kind: 'prune'; label: string; record: string; branch: string | undefined }
  | { kind: 'drop-record'; label: string; record: string; reason: string }
  | { kind: 'remove-empty-folder'; label: string; path: string }
  | { kind: 'delete-branch'; branch: string };

export interface Plan {
  actions: Action[];
  kept: string[];
}

// The command line: --session-start (the SessionStart hook) runs in CLAUDE_PROJECT_DIR when it
// is set; otherwise, and by hand, in the working directory. Throws on an unknown option.
export const readCommandLine = (
  argv: string[],
  env: Record<string, string | undefined>,
  cwd: string,
): { sessionStart: boolean; folder: string } => {
  const { values } = parseArgs({ args: argv, options: { 'session-start': { type: 'boolean' } } });
  const sessionStart = values['session-start'] === true;
  return { sessionStart, folder: (sessionStart && env.CLAUDE_PROJECT_DIR) || cwd };
};

// By hand it always runs; at session start only in the main checkout. git says which that is
// (its git dir is the common dir), whatever link, junction or subst drive it was opened through.
export const shouldRun = (
  sessionStart: boolean,
  dirs: { gitDir: string; commonDir: string } | undefined,
): boolean => dirs !== undefined && (!sessionStart || dirs.gitDir === dirs.commonDir);

const BASE = 'origin/main';
// The lock reason Claude Code writes for a session's worktree.
const SESSION_LOCK = /^claude session .+ \(pid (\d+)\)$/;

// A branch may go once it is merged and GitHub has deleted its remote branch, which it does
// on merge. Without an upstream of its own (never pushed, or tracking origin/main) it stays,
// so main and long-lived local branches are never deleted.
const branchKeepReason = (branch: BranchFact | undefined): string | undefined => {
  if (branch === undefined) return 'no branch';
  if (!branch.merged) return `not merged into ${BASE}`;
  if (branch.upstream === undefined || branch.upstream === BASE) {
    return 'no upstream branch of its own';
  }
  return branch.upstreamGone ? undefined : 'its remote branch still exists';
};

const lockKeepReason = (lock: string | undefined, isPidAlive: (pid: number) => boolean) => {
  if (lock === undefined) return undefined;
  const pid = SESSION_LOCK.exec(lock)?.[1];
  if (pid === undefined) return `locked: ${lock || 'no reason given'}`;
  return isPidAlive(Number(pid)) ? `locked by a live session (pid ${pid})` : undefined;
};

export const plan = (facts: Facts, isPidAlive: (pid: number) => boolean): Plan => {
  const branches = new Map(facts.branches.map((branch) => [branch.name, branch]));
  const actions: Action[] = [];
  const kept: string[] = [];

  for (const worktree of facts.worktrees) {
    const { inside, path, record, state } = worktree;
    // Nested worktrees, such as review scratch trees, only have their stale records pruned.
    if (inside === undefined || (inside.includes('/') && state !== 'gone')) continue;
    const label = `.claude/worktrees/${inside}`;
    const branchReason = branchKeepReason(branches.get(worktree.branch ?? ''));
    const branch = branchReason === undefined ? worktree.branch : undefined;
    // Removing the folder would take a nested worktree with it, dirty or in use.
    const nested = facts.worktrees.find(
      (other) => other.state !== 'gone' && other.inside?.startsWith(`${inside}/`),
    );
    const reason =
      (nested === undefined
        ? undefined
        : `it contains the worktree .claude/worktrees/${nested.inside}`) ??
      lockKeepReason(worktree.lockReason, isPidAlive) ??
      dirtyReason(state) ??
      (state === 'gone' ? undefined : branchReason);
    const removal = reason === undefined ? removalOf({ path, record, state }) : undefined;
    if (removal === undefined || removal.kind === 'keep') {
      kept.push(`kept worktree ${label}: ${reason ?? removal?.reason}`);
    } else if (removal.kind === 'remove') {
      const unlock = worktree.lockReason !== undefined;
      actions.push({ ...removal, label, unlock, branch });
    } else actions.push({ ...removal, label, branch });
  }

  // Records git no longer lists, or whose folder is gone, wherever their worktree was. The
  // records of worktrees under .claude/worktrees/ were decided above, with their branches.
  const decided = new Set(
    facts.worktrees.filter((w) => w.inside !== undefined).map((w) => w.record),
  );
  for (const record of facts.records) {
    if (decided.has(record.dir) || record.folderExists) continue;
    const label = `.git/worktrees/${record.name}`;
    const reason = lockKeepReason(record.lockReason, isPidAlive);
    if (reason !== undefined) kept.push(`kept worktree record ${label}: ${reason}`);
    else {
      const why =
        record.folder === undefined
          ? 'its gitdir file is missing'
          : `its folder ${record.folder} is gone`;
      actions.push({ kind: 'drop-record', label, record: record.dir, reason: why });
    }
  }

  // A folder git does not list goes only when it holds no file; one with a .git stays (ADR 0389).
  for (const { name, path, listed, holdsFiles } of facts.folders) {
    if (listed) continue;
    const label = `.claude/worktrees/${name}`;
    if (holdsFiles) kept.push(`kept folder ${label}: not a worktree, it holds files`);
    else actions.push({ kind: 'remove-empty-folder', label, path });
  }

  const checkedOut = new Set(facts.worktrees.map((worktree) => worktree.branch));
  for (const branch of facts.branches) {
    if (checkedOut.has(branch.name)) continue;
    const reason = branchKeepReason(branch);
    if (reason === undefined) actions.push({ kind: 'delete-branch', branch: branch.name });
    else kept.push(`kept branch ${branch.name}: ${reason}`);
  }
  return { actions, kept };
};
