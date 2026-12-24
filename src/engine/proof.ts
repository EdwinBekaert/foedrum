// The Lab tech's proof: the screenshots, the video and the recorded commands of a walk-through,
// committed to the Brewery's `foedrum/proof` branch, one folder per batch, and linked from the merge
// brief and the status comment. Never on `main`. Git runs only through the injected `Git`
// (docs/adr/1879-the-lab-tech-proves-a-change-with-screenshots-and-video-on-a-proof-branch.md).

import { existsSync } from 'node:fs';
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { devNull } from 'node:os';
import { dirname, join } from 'node:path';
import { findSecrets } from '../formats/secrets.ts';
import { messageOf } from '../platform/errors.ts';
import { pathInside } from '../platform/paths.ts';
import { removeTree } from '../platform/remove.ts';
import { PathSafeId } from '../schemas/ids.ts';
import { insideProofFolder, type LabTechReport, labTechOf } from '../schemas/out-doc.ts';
import { inClone } from '../workspace/clone-git.ts';
import { type Git, gitFailure } from '../workspace/git.ts';
import type { AttemptRef } from './attempt-key.ts';
import type { AttemptEnd, AttemptStart, BrewerRunner } from './brewer-runner.ts';
import { remoteCommitOf } from './state-branch.ts';

/** The branch the proof is committed to, beside `main` and the state branch. */
export const PROOF_BRANCH = 'foedrum/proof';

/** The most bytes one proof file holds; a bigger one is refused, never cut. */
export const MAX_PROOF_FILE_BYTES = 10 * 1024 * 1024;

/** What doctor and a Lab tech's stopped step tell a person to do about a missing agent-browser. */
export const AGENT_BROWSER_INSTALL =
  'install agent-browser with `npm install -g agent-browser`, then run `agent-browser install`';

const REMOTE = 'origin';
const REF = `refs/heads/${PROOF_BRANCH}`;
const PUSH_TIMEOUT_MS = 120_000;
// What `git ls-remote --exit-code` ends with when the remote has no such ref.
const NO_SUCH_REF = 2;
// A screenshot and a video are binary: only the text of a walk-through's commands is read for secrets.
const BINARY = /\.(?:png|jpe?g|gif|webp|webm|mp4)$/i;

/** Where a batch's proof is: the proof branch's address on the code host, the batch and the step. */
export interface ProofWhere {
  proofUrl: string;
  batchId: string;
  stepId: string;
}

const folderName = (id: string, what: string): string => {
  if (!PathSafeId.safeParse(id).success) throw new Error(`The ${what} "${id}" is no folder name`);
  return id;
};

/** The folder of `batchId` on the proof branch. */
export const proofFolder = (batchId: string): string => folderName(batchId, 'batch');

const stepFolder = (batchId: string, stepId: string): string =>
  `${proofFolder(batchId)}/${folderName(stepId, 'step')}`;

/** The place on the proof branch of `file`, a path the out doc names, of the step `stepId` of `batchId`. */
export const proofPath = (batchId: string, stepId: string, file: string): string => {
  if (!insideProofFolder(file)) throw new Error(`The file "${file}" is outside the step's folder`);
  return `${stepFolder(batchId, stepId)}/${file}`;
};

/** The address on the code host of the folder of the step `where` names. */
export const proofStepLink = ({ proofUrl, batchId, stepId }: ProofWhere): string =>
  `${proofUrl}/${stepFolder(batchId, stepId)}`;

/** The address on the code host of `file` of the step `where` names. */
export const proofLink = (where: ProofWhere, file: string): string => {
  const path = proofPath(where.batchId, where.stepId, file);
  return `${where.proofUrl}/${path.split('/').map(encodeURIComponent).join('/')}`;
};

/**
 * The merge brief's section for a Lab tech's report: each claim as seen or not seen with its links,
 * the video, and one line on who can open the files. Every text the model wrote goes through `told`.
 */
