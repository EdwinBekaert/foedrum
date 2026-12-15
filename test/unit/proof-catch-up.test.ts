// The proof branch beside a remote that moves on, a clone that never had the branch, and a worktree
// a crash left behind (ADR 1879). Played on a fake git that records every call: no git starts.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { type ProofFile, proofShelf, writeProof } from '../../src/engine/proof.ts';
import { type Answer, failed, fakeGit, suiteFolders } from '../helpers/attempt-worktrees.ts';

const folderOf = suiteFolders('proof-catch-up');
const shot: ProofFile = { file: 'shots/1-after.png', bytes: Uint8Array.from([1, 2, 3]) };

/** The calls that name `subcommand`, each as the arguments after the folder. */
const callsOf = (calls: readonly string[][], subcommand: string): string[][] =>
  calls.filter(([, name]) => name === subcommand).map(([, ...args]) => args);
const names = (calls: readonly string[][]): string[] => calls.map(([, name]) => name ?? '');

const write = async (answer: Answer, open = true) => {
  const root = folderOf();
  const worktree = join(root, 'proof');
  mkdirSync(open ? join(worktree, '.git') : worktree, { recursive: true });
  const fake = fakeGit(answer);
  const written = await writeProof({
    git: fake.git,
    clone: join(root, 'clone'),
    worktree,
    batchId: 'web-7',
    stepId: 'verify',
    files: [shot],
  });
  return { fake, written, worktree };
};

describe('the proof branch catches up with a remote that moved on (ADR 1879)', () => {
  /** A remote that refuses the first push, as one that another Brewery's driver pushed to does. */
  const refusesFirstPush = (): Answer => {
    let pushes = 0;
    return (_cwd, args) => {
      if (args[0] !== 'push') return undefined;
      pushes += 1;
      return pushes === 1
        ? failed('! [rejected] HEAD -> foedrum/proof (fetch first)\n')
        : undefined;
    };
  };

  it('fetches the remote’s branch, starts from it and writes the files again after a refused push', async () => {
    const { fake, written, worktree } = await write(refusesFirstPush());
    assert.equal(written.kind, 'pushed');
    assert.deepEqual(callsOf(fake.calls, 'fetch'), [
      ['fetch', '--no-tags', 'origin', 'refs/heads/foedrum/proof'],
    ]);
    assert.deepEqual(callsOf(fake.calls, 'reset'), [['reset', '--hard', 'FETCH_HEAD']]);
    assert.deepEqual(
      names(fake.calls).filter((name) => name !== 'add'),
      ['commit', 'push', 'fetch', 'reset', 'commit', 'push'],
    );
    assert.equal(existsSync(join(worktree, 'web-7', 'verify', 'shots', '1-after.png')), true);
  });

  it('ends failed with the push’s reason when the remote’s branch cannot be fetched either', async () => {
    const answer: Answer = (_cwd, args) => {
      if (args[0] === 'push') return failed('fatal: unable to access the remote\n');
      return args[0] === 'fetch' ? failed('') : undefined;
    };
    const { fake, written } = await write(answer);
    assert.equal(written.kind, 'failed');
    assert.ok(
      written.kind === 'failed' && written.reason.includes('unable to access'),
      JSON.stringify(written),
    );
    assert.equal(callsOf(fake.calls, 'push').length, 1);
    assert.deepEqual(callsOf(fake.calls, 'reset'), []);
  });

  it('pushes once and fetches nothing when the first push is taken', async () => {
    const { fake } = await write(() => undefined);
    assert.equal(callsOf(fake.calls, 'push').length, 1);
    assert.deepEqual(callsOf(fake.calls, 'fetch'), []);
  });
});

describe('the git of the proof branch runs with no hooks and no auto gc (ADR 1879)', () => {
  it('gives every call the config, and keeps the push’s timeout', async () => {
    const { fake } = await write(() => undefined, false);
    assert.ok(fake.calls.length >= 4, names(fake.calls).join(' '));
    for (const [at, options] of fake.options.entries()) {
      const config = options?.config;
      assert.equal(config?.['gc.auto'], '0', names(fake.calls)[at]);
      assert.equal(config?.['maintenance.auto'], 'false', names(fake.calls)[at]);
      assert.ok(config?.['core.hooksPath'] !== undefined, names(fake.calls)[at]);
    }
    const push = names(fake.calls).indexOf('push');
    assert.equal(fake.options[push]?.timeoutMs, 120_000);
  });
});

describe('a worktree a crash left behind (ADR 1879)', () => {
  it('prunes the registrations, clears the folder and adds the worktree once more', async () => {
    let adds = 0;
    const root = folderOf();
    const worktree = join(root, 'proof');
    mkdirSync(worktree, { recursive: true });
    writeFileSync(join(worktree, 'half-written'), 'x');
    let leftover: boolean | undefined;
    const answer: Answer = (_cwd, args) => {
      if (args[0] !== 'worktree' || args[1] !== 'add') return undefined;
      adds += 1;
      leftover = existsSync(join(worktree, 'half-written'));
      return adds === 1 ? failed('fatal: already exists\n') : undefined;
    };
    const fake = fakeGit(answer);
    const written = await writeProof({
      git: fake.git,
      clone: join(root, 'clone'),
      worktree,
      batchId: 'web-7',
      stepId: 'verify',
      files: [shot],
    });
    assert.equal(written.kind, 'pushed');
    assert.equal(adds, 2);
    assert.equal(leftover, false);
    assert.deepEqual(
      callsOf(fake.calls, 'worktree').map(([, what]) => what),
      ['add', 'prune', 'add'],
    );
  });
});

