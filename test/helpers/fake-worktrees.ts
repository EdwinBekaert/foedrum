// A fake attempt worktree manager for engine tests: it records what the engine asks of it and
// makes no folder unless asked to and runs no git. The real one is tested in
// attempt-worktrees*.test.ts.

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { WorktreeMerge } from '../../src/engine/base-merge.ts';
import type { AttemptRef, Claims, Target } from '../../src/workspace/attempt-worktrees.ts';
import { attemptBranch, attemptFolder } from '../../src/workspace/attempt-worktrees.ts';
import type {
  AttemptWorktree,
  AttemptWorktrees,
  CleanReport,
  StartCommit,
} from '../../src/workspace/attempt-worktrees-git.ts';

export type WorktreeCall =
  | { kind: 'create'; ref: AttemptRef; base: string }
  | { kind: 'recreate'; ref: AttemptRef; commit: string }
  | { kind: 'fromCommit'; ref: AttemptRef; sha: string }
  | { kind: 'checkout'; ref: AttemptRef; name: string; target: Target }
  | { kind: 'clean'; claims: Claims; scope: { batchId?: string } };

export interface FakeWorktreesOptions {
  /** The attempts root; default `work/acme.app/attempts`. */
  root?: string;
  /** The commit every new worktree is at, unless `tips` names the branch it starts at. */
  commit?: string;
  /**
   * The commit each attempt branch is at once its brewer ran, by branch name: a worktree made at
   * `refs/heads/<branch>` starts there, as one made by git at a branch would, and `tip` says it.
   */
  tips?: Readonly<Record<string, string>>;
  /** Why `create` refuses this attempt, or undefined to make its worktree. */
  refuse?: (ref: AttemptRef) => string | undefined;
  /** Why `recreate` cannot give this attempt's worktree back, or undefined to give it back. */
  refuseRecreate?: (ref: AttemptRef) => string | undefined;
  /** The root `recreate` gives a worktree back under; default the attempts root. */
  recreateRoot?: string;
  /**
   * The folder a Brewery order's checkouts are made in, `<workRoot>/brewery-orders`; with
   * `makeCheckouts`, each checkout is made there as an empty folder, so a test can list them.
   */
  ordersRoot?: string;
  makeCheckouts?: boolean;
  /** Why `checkout` cannot make this checkout, or undefined to make it. */
  refuseCheckout?: (ref: AttemptRef, target: Target) => string | undefined;
  /** Makes `clean` throw, as when git cannot list the worktrees. */
  cleanFails?: string;
  /**
   * The tip of the base as the fetch of `create` left it in the clone: given, the manager has
   * `baseTip`, which reads it with no fetch; without it, it has none, as a manager that cannot.
   */
  baseTip?: (base: string) => string;
  /**
   * The full sha the clone holds for a 12-character commit name, or undefined when it holds none:
   * given, the manager has `resolveCommit` and `resolved` lists each name it was asked; without it,
   * it has none, as a manager that cannot.
   */
  resolveCommit?: (prefix: string) => string | undefined;
}

export interface FakeWorktrees extends AttemptWorktrees {
  readonly calls: WorktreeCall[];
  /** The names `resolveCommit` was asked, in the order it was asked. */
  readonly resolved: string[];
  /** The `clean` calls only. */
  cleans(): { claims: Claims; scope: { batchId?: string } }[];
}

export const FAKE_COMMIT = 'a'.repeat(40);

/**
 * A merge of the base into a worktree at FAKE_COMMIT that always merges cleanly, into a commit of
 * its own.
 */
export const fakeWorktreeMerge = (merged = 'c'.repeat(40)): WorktreeMerge => {
  const heads = new Map<string, string>();
  return {
    head: async (path) => heads.get(path) ?? FAKE_COMMIT,
    parents: async (path, commit) =>
      commit === heads.get(path) ? [FAKE_COMMIT, 'b'.repeat(40)] : [],
    abort: async () => {},
    pending: async () => undefined,
    dirty: async () => false,
    merge: async (path) => {
      heads.set(path, merged);
      return { kind: 'merged', commit: merged };
    },
  };
};