export const proofLines = (
  report: LabTechReport,
  where: ProofWhere,
  told: (text: string) => string,
): string[] => {
  const link = (file: string): string => `<${proofLink(where, file)}>`;
  return [
    '**Proof from the Lab tech’s walk-through**',
    ...report.claims.map(({ claim, verdict, before, after, note }) => {
      const shown = [
        ...(note === undefined ? [] : [told(note)]),
        ...(before === undefined ? [] : [`before ${link(before)}`]),
        ...(after === undefined ? [] : [`after ${link(after)}`]),
      ];
      const label = verdict === 'seen' ? 'seen' : 'not seen';
      return `- ${label}: ${told(claim)}${shown.length === 0 ? '' : ` (${shown.join(', ')})`}`;
    }),
    ...(report.video === undefined
      ? []
      : [`- Video, ${report.video.seconds} seconds: ${link(report.video.file)}`]),
    'Only people with access to the Brewery can open these links; a reader without access sees the links, not the files.',
  ];
};

/** A file of the proof as the out doc names it, with what the brewer wrote. */
export interface ProofFile {
  file: string;
  bytes: Uint8Array;
}

/** The Brewery clone and the proof branch's own worktree, where git runs. */
interface ProofBranch {
  git: Git;
  /** The Brewery clone. */
  clone: string;
  /** The proof branch's own worktree. */
  worktree: string;
}

export interface WriteProofOptions extends ProofBranch {
  batchId: string;
  stepId: string;
  files: readonly ProofFile[];
}

export type ProofWritten =
  /** Committed and pushed: the places of the files on the branch. */
  | { kind: 'pushed'; paths: readonly string[] }
  /** Nothing written: a file is outside its folder, too big, or text that looks like a secret. */
  | { kind: 'refused'; reason: string }
  /** Written, not pushed (no network, a remote hook). */
  | { kind: 'failed'; reason: string };

// One change of the proof branch at a time in this process: a second waits for the first's push.
let queue: Promise<unknown> = Promise.resolve();

// The proof worktree is the engine's own, in a clone the person also works in: no hook of the clone
// runs there and no auto gc outlives a write, as on the state branch.
const QUIET = { 'core.hooksPath': devNull, 'gc.auto': '0', 'maintenance.auto': 'false' };

const quietly =
  (git: Git): Git =>
  (cwd, args, options) =>
    git(cwd, args, { ...options, config: { ...options?.config, ...QUIET } });

/**
 * Opens the proof worktree, on the remote's branch when it has one, else on a new one when `create`
 * is set; once. Answers whether the branch exists, so a caller that makes none can stop.
 */
const open = async (
  git: Git,
  { clone, worktree }: ProofBranch,
  create: boolean,
): Promise<boolean> => {
  if (existsSync(join(worktree, '.git'))) return true;
  const has = async (): Promise<boolean> =>
    (await git(clone, ['rev-parse', '--verify', '-q', REF])).code === 0;
  if (!(await has())) {
    const fetched = await git(clone, ['fetch', '--no-tags', REMOTE, `${REF}:${REF}`]);
    // A write whose fetch fails leaves the branch to be made: its push is refused if the remote has
    // one. A delete is final for the archive, so only a remote that says it has no such ref means none.
    if (fetched.code !== 0 && !create) {
      const listed = await git(clone, ['ls-remote', '--exit-code', REMOTE, REF]);
      if (listed.code !== NO_SUCH_REF) throw new Error(`git fetch failed: ${gitFailure(fetched)}`);
    }
  }
  const found = await has();
  if (!found && !create) return false;
  const add = [
    'worktree',
    'add',
    ...(found ? [worktree, PROOF_BRANCH] : ['--orphan', '-b', PROOF_BRANCH, worktree]),
  ];
  // A folder or a registration that a crash left makes every add fail: clear both, add once more.
  if ((await git(clone, add)).code !== 0) {
    await git(clone, ['worktree', 'prune']);
    await removeTree(worktree);
    await must(git, clone, add);
  }
  return true;
};