describe('what rack deletes where the proof branch was never made (ADR 1879)', () => {
  const shelf = (answer: Answer, folders: readonly string[] = ['web-7']) => {
    const root = folderOf();
    const worktree = join(root, 'proof');
    for (const folder of folders) mkdirSync(join(worktree, folder), { recursive: true });
    const fake = fakeGit(answer);
    const ofShelf = proofShelf({
      git: fake.git,
      clone: join(root, 'clone'),
      worktree,
      batchesOf: () => ['web-7'],
    });
    return { fake, ofShelf, worktree };
  };
  // `ls-remote --exit-code` ends with 2 when the remote has no such ref.
  const noSuchRef = { ...failed(''), code: 2 };
  const neverMade: Answer = (_cwd, args) => {
    if (args[0] === 'ls-remote') return noSuchRef;
    return args[0] === 'rev-parse' || args[0] === 'fetch' ? failed('') : undefined;
  };

  it('makes no branch, no worktree, no commit and no push when neither the clone nor the remote has it', async () => {
    const { fake, ofShelf, worktree } = shelf(neverMade, []);
    await ofShelf.drop(['2026-05-14']);
    assert.equal(callsOf(fake.calls, 'fetch').length, 1, 'the remote is asked once');
    for (const name of ['worktree', 'add', 'commit', 'push']) {
      assert.deepEqual(callsOf(fake.calls, name), [], name);
    }
    assert.equal(existsSync(worktree), false);
  });

  it('deletes from a branch the remote has, which a first write made on another machine', async () => {
    let fetched = false;
    const answer: Answer = (_cwd, args) => {
      if (args[0] === 'fetch') fetched = true;
      return args[0] === 'rev-parse' && !fetched ? failed('') : undefined;
    };
    const { fake, ofShelf } = shelf(answer);
    await ofShelf.drop(['2026-05-14']);
    assert.equal(callsOf(fake.calls, 'commit').length, 1);
    assert.equal(callsOf(fake.calls, 'push').length, 1);
  });

  it('throws git’s reason, and makes nothing, when the remote cannot be reached to tell if it has the branch', async () => {
    const unreachable: Answer = (_cwd, args) => {
      if (args[0] === 'rev-parse') return failed('');
      if (args[0] === 'fetch') return failed('fatal: unable to access the remote\n');
      return args[0] === 'ls-remote' ? failed('fatal: no route\n') : undefined;
    };
    const { fake, ofShelf } = shelf(unreachable);
    await assert.rejects(ofShelf.drop(['2026-05-14']), /unable to access/);
    for (const name of ['worktree', 'commit', 'push']) {
      assert.deepEqual(callsOf(fake.calls, name), [], name);
    }
  });

  it('throws when the fetch failed but the remote lists the branch', async () => {
    const answer: Answer = (_cwd, args) => {
      if (args[0] === 'rev-parse') return failed('');
      return args[0] === 'fetch' ? failed('fatal: object transfer broke\n') : undefined;
    };
    const { fake, ofShelf } = shelf(answer);
    await assert.rejects(ofShelf.drop(['2026-05-14']), /object transfer broke/);
    assert.deepEqual(callsOf(fake.calls, 'push'), []);
  });

  it('asks the remote nothing but the fetch when a write makes the branch', async () => {
    const answer: Answer = (_cwd, args) =>
      args[0] === 'rev-parse' || args[0] === 'fetch' ? failed('') : undefined;
    const { fake } = await write(answer, false);
    assert.deepEqual(callsOf(fake.calls, 'ls-remote'), []);
  });
});

describe('what rack deletes where the proof branch holds nothing of the batches (ADR 1879)', () => {
  const shelf = (answer?: Answer) => {
    const root = folderOf();
    const worktree = join(root, 'proof');
    mkdirSync(join(worktree, 'web-9'), { recursive: true });
    const fake = fakeGit(answer);
    const ofShelf = proofShelf({
      git: fake.git,
      clone: join(root, 'clone'),
      worktree,
      batchesOf: () => ['web-7', 'web-8'],
    });
    return { fake, ofShelf, worktree };
  };

  it('makes no commit and no push when none of the batches has a folder', async () => {
    const { fake, ofShelf, worktree } = shelf();
    await ofShelf.drop(['2026-05-14']);
    assert.deepEqual(callsOf(fake.calls, 'commit'), []);
    assert.deepEqual(callsOf(fake.calls, 'push'), []);
    assert.equal(existsSync(join(worktree, 'web-9')), true);
  });

  it('pushes nothing more when the remote’s branch no longer holds the folders after a refused push', async () => {
    let folder = '';
    const answer: Answer = (_cwd, args) => {
      if (args[0] === 'push') return failed('! [rejected] HEAD -> foedrum/proof (fetch first)\n');
      if (args[0] === 'reset') rmSync(folder, { recursive: true, force: true });
      return undefined;
    };
    const { fake, ofShelf, worktree } = shelf(answer);
    folder = join(worktree, 'web-7');
    mkdirSync(folder, { recursive: true });
    await ofShelf.drop(['2026-05-14']);
    assert.equal(callsOf(fake.calls, 'push').length, 1);
    assert.equal(callsOf(fake.calls, 'commit').length, 1);
    assert.deepEqual(callsOf(fake.calls, 'reset'), [['reset', '--hard', 'FETCH_HEAD']]);
  });
});