export const fakeWorktrees = (options: FakeWorktreesOptions = {}): FakeWorktrees => {
  const { root = join('work', 'acme.app', 'attempts'), commit = FAKE_COMMIT } = options;
  const { baseTip: tipAt, resolveCommit: resolveAt } = options;
  const calls: WorktreeCall[] = [];
  const resolved: string[] = [];
  /** The branches of the worktrees this fake made or gave back: the only ones `tip` can read. */
  const made = new Set<string>();
  return {
    root,
    calls,
    resolved,
    cleans: () =>
      calls.flatMap((call) =>
        call.kind === 'clean' ? [{ claims: call.claims, scope: call.scope }] : [],
      ),
    async fetch() {},
    async create(ref, base): Promise<AttemptWorktree> {
      calls.push({ kind: 'create', ref, base });
      const reason = options.refuse?.(ref);
      if (reason !== undefined) throw new Error(reason);
      const path = join(root, ...attemptFolder(ref).split('/'));
      const tip = base.startsWith('refs/heads/')
        ? options.tips?.[base.slice('refs/heads/'.length)]
        : undefined;
      made.add(attemptBranch(ref));
      return { path, branch: attemptBranch(ref), commit: tip ?? commit };
    },
    async recreate(ref, at): Promise<AttemptWorktree> {
      calls.push({ kind: 'recreate', ref, commit: at });
      const reason = options.refuseRecreate?.(ref);
      if (reason !== undefined) throw new Error(reason);
      const path = join(options.recreateRoot ?? root, ...attemptFolder(ref).split('/'));
      made.add(attemptBranch(ref));
      return { path, branch: attemptBranch(ref), commit: at };
    },
    // Every commit is there: a worktree at it, under the attempts root.
    async fromCommit(ref, sha): Promise<StartCommit> {
      calls.push({ kind: 'fromCommit', ref, sha });
      const path = join(root, ...attemptFolder(ref).split('/'));
      made.add(attemptBranch(ref));
      return { kind: 'made', worktree: { path, branch: attemptBranch(ref), commit: sha } };
    },
    // Not a call the engine tests count: the commit its branch is at, as `tips` names it.
    // Like the real one, it throws for a branch it never made.
    async tip(ref) {
      const branch = attemptBranch(ref);
      if (!made.has(branch)) throw new Error(`fatal: no branch ${branch}`);
      return options.tips?.[branch] ?? commit;
    },
    async checkout(ref, name, target) {
      calls.push({ kind: 'checkout', ref, name, target });
      const reason = options.refuseCheckout?.(ref, target);
      if (reason !== undefined) throw new Error(reason);
      const folder = options.ordersRoot ?? join('work', 'brewery-orders');
      const path = join(folder, ...attemptFolder(ref).split('/'), name);
      if (options.makeCheckouts === true) mkdirSync(path, { recursive: true });
      return { path, commit: target.kind === 'new' ? commit : target.commit };
    },
    ...(tipAt === undefined
      ? {}
      : {
          async baseTip(base: string): Promise<string> {
            return tipAt(base);
          },
        }),
    ...(resolveAt === undefined
      ? {}
      : {
          async resolveCommit(prefix: string): Promise<string | undefined> {
            resolved.push(prefix);
            // As the real one: nothing but 12 hexadecimal characters is a name it takes.
            if (!/^[0-9a-f]{12}$/.test(prefix)) {
              throw new Error(
                `The commit name ${JSON.stringify(prefix)} is not 12 hexadecimal characters`,
              );
            }
            return resolveAt(prefix);
          },
        }),
    async clean(claims, scope = {}): Promise<CleanReport> {
      calls.push({ kind: 'clean', claims, scope });
      if (options.cleanFails !== undefined) throw new Error(options.cleanFails);
      return { done: [`cleaned ${root} ${scope.batchId ?? 'every batch'}`], kept: [], failed: [] };
    },
  };
};