const must = async (git: Git, cwd: string, args: string[]): Promise<void> => {
  const result = await git(cwd, args);
  if (result.code !== 0) throw new Error(`git ${args[0]} failed: ${gitFailure(result)}`);
};

/**
 * Runs `change` in the proof worktree, then commits all of it and pushes the proof branch alone. A
 * push the remote refuses (its branch moved on) is tried once more from the remote's branch, with
 * `change` run again. A `change` that answers false changed nothing: nothing is committed, and the
 * branch is pushed only when the remote's stands elsewhere, since an earlier run's push may have
 * failed. A branch the remote does not list gets no such push: it holds nothing, and a person may
 * have removed it. With `create` unset, a Brewery that has no proof branch is left as it is.
 */
const changeBranch = (
  branch: ProofBranch,
  message: string,
  change: () => Promise<boolean>,
  create: boolean,
): Promise<void> => {
  const git = quietly(branch.git);
  const { worktree } = branch;
  const save = async (): Promise<boolean> => {
    if (!(await change())) return false;
    await must(git, worktree, ['add', '-A', '--', '.']);
    // Empty when a step is written again with the same files; the push still tells where it stands.
    await must(git, worktree, ['commit', '--no-verify', '--allow-empty', '-q', '-m', message]);
    return true;
  };
  const apart = async (): Promise<boolean> => {
    const head = await git(worktree, ['rev-parse', '--verify', '-q', 'HEAD']);
    const listed = await git(worktree, ['ls-remote', REMOTE, REF]);
    if (listed.code !== 0) throw new Error(`git ls-remote failed: ${gitFailure(listed)}`);
    const at = remoteCommitOf(listed.stdout, REF);
    return at !== undefined && at !== head.stdout.trim();
  };
  const push = () =>
    git(worktree, ['push', '--porcelain', '--no-verify', REMOTE, `HEAD:${REF}`], {
      timeoutMs: PUSH_TIMEOUT_MS,
    });
  const next = queue.then(async () => {
    if (!(await open(git, branch, create))) return;
    if (!(await save()) && !(await apart())) return;
    let pushed = await push();
    if (pushed.code !== 0) {
      const fetched = await git(worktree, ['fetch', '--no-tags', REMOTE, REF]);
      if (fetched.code === 0) {
        await must(git, worktree, ['reset', '--hard', 'FETCH_HEAD']);
        if (!(await save())) return;
        pushed = await push();
      }
    }
    if (pushed.code !== 0) throw new Error(`git push failed: ${gitFailure(pushed)}`);
  });
  queue = next.catch(() => undefined);
  return next;
};

/** Why `file` may not be written, or undefined: the proof is model text on its way to a branch. */
const refusalOf = (
  { file, bytes }: ProofFile,
  batchId: string,
  stepId: string,
): string | undefined => {
  // A name reaches the branch and the brief's links: the model chose it, so it is scanned too.
  if (findSecrets(file, () => false).length > 0) return 'A file name looks like it holds a secret';
  try {
    proofPath(batchId, stepId, file);
  } catch (error) {
    return messageOf(error);
  }
  if (bytes.byteLength > MAX_PROOF_FILE_BYTES) {
    return `The file "${file}" is over ${MAX_PROOF_FILE_BYTES} bytes`;
  }
  if (!BINARY.test(file) && findSecrets(new TextDecoder().decode(bytes), () => false).length > 0) {
    return `The file "${file}" looks like it holds a secret`;
  }
  return undefined;
};

/** Commits `files` as the proof of the step `stepId` of `batchId` and pushes only the proof branch. */
export const writeProof = async (options: WriteProofOptions): Promise<ProofWritten> => {
  const { batchId, stepId, files, worktree } = options;
  const refused = files
    .map((file) => refusalOf(file, batchId, stepId))
    .find((why) => why !== undefined);
  if (refused !== undefined) return { kind: 'refused', reason: refused };
  const folder = stepFolder(batchId, stepId);
  try {
    await changeBranch(
      options,
      `Proof of batch ${batchId}, step ${stepId}`,
      async () => {
        // The step's folder is replaced whole: a file of an earlier write never stays beside the new.
        const inWorktree = join(worktree, ...folder.split('/'));
        await removeTree(inWorktree);
        for (const { file, bytes } of files) {
          const path = join(inWorktree, ...file.split('/'));
          await mkdir(dirname(path), { recursive: true });
          await writeFile(path, bytes);
        }
        return true;
      },
      true,
    );
  } catch (error) {
    return { kind: 'failed', reason: messageOf(error) };
  }
  return { kind: 'pushed', paths: files.map(({ file }) => proofPath(batchId, stepId, file)) };
};

/**
 * Where a Lab tech works in its worktree: its files and the base's worktree, `LAB_BASE`. Worktree
 * cleanup keeps a worktree with an untracked file, so the folder goes when the attempt ends, however
 * it ends (`withLabFolderCleared`).
 */
export const LAB_FOLDER = '.lab-tech';
export const LAB_BASE = 'base';

/**
 * Removes the Lab tech's folder from `worktree`, after git has dropped the base's worktree record.
 * Git runs in `clone`, which holds the records of `worktree` and of the base's worktree, never by
 * discovery in `worktree`, whose .git file a brewer can write.
 */
export const clearLabFolder = async (git: Git, clone: string, worktree: string): Promise<void> => {
  const lab = join(worktree, LAB_FOLDER);
  const base = join(lab, LAB_BASE);
  if (existsSync(base)) {
    const removed = await inClone(git)(clone, ['worktree', 'remove', '--force', base]);
    if (removed.code !== 0) throw new Error(`git worktree remove failed: ${gitFailure(removed)}`);
  }
  await removeTree(lab);
};

/** The proof branch as rack deletes from it. */
export interface ProofShelf {
  /** Deletes the proof folders of the batches that the folders `archive/<date>/` of `dates` hold. */
  drop(dates: readonly string[]): Promise<void>;
}

export interface ProofShelfOptions extends ProofBranch {
  /** The batch ids the archive's folders of `dates` hold, by folder name only. */
  batchesOf: (dates: readonly string[]) => readonly string[];
}

/** The proof branch's shelf: a drop that throws leaves the archive for the next run. */
export const proofShelf = (options: ProofShelfOptions): ProofShelf => ({
  drop: async (dates) => {
    const folders = options.batchesOf(dates).map(proofFolder);
    if (folders.length === 0) return;
    const git = quietly(options.git);
    // A delete that stopped before its commit took the folder off the disk only.
    const committed = async (folder: string): Promise<boolean> => {
      const found = await git(options.worktree, ['rev-parse', '--verify', '-q', `HEAD:${folder}`]);
      if (found.code !== 0 && found.code !== 1) {
        throw new Error(`git rev-parse failed: ${gitFailure(found)}`);
      }
      return found.stdout !== '';
    };
    await changeBranch(
      options,
      `Delete the proof of ${folders.length} batches`,
      async () => {
        let held = false;
        for (const folder of folders) {
          const path = join(options.worktree, folder);
          if (!existsSync(path) && !(await committed(folder))) continue;
          await removeTree(path);
          held = true;
        }
        return held;
      },
      false,
    );
  },
});

/**
 * The files a Lab tech's report names, read from `folder`, the attempt's worktree: each by its real
 * path, which must stay inside the folder, since a link there could lead to any file of the machine.
 */
const readFiles = async (folder: string, report: LabTechReport): Promise<ProofFile[]> => {
  const names = new Set(
    [...report.claims.flatMap(({ before, after }) => [before, after]), report.video?.file].filter(
      (file): file is string => file !== undefined,
    ),
  );
  const root = await realpath(folder);
  return Promise.all(
    [...names].map(async (file) => {
      const real = await realpath(join(folder, ...file.split('/')));
      if (pathInside(root, real) === undefined) {
        throw new Error(`The file "${file}" leads outside the walk-through's folder`);
      }
      if ((await stat(real)).size > MAX_PROOF_FILE_BYTES) {
        throw new Error(`The file "${file}" is over ${MAX_PROOF_FILE_BYTES} bytes`);
      }
      return { file, bytes: await readFile(real) };
    }),
  );
};

export interface WithProofOptions {
  /** The worktree of the attempt, where its brewer wrote the files its out doc names. */
  folder: (ref: AttemptRef) => string;
  write: (ref: AttemptRef, files: readonly ProofFile[]) => Promise<ProofWritten>;
}

/**
 * `runner`, except that a Lab tech's report that succeeded ends only once the files it names are
 * on the proof branch: an attempt whose files cannot be written fails, retryably, with why.
 */
export const withProof = (
  runner: BrewerRunner,
  { folder, write }: WithProofOptions,
): BrewerRunner => {
  const proved = async ({ ref }: AttemptStart, end: AttemptEnd): Promise<AttemptEnd> => {
    const report = end.ending.kind === 'succeeded' ? labTechOf(end.ending.output) : undefined;
    if (report === undefined) return end;
    let why: string | undefined;
    try {
      const written = await write(ref, await readFiles(folder(ref), report));
      why = written.kind === 'pushed' ? undefined : written.reason;
    } catch (error) {
      why = messageOf(error);
    }
    if (why === undefined) return end;
    return {
      ...end,
      ending: { kind: 'failed', retryable: true, reason: `the proof was not written: ${why}` },
    };
  };
  return {
    progress: (ref) => runner.progress(ref),
    start: (attempt) => {
      const run = runner.start(attempt);
      return { ended: run.ended.then((end) => proved(attempt, end)), stop: () => run.stop() };
    },
  };
};

export interface LabFolderOptions {
  /** Whether an attempt is a Lab tech's. */
  needs: (attempt: AttemptStart) => boolean;
  /** Removes the Lab tech's folder from the attempt's worktree. */
  clear: (ref: AttemptRef) => Promise<void>;
}

/**
 * `runner`, except that a Lab tech's attempt, whatever its ending, clears its folder once it ended.
 * A folder that cannot be cleared leaves the ending as it was: cleanup then keeps the worktree.
 */
export const withLabFolderCleared = (
  runner: BrewerRunner,
  { needs, clear }: LabFolderOptions,
): BrewerRunner => ({
  progress: (ref) => runner.progress(ref),
  start: (attempt) => {
    const run = runner.start(attempt);
    if (!needs(attempt)) return run;
    const ended = run.ended.then(async (end) => {
      await clear(attempt.ref).catch(() => {});
      return end;
    });
    return { ended, stop: () => run.stop() };
  },
});

export interface AgentBrowserOptions {
  /** Whether an attempt is a Lab tech's. */
  needs: (attempt: AttemptStart) => boolean;
  /** The file a command name runs, or `undefined` when it is not on PATH. */
  resolve: (name: string) => string | undefined;
}

/**
 * `runner`, except that the attempt of a Lab tech on a machine without agent-browser never starts a
 * brewer: it ends at once, failed, with one line naming the install.
 */
export const withAgentBrowser = (
  runner: BrewerRunner,
  { needs, resolve }: AgentBrowserOptions,
): BrewerRunner => ({
  progress: (ref) => runner.progress(ref),
  start: (attempt) => {
    if (!needs(attempt) || resolve('agent-browser') !== undefined) return runner.start(attempt);
    const reason = `agent-browser was not found on PATH: ${AGENT_BROWSER_INSTALL}`;
    return {
      ended: Promise.resolve({ ending: { kind: 'failed', retryable: false, reason } }),
      stop: () => {},
    };
  },
});
