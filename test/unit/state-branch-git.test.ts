import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold } from '../../src/engine/fold.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { isStepBoundary, StateBranchStopError } from '../../src/engine/state-branch.ts';
import * as stateBranchGit from '../../src/engine/state-branch-git.ts';
import { openStateBranch } from '../../src/engine/state-branch-git.ts';
import { takeFileLock } from '../../src/platform/file-lock.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';
import { suiteFolders } from '../helpers/attempt-worktrees.ts';
import { eventBuilders } from '../helpers/events.ts';
import { gitOnRecording } from '../helpers/recorded-worktree-git.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const routeBy = '2026-12-31T00:00:00.000Z';
const orderedB1 = eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 6 }, routeBy });
const orderedB2 = eventBuilders['batch.ordered']({ batchId: 'b2', order: { issue: 6 }, routeBy });
const orderedB2Issue7 = eventBuilders['batch.ordered']({
  batchId: 'b2',
  order: { issue: 7 },
  routeBy,
});
const scheduledB1 = eventBuilders['step.scheduled']({
  batchId: 'b1',
  stepId: 'plan',
  attempt: 1,
  deadlineAt: '2026-10-15T12:00:00Z',
});
const released = eventBuilders['release.observed']({
  repo: 'acme/lib-core',
  package: 'lib-core',
  version: '2.4.0',
});
const line = (id: number, event: Event): string => `${JSON.stringify({ id, event })}\n`;

const sha = (n: number): string => n.toString(16).padStart(40, '0');
const ok = (stdout = ''): GitResult => ({ code: 0, stdout, stderr: '' });
const exit = (code: number | null, stderr = '', stdout = ''): GitResult => ({
  code,
  stdout,
  stderr,
});

interface Call {
  cwd: string;
  args: string[];
  timeoutMs: number | undefined;
  config: Readonly<Record<string, string>> | undefined;
  maxOutputBytes: number | undefined;
}

/**
 * A fake git that simulates what the shell relies on: the remote branch, the clone's local
 * branch, the worktree's head and its commits. `files` is written into the worktree when it is
 * created, as if checked out from the remote. `answer` overrides any call.
 */
class FakeGit {
  readonly calls: Call[] = [];
  remote: string | undefined;
  head: string | undefined;
  localBranch = false;
  /** The files of the remote branch, written into a new worktree. */
  files: Record<string, string> = {};
  signing = false;
  /** The worktree's git folder, where git keeps its index.lock and HEAD.lock. */
  gitDir = '';
  /** The clone's common git folder, where git keeps the branch's ref lock. */
  commonDir = '';
  private next = 100;
  answer: (args: string[]) => GitResult | undefined = () => undefined;

  private readonly worktree: string;

  constructor(worktree: string) {
    this.worktree = worktree;
  }

  readonly git: Git = async (cwd, args, options) => {
    const list = [...args];
    this.calls.push({
      cwd,
      args: list,
      timeoutMs: options?.timeoutMs,
      config: options?.config,
      maxOutputBytes: options?.maxOutputBytes,
    });
    return this.answer(list) ?? this.simulate(list);
  };

  private simulate(args: string[]): GitResult {
    const [command, ...rest] = args;
    const lock = join(this.gitDir, 'index.lock');
    if (['write-tree', 'add', 'commit'].includes(command ?? '') && existsSync(lock)) {
      return exit(128, `fatal: Unable to create '${lock}': File exists.\n`);
    }
    const refLock = join(this.commonDir, 'refs', 'heads', 'foedrum', 'state.lock');
    const headLock = join(this.gitDir, 'HEAD.lock');
    if (command === 'commit' && (existsSync(refLock) || existsSync(headLock))) {
      const held = existsSync(refLock) ? refLock : headLock;
      return exit(128, `fatal: cannot lock ref 'HEAD': Unable to create '${held}': File exists.\n`);
    }
    // A worktree add that creates the branch, and the signing check's update-ref, lock their ref.
    const probeLock = join(this.commonDir, 'refs', 'foedrum', 'signing-check.lock');
    const locked =
      command === 'worktree' && rest.includes('-b') && existsSync(refLock)
        ? refLock
        : command === 'update-ref' &&
            rest.includes('refs/foedrum/signing-check') &&
            existsSync(probeLock)
          ? probeLock
          : undefined;
    if (locked !== undefined) {
      return exit(128, `fatal: cannot lock ref: Unable to create '${locked}': File exists.\n`);
    }
    // Deleting a ref, packed or not, takes the clone's packed-refs.lock.
    const packedLock = join(this.commonDir, 'packed-refs.lock');
    if (command === 'update-ref' && rest.includes('-d') && existsSync(packedLock)) {
      return exit(1, `error: Unable to create '${packedLock}': File exists.\n`);
    }
    switch (command) {
      case 'ls-remote':
        return this.remote === undefined
          ? exit(2)
          : ok(`${this.remote}\trefs/heads/foedrum/state\n`);
      case 'fetch':
      case 'update-ref':
      case 'add':
      case 'status':
      case 'ls-tree':
        return ok();
      case 'reset':
        this.head = rest.at(-1);
        return ok();
      case 'rev-parse':
        if (rest[0] === '--absolute-git-dir') return ok(`${this.gitDir}\n`);
        if (rest.join(' ') === '--path-format=absolute --git-common-dir')
          return ok(`${this.commonDir}\n`);
        if (rest.includes('refs/heads/foedrum/state'))
          return this.localBranch ? ok(sha(1)) : exit(1);
        return this.head === undefined ? exit(1) : ok(`${this.head}\n`);
      case 'worktree': {
        mkdirSync(this.worktree, { recursive: true });
        writeFileSync(join(this.worktree, '.git'), 'gitdir: elsewhere\n');
        if (!rest.includes('--orphan')) {
          this.head = this.remote;
          for (const [path, text] of Object.entries(this.files)) {
            mkdirSync(dirname(join(this.worktree, path)), { recursive: true });
            writeFileSync(join(this.worktree, path), text);
          }
        }
        return ok();
      }
      case 'symbolic-ref':
        return ok('foedrum/state\n');
      case 'config':
        return this.signing ? ok('true\n') : exit(1);
      case 'write-tree':
        return ok(`${sha(9)}\n`);
      case 'commit-tree':
        return ok(`${sha(10)}\n`);
      case 'merge-base':
        return ok();
      case 'merge':
        this.head = rest.at(-1);
        return ok();
      case 'diff':
        return exit(1);
      case 'commit':
        this.head = sha(this.next++);
        return ok();
      case 'push': {
        // The refspec's source: the branch pushes what it points at now, a commit pushes itself.
        const source = rest.at(-1)?.split(':')[0];
        this.remote = source === 'refs/heads/foedrum/state' ? this.head : source;
        return ok('To origin\n \trefs/heads/foedrum/state:refs/heads/foedrum/state\tx..y\nDone\n');
      }
      default:
        throw new Error(`unexpected git ${args.join(' ')}`);
    }
  }

  commands(): string[] {
    return this.calls.map((call) => call.args.slice(0, 2).join(' '));
  }

  find(command: string): Call | undefined {
    return this.calls.find((call) => call.args[0] === command);
  }
}

describe('openStateBranch with a fake git', () => {
  let dir: TempDir;
  let worktree: string;
  let store: EventStore;
  let fake: FakeGit;
  const clone = 'brewery';

  beforeEach(() => {
    dir = makeTempDir('state-branch');
    worktree = join(dir.path, 'state');
    store = openSqliteEventStore(':memory:');
    fake = new FakeGit(worktree);
    fake.gitDir = join(dir.path, 'clone-git', 'worktrees', 'state');
    fake.commonDir = join(dir.path, 'clone-git');
  });
  afterEach(() => {
    said.length = 0;
    store.close();
    dir.remove();
  });

  const said: string[] = [];
  const branch = (
    sleep?: (ms: number) => Promise<void>,
    sharedWithTarget?: boolean,
    writerWaitMs?: number,
  ) =>
    openStateBranch({
      store,
      git: fake.git,
      clone,
      worktree,
      out: (line) => said.push(line),
      ...(sleep === undefined ? {} : { sleep }),
      ...(sharedWithTarget === undefined ? {} : { sharedWithTarget }),
      ...(writerWaitMs === undefined ? {} : { writerWaitMs }),
    });
  const append = (...events: Event[]): void =>
    store.withTransaction((tx) => {
      for (const event of events) tx.append(event);
    });
  const read = (path: string): string => readFileSync(join(worktree, path), 'utf8');

  describe('start', () => {
    it('creates an orphan worktree for a new Brewery and is ready', async () => {
      const result = await branch().start();

      assert.deepEqual(result, { decision: 'ready' });
      const add = fake.calls.find((call) => call.args[0] === 'worktree');
      assert.deepEqual(add?.args, ['worktree', 'add', '--orphan', '-b', 'foedrum/state', worktree]);
      assert.equal(add?.cwd, clone);
      assert.equal(fake.find('fetch'), undefined);
    });

    it('rebuilds a missing database from the branch, keeping ids', async () => {
      fake.remote = sha(5);
      fake.files = {
        'events.jsonl': line(3, released),
        'batches/b1/events.jsonl': line(1, orderedB1) + line(4, scheduledB1),
        'batches/b2/events.jsonl': line(2, orderedB2),
        'batches/b1/plan-1.md': '# Plan\n',
      };

      const result = await branch().start();

      assert.deepEqual(result, { decision: 'restore' });
      assert.deepEqual(store.eventsAfter(0), [
        { id: 1, event: orderedB1 },
        { id: 2, event: orderedB2 },
        { id: 3, event: released },
        { id: 4, event: scheduledB1 },
      ]);
      assert.deepEqual(store.pushedThrough(), { eventId: 4, commit: sha(5) });
      const fetch = fake.find('fetch');
      assert.deepEqual(fetch?.args, [
        'fetch',
        '--no-tags',
        'origin',
        '+refs/heads/foedrum/state:refs/remotes/origin/foedrum/state',
      ]);
      const add = fake.find('worktree');
      assert.deepEqual(add?.args, [
        'worktree',
        'add',
        '--no-track',
        '-b',
        'foedrum/state',
        worktree,
        sha(5),
      ]);
    });

    it('uses the local branch when the clone has one', async () => {
      fake.remote = sha(5);
      fake.localBranch = true;
      await branch().start();
      assert.deepEqual(fake.find('worktree')?.args, ['worktree', 'add', worktree, 'foedrum/state']);
    });

    it('fast-forwards a worktree that is behind, then appends the new events', async () => {
      append(orderedB1);
      store.withTransaction((tx) => tx.markPushed({ eventId: 1, commit: sha(4) }));
      mkdirSync(join(worktree, 'batches', 'b1'), { recursive: true });
      writeFileSync(join(worktree, '.git'), 'gitdir: elsewhere\n');
      fake.head = sha(4);
      fake.remote = sha(6);
      // The merge brings the other engine's event 2 into the worktree.
      fake.answer = (args) => {
        if (args[0] !== 'merge') return undefined;
        writeFileSync(
          join(worktree, 'batches', 'b1', 'events.jsonl'),
          line(1, orderedB1) + line(2, scheduledB1),
        );
        fake.head = sha(6);
        return ok();
      };

      const result = await branch().start();

      assert.deepEqual(result, { decision: 'restore' });
      assert.deepEqual(fake.find('merge')?.args, ['merge', '--ff-only', '-q', sha(6)]);
      assert.deepEqual(
        store.eventsAfter(0).map((stored) => stored.id),
        [1, 2],
      );
      assert.deepEqual(store.pushedThrough(), { eventId: 2, commit: sha(6) });
    });

    // A store that is behind keeps its events, so the worktree must hold nothing of its own.
    const behind = (status: string) => {
      append(orderedB1);
      store.withTransaction((tx) => tx.markPushed({ eventId: 1, commit: sha(4) }));
      mkdirSync(worktree, { recursive: true });
      writeFileSync(join(worktree, '.git'), 'gitdir: elsewhere\n');
      fake.head = sha(4);
      fake.remote = sha(5);
      fake.answer = (args) => {
        if (args[0] === 'status') return ok(status);
        if (args[0] !== 'merge') return undefined;
        mkdirSync(join(worktree, 'batches', 'b1'), { recursive: true });
        writeFileSync(join(worktree, 'batches', 'b1', 'events.jsonl'), line(1, orderedB1));
        fake.head = args.at(-1);
        return ok();
      };
    };

    it('refuses to catch up over changed log files in the worktree', async () => {
      behind(' M batches/b1/events.jsonl\0');
      await assert.rejects(branch().start(), StateBranchStopError);
      assert.equal(store.lastEventId(), 1);
      assert.equal(fake.find('merge'), undefined);
    });

    it('refuses to catch up over an untracked log file, which the rebuild would read', async () => {
      behind('?? batches/b9/events.jsonl\0');
      await assert.rejects(branch().start(), StateBranchStopError);
      assert.equal(fake.find('merge'), undefined);
    });

    it('catches up next to an untracked out doc', async () => {
      behind('?? batches/b1/plan-1.md\0');
      assert.deepEqual(await branch().start(), { decision: 'restore' });
      assert.deepEqual(store.pushedThrough(), { eventId: 1, commit: sha(5) });
    });

    it('rebuilds a moved-aside database over a diverged worktree, resetting only the local branch', async () => {
      // The engine stopped after a rejected push; a human moved the database aside.
      mkdirSync(join(worktree, 'batches', 'b9'), { recursive: true });
      writeFileSync(join(worktree, '.git'), 'gitdir: elsewhere\n');
      writeFileSync(
        join(worktree, 'batches', 'b9', 'events.jsonl'),
        line(2, eventBuilders['batch.ordered']({ batchId: 'b9', order: { issue: 6 }, routeBy })),
      );
      writeFileSync(join(worktree, 'batches', 'b9', 'plan-1.md'), '# Plan\n');
      fake.head = sha(7);
      fake.remote = sha(8);
      fake.answer = (args) => {
        if (args[0] === 'status') {
          return ok(' M events.jsonl\0?? batches/b9/events.jsonl\0?? batches/b9/plan-1.md\0');
        }
        if (args[0] === 'reset') {
          writeFileSync(join(worktree, 'events.jsonl'), line(1, released));
          fake.head = args.at(-1);
          return ok();
        }
        return undefined;
      };

      assert.deepEqual(await branch().start(), { decision: 'restore' });

      assert.deepEqual(fake.find('reset')?.args, ['reset', '-q', '--hard', sha(8)]);
      assert.equal(fake.find('merge'), undefined);
      assert.equal(fake.find('push'), undefined);
      assert.equal(existsSync(join(worktree, 'batches', 'b9', 'events.jsonl')), false);
      assert.equal(existsSync(join(worktree, 'batches', 'b9', 'plan-1.md')), true);
      assert.deepEqual(store.eventsAfter(0), [{ id: 1, event: released }]);
      assert.deepEqual(store.pushedThrough(), { eventId: 1, commit: sha(8) });
    });

    it('refuses a remote branch with a symbolic link before checking anything out', async () => {
      fake.remote = sha(5);
      fake.answer = (args) =>
        args[0] === 'ls-tree' ? ok(`120000 blob ${sha(3)}\tbatches/b1\0`) : undefined;
      await assert.rejects(
        branch().start(),
        (error) => error instanceof StateBranchStopError && /batches\/b1/.test(error.message),
      );
      assert.deepEqual(fake.find('ls-tree')?.args, ['ls-tree', '-r', '-z', sha(5)]);
      assert.equal(fake.find('worktree'), undefined);
    });

    // The tree lists every event file of the branch, about 100 bytes each, so it would pass the
    // runner's 4 MiB default at about 40,000 files and stop every sync.
    it('lists the remote tree with an output limit of 256 MiB, far above the default', async () => {
      fake.remote = sha(5);
      await branch().start();
      assert.equal(fake.find('ls-tree')?.maxOutputBytes, 256 * 1024 * 1024);
    });

    it("fails with git's error when it cannot tell whether the branch contains the marker", async () => {
      append(orderedB1);
      store.withTransaction((tx) => tx.markPushed({ eventId: 1, commit: sha(4) }));
      fake.remote = sha(8);
      fake.answer = (args) =>
        args[0] === 'merge-base'
          ? exit(128, `fatal: Not a valid commit name ${sha(4)}\n`)
          : undefined;
      await assert.rejects(
        branch().start(),
        (error) =>
          !(error instanceof StateBranchStopError) && /Not a valid commit name/.test(String(error)),
      );
    });

    // The worktree was deleted, so start makes a new one from the remote: its head is the
    // remote's, and the flush must check every log file in it.
    it("stops a recovery flush when the remote has another engine's event with our id", async () => {
      append(orderedB1, scheduledB1);
      fake.remote = sha(5);
      fake.files = {
        'batches/b1/events.jsonl': line(1, orderedB1),
        'batches/b2/events.jsonl': line(2, orderedB2),
      };
      await assert.rejects(
        branch().start(),
        (error) => error instanceof StateBranchStopError && /event 2/.test(error.message),
      );
      assert.equal(fake.find('push'), undefined);
      assert.equal(store.pushedThrough(), undefined);
    });

    it('finishes our own push whose marker was not written, without a new commit', async () => {
      append(orderedB1, scheduledB1);
      fake.remote = sha(5);
      fake.files = { 'batches/b1/events.jsonl': line(1, orderedB1) + line(2, scheduledB1) };
      fake.answer = (args) => (args[0] === 'diff' ? ok() : undefined);
      const result = await branch().start();
      assert.deepEqual(result, {
        decision: 'flush',
        flush: { kind: 'pushed', through: 2, commit: sha(5) },
      });
      assert.equal(fake.find('commit'), undefined);
      assert.deepEqual(store.pushedThrough(), { eventId: 2, commit: sha(5) });
    });

    it('flushes events that were never pushed', async () => {
      append(orderedB1, released);
      const result = await branch().start();
      assert.equal(result.decision, 'flush');
      assert.deepEqual(result.flush, { kind: 'pushed', through: 2, commit: sha(100) });
      assert.equal(read('batches/b1/events.jsonl'), line(1, orderedB1));
      assert.equal(read('events.jsonl'), line(2, released));
    });

    it('stops when local events were not pushed and the branch moved, naming both heads', async () => {
      append(orderedB1, orderedB2);
      store.withTransaction((tx) => tx.markPushed({ eventId: 1, commit: sha(4) }));
      mkdirSync(worktree, { recursive: true });
      writeFileSync(join(worktree, '.git'), 'gitdir: elsewhere\n');
      fake.head = sha(7);
      fake.remote = sha(8);

      await assert.rejects(
        branch().start(),
        (error) =>
          error instanceof StateBranchStopError &&
          error.message.includes(sha(7)) &&
          error.message.includes(`origin/foedrum/state is at ${sha(8)}`),
      );
      assert.equal(fake.find('push'), undefined);
    });

    it('checks that the remote branch still contains the last pushed commit', async () => {
      append(orderedB1);
      store.withTransaction((tx) => tx.markPushed({ eventId: 1, commit: sha(4) }));
      fake.remote = sha(8);
      fake.answer = (args) => (args[0] === 'merge-base' ? exit(1) : undefined);
      await assert.rejects(branch().start(), /rewritten/);
      assert.deepEqual(fake.find('merge-base')?.args, [
        'merge-base',
        '--is-ancestor',
        sha(4),
        sha(8),
      ]);
    });

    it('uses only the exact state branch from ls-remote, not a ref that ends like it', async () => {
      fake.answer = (args) =>
        args[0] === 'ls-remote'
          ? ok(`${sha(66)}\trefs/heads/x/refs/heads/foedrum/state\n`)
          : undefined;
      assert.deepEqual(await branch().start(), { decision: 'ready' });
      assert.equal(fake.find('fetch'), undefined);
      assert.ok(fake.calls.every((call) => !call.args.includes(sha(66))));
    });

    it('fails when the worktree cannot be listed, instead of seeing no batches', async () => {
      fake.remote = sha(5);
      fake.files = { batches: 'a file where a folder belongs\n' };
      await assert.rejects(branch().start(), /ENOTDIR/);
      assert.equal(store.pushedThrough(), undefined);
    });

    it("fails with git's error when it cannot read the worktree's head", async () => {
      append(orderedB1);
      fake.remote = sha(5);
      fake.answer = (args) =>
        args[0] === 'rev-parse' && args.includes('HEAD')
          ? exit(null, 'git timed out after 60000 ms')
          : undefined;
      await assert.rejects(
        branch().start(),
        (error) => !(error instanceof StateBranchStopError) && /timed out/.test(String(error)),
      );
    });

    it('fails when the remote cannot be reached', async () => {
      fake.answer = (args) =>
        args[0] === 'ls-remote' ? exit(128, 'fatal: unable to access origin\n') : undefined;
      await assert.rejects(branch().start(), /unable to access origin/);
      assert.equal(fake.find('worktree'), undefined);
    });

    it('refuses a worktree that is on another branch', async () => {
      mkdirSync(worktree, { recursive: true });
      writeFileSync(join(worktree, '.git'), 'gitdir: elsewhere\n');
      fake.answer = (args) => (args[0] === 'symbolic-ref' ? ok('main\n') : undefined);
      await assert.rejects(branch().start(), /main/);
    });
  });

  // --no-verify skips pre-commit and pre-push only; post-commit, post-checkout, post-merge and
  // reference-transaction would still run the clone's hooks.
  describe('git hooks', () => {
    const hooks = () => join(dir.path, 'no-hooks');

    it('runs every git call with core.hooksPath at an empty folder next to the worktree', async () => {
      fake.remote = sha(5);
      const state = branch();
      await state.start();
      append(orderedB1);
      await state.flush();

      assert.ok(fake.find('worktree') && fake.find('commit') && fake.find('push'));
      for (const call of fake.calls) {
        assert.equal(call.config?.['core.hooksPath'], hooks(), call.args.join(' '));
      }
      assert.deepEqual(readdirSync(hooks()), []);
    });

    // No auto gc or maintenance outlives the writer lock and takes the branch's ref lock.
    it('runs every git call with auto gc and maintenance off', async () => {
      fake.remote = sha(5);
      const state = branch();
      await state.start();
      append(orderedB1);
      await state.flush();

      assert.ok(fake.find('commit'));
      for (const call of fake.calls) {
        assert.equal(call.config?.['gc.auto'], '0', call.args.join(' '));
        assert.equal(call.config?.['maintenance.auto'], 'false', call.args.join(' '));
      }
    });

    it('refuses a hooks folder that is not empty', async () => {
      mkdirSync(hooks(), { recursive: true });
      writeFileSync(join(hooks(), 'post-commit'), '#!/bin/sh\n');
      await assert.rejects(branch().start(), /no-hooks/);
      assert.deepEqual(fake.calls, []);
    });
  });

  describe('the signing check at start', () => {
    it('makes a test commit on a throw-away ref and deletes the ref', async () => {
      await branch().start();
      const probe = fake.calls.filter((call) =>
        ['write-tree', 'commit-tree', 'update-ref'].includes(call.args[0] ?? ''),
      );
      assert.deepEqual(
        probe.map((call) => call.args),
        [
          ['write-tree'],
          ['commit-tree', sha(9), '-m', 'Foedrum signing check'],
          ['update-ref', 'refs/foedrum/signing-check', sha(10)],
          ['update-ref', '-d', 'refs/foedrum/signing-check', sha(10)],
        ],
      );
      for (const call of probe) assert.equal(call.cwd, worktree);
      const commit = probe[1];
      assert.ok(commit?.timeoutMs !== undefined && commit.timeoutMs <= 15_000, 'a short timeout');
    });

    it('refuses to start when signing is on and the test commit fails, naming the setting', async () => {
      fake.signing = true;
      fake.answer = (args) =>
        args[0] === 'commit-tree' ? exit(128, 'error: gpg failed to sign the data\n') : undefined;
      await assert.rejects(
        branch().start(),
        (error) =>
          error instanceof StateBranchStopError &&
          /commit\.gpgSign/.test(error.message) &&
          /gpg failed to sign the data/.test(error.message),
      );
      assert.deepEqual(
        fake.calls.filter((call) => call.args[0] === 'update-ref'),
        [],
      );
    });

    // commit-tree does not read commit.gpgSign, so the check asks for a signature itself.
    it('signs the test commit when the clone signs', async () => {
      fake.signing = true;
      await branch().start();
      assert.deepEqual(fake.find('commit-tree')?.args, [
        'commit-tree',
        '-S',
        sha(9),
        '-m',
        'Foedrum signing check',
      ]);
    });

    it('refuses to start when the test commit times out', async () => {
      fake.signing = true;
      fake.answer = (args) => (args[0] === 'commit-tree' ? exit(null, 'killed') : undefined);
      await assert.rejects(branch().start(), /commit\.gpgSign/);
    });

    it("refuses to start when a commit fails without signing, with git's reason", async () => {
      fake.answer = (args) =>
        args[0] === 'commit-tree'
          ? exit(128, 'fatal: unable to auto-detect email address\n')
          : undefined;
      await assert.rejects(
        branch().start(),
        (error) =>
          error instanceof StateBranchStopError &&
          /unable to auto-detect email address/.test(error.message) &&
          !/gpgSign/.test(error.message),
      );
    });
  });

  describe('the archive (ADR 0383)', () => {
    it('takes the id of a folder a forget left in batches/ before its move, as the archive takes its own', async () => {
      fake.files = {
        'batches/b4/events.jsonl': line(
          1,
          eventBuilders['batch.ordered']({ batchId: 'b4', order: { issue: 6 }, routeBy }),
        ),
      };
      fake.remote = sha(5);
      const state = branch();
      await state.start();
      assert.deepEqual([...state.archived()], ['b4']);
    });

    it('a rebuild reads no file of the archive: regression test', async () => {
      fake.remote = sha(5);
      fake.files = {
        'batches/b2/events.jsonl': line(2, orderedB2),
        'archive/2026-11-12/b1/events.jsonl': line(1, orderedB1),
      };
      assert.deepEqual(await branch().start(), { decision: 'restore' });
      assert.deepEqual(store.eventsAfter(0), [{ id: 2, event: orderedB2 }]);
    });

    it('moves the folders of the batches it names, and of those the store forgot, and drops a date', async () => {
      const orderedB3 = eventBuilders['batch.ordered']({
        batchId: 'b3',
        order: { issue: 6 },
        routeBy,
      });
      fake.remote = sha(5);
      fake.files = {
        'batches/b1/events.jsonl': line(1, orderedB1),
        'batches/b1/plan-1.md': '# Plan\n',
        'batches/b2/events.jsonl': line(2, orderedB2),
        'batches/b3/events.jsonl': line(3, orderedB3),
        'archive/2026-05-01/b0/events.jsonl': line(
          1,
          eventBuilders['batch.ordered']({ batchId: 'b0', order: { issue: 6 }, routeBy }),
        ),
      };
      const state = branch();
      await state.start();
      await state.shelve(['b1'], '2026-11-12', (id) => id === 'b2');
      assert.equal(read('archive/2026-11-12/b1/plan-1.md'), '# Plan\n');
      assert.equal(read('archive/2026-11-12/b3/events.jsonl'), line(3, orderedB3));
      assert.equal(read('batches/b2/events.jsonl'), line(2, orderedB2));
      assert.equal(existsSync(join(worktree, 'batches', 'b1')), false);
      assert.deepEqual([...state.archived()].sort(), ['b0', 'b1', 'b2', 'b3']);
      assert.deepEqual((await state.dates()).sort(), ['2026-05-01', '2026-11-12']);
      await state.drop(['2026-05-01']);
      assert.deepEqual(await state.dates(), ['2026-11-12']);
      // Shelved twice, as a crash before the push leaves it: nothing more moves.
      await state.shelve(['b1'], '2026-11-12', (id) => id === 'b2');
      assert.deepEqual(readdirSync(join(worktree, 'archive', '2026-11-12')).sort(), ['b1', 'b3']);
    });

    it('the archive move retries a rename that Windows refused once', async () => {
      fake.remote = sha(5);
      fake.files = { 'batches/b1/events.jsonl': line(1, orderedB1) };
      const moves: string[] = [];
      const waits: number[] = [];
      const state = openStateBranch({
        store,
        git: fake.git,
        clone,
        worktree,
        sleep: async (ms) => {
          waits.push(ms);
        },
        // Refused once, as Windows does while a scan holds a file in the folder.
        rename: async (from, to) => {
          moves.push(from);
          if (moves.length === 1) {
            throw Object.assign(new Error('EPERM: operation not permitted, rename'), {
              code: 'EPERM',
            });
          }
          await rename(from, to);
        },
      });
      await state.start();
      await state.shelve(['b1'], '2026-11-12', () => false);
      assert.equal(moves.length, 2);
      // Waited once, on the branch's own sleep, before the second try.
      assert.equal(waits.length, 1);
      assert.equal(read('archive/2026-11-12/b1/events.jsonl'), line(1, orderedB1));
    });
  });

  describe('flush', () => {
    const started = async () => {
      const state = branch();
      await state.start();
      fake.calls.length = 0;
      return state;
    };

    // A user's pack-refs whose ref lock a flush removed can set the branch back to its
    // packed value after the commit; the events are then not on the branch.
    it('fails without pushing or moving the marker when a commit leaves the branch where it was', async () => {
      const state = await started();
      append(orderedB1);
      assert.equal((await state.flush()).kind, 'pushed');
      append(scheduledB1);
      fake.answer = (args) => (args[0] === 'commit' ? ok() : undefined);
      fake.calls.length = 0;

      const result = await state.flush();

      assert.equal(result.kind, 'failed');
      assert.match(result.kind === 'failed' ? result.reason : '', /refs\/heads\/foedrum\/state/);
      assert.equal(fake.find('push'), undefined);
      assert.equal(store.pushedThrough()?.eventId, 1);
      // The next tick commits again and pushes.
      fake.answer = () => undefined;
      assert.deepEqual(await state.flush(), { kind: 'pushed', through: 2, commit: sha(101) });
    });

    // A user's pack-refs can also set the branch back after that check: the push then sends the
    // commit the flush checked, which is the one the marker names.
    it('pushes the commit it checked, even when the branch moves back before the push', async () => {
      const state = await started();
      append(orderedB1);
      assert.equal((await state.flush()).kind, 'pushed');
      const before = fake.head;
      append(scheduledB1);
      fake.answer = (args) => {
        if (args[0] === 'push') fake.head = before;
        return undefined;
      };

      assert.deepEqual(await state.flush(), { kind: 'pushed', through: 2, commit: sha(101) });

      assert.equal(fake.remote, sha(101));
      assert.deepEqual(store.pushedThrough(), { eventId: 2, commit: sha(101) });
    });

    it('writes, commits and pushes the events after the marker, then moves the marker', async () => {
      const state = await started();
      append(orderedB1, released, scheduledB1);

      const result = await state.flush();

      assert.deepEqual(result, { kind: 'pushed', through: 3, commit: sha(100) });
      assert.equal(read('batches/b1/events.jsonl'), line(1, orderedB1) + line(3, scheduledB1));
      assert.equal(read('events.jsonl'), line(2, released));
      assert.deepEqual(store.pushedThrough(), { eventId: 3, commit: sha(100) });
      const args = (command: string) => fake.find(command)?.args;
      assert.deepEqual(args('commit'), ['commit', '--no-verify', '-q', '-m', 'Record events 1–3']);
      // Temporary files a crash left behind never go into a state commit.
      assert.deepEqual(args('add'), ['add', '-A', '--', '.', ':(exclude,glob)**/*.foedrum-tmp']);
      assert.deepEqual(args('push'), [
        'push',
        '--porcelain',
        '--no-verify',
        'origin',
        `${sha(100)}:refs/heads/foedrum/state`,
      ]);
      assert.ok((fake.find('push')?.timeoutMs ?? 0) > 0, 'the push has a timeout');
      for (const call of fake.calls) assert.equal(call.cwd, worktree);
    });

    it('adds a .gitattributes that keeps git from converting line ends', async () => {
      const state = await started();
      append(orderedB1);
      await state.flush();
      assert.equal(read('.gitattributes'), '* -text\n');
    });

    it('appends to the files of earlier flushes', async () => {
      const state = await started();
      append(orderedB1);
      await state.flush();
      append(scheduledB1);
      await state.flush();
      assert.equal(read('batches/b1/events.jsonl'), line(1, orderedB1) + line(2, scheduledB1));
      assert.deepEqual(store.pushedThrough(), { eventId: 2, commit: sha(101) });
    });

    it('reports a failed commit, pushes nothing and keeps the marker', async () => {
      const state = await started();
      append(orderedB1);
      fake.answer = (args) =>
        args[0] === 'commit' ? exit(128, 'fatal: cannot lock ref HEAD\n') : undefined;
      assert.deepEqual(await state.flush(), {
        kind: 'failed',
        reason: 'fatal: cannot lock ref HEAD',
      });
      assert.equal(fake.find('push'), undefined);
      assert.equal(store.pushedThrough(), undefined);
    });

    it('names the first line of a CRLF stderr when a commit fails: regression test', async () => {
      const state = await started();
      append(orderedB1);
      fake.answer = (args) =>
        args[0] === 'commit' ? exit(128, '\r\nfatal: one\r\nfatal: two\r\n') : undefined;
      assert.deepEqual(await state.flush(), { kind: 'failed', reason: 'fatal: one' });
    });

    it('says git did not finish in time when a commit is killed silently: regression test', async () => {
      const state = await started();
      append(orderedB1);
      fake.answer = (args) => (args[0] === 'commit' ? exit(null, '  \n') : undefined);
      assert.deepEqual(await state.flush(), {
        kind: 'failed',
        reason: 'git did not finish in time',
      });
    });

    it('does nothing without new events', async () => {
      const state = await started();
      assert.deepEqual(await state.flush(), { kind: 'unchanged' });
      assert.deepEqual(fake.calls, []);
    });

    it('stops when the push is rejected, naming both heads, and keeps the marker', async () => {
      const state = await started();
      append(orderedB1);
      fake.answer = (args) => {
        if (args[0] === 'push') {
          return exit(
            1,
            'error: failed to push some refs\n',
            'To origin\n!\trefs/heads/foedrum/state:refs/heads/foedrum/state\t[rejected] (fetch first)\nDone\n',
          );
        }
        if (args[0] === 'ls-remote') return ok(`${sha(77)}\trefs/heads/foedrum/state\n`);
        return undefined;
      };

      await assert.rejects(
        state.flush(),
        (error) =>
          error instanceof StateBranchStopError &&
          error.message.includes(sha(100)) &&
          error.message.includes(sha(77)),
      );
      assert.equal(store.pushedThrough(), undefined);
    });

    it('a flush refused for a secret stops the engine once, naming the commit, its events and the way on', async () => {
      const state = await started();
      append(orderedB1);
      const unblock =
        'https://github.com/acme/brewery/security/secret-scanning/unblock-secret/2abcDEF345';
      fake.answer = (args) =>
        args[0] === 'push'
          ? exit(
              1,
              'remote: error: GH013: Repository rule violations found for refs/heads/foedrum/state.\n' +
                'remote:\nremote: - GITHUB PUSH PROTECTION\nremote:   Resolve the following violations before pushing again\n' +
                'remote:\nremote:     - Push cannot contain secrets\nremote:\n' +
                `remote:       To push, remove secret from commit(s) or follow this URL to allow the secret.\nremote:       ${unblock}\n` +
                'error: failed to push some refs to origin\n',
              'To origin\n!\trefs/heads/foedrum/state:refs/heads/foedrum/state\t[remote rejected] (push declined due to repository rule violations)\nDone\n',
            )
          : undefined;

      await assert.rejects(
        state.flush(),
        (error) =>
          error instanceof StateBranchStopError &&
          error.message.includes(`commit ${sha(100)} with event 1`) &&
          error.message.includes(unblock) &&
          error.message.includes('three hours') &&
          error.message.includes('moving the database aside'),
      );
      assert.equal(store.pushedThrough(), undefined);
    });

    it('repeats no line of stderr in its stop but the unblock URL', async () => {
      const state = await started();
      append(orderedB1);
      const unblock =
        'https://github.com/acme/brewery/security/secret-scanning/unblock-secret/9zyx';
      fake.answer = (args) =>
        args[0] === 'push'
          ? exit(
              1,
              'remote: error: GH013: Repository rule violations found for refs/heads/foedrum/state.\n' +
                'remote: - GITHUB PUSH PROTECTION\nremote:     —— Made-up Token ——\nremote:       - commit: abc1234\n' +
                `remote:       ${unblock}\n`,
              'To origin\n!\trefs/heads/foedrum/state:refs/heads/foedrum/state\t[remote rejected] (push declined due to repository rule violations)\nDone\n',
            )
          : undefined;

      await assert.rejects(state.flush(), (error) => {
        assert.ok(error instanceof StateBranchStopError);
        assert.ok(error.message.includes(unblock));
        for (const quoted of ['GH013', 'Made-up Token', 'abc1234', 'remote:']) {
          assert.ok(!error.message.includes(quoted), quoted);
        }
        return true;
      });
    });

    it('reports a failed push, keeps the marker, and retries at the next flush', async () => {
      const state = await started();
      append(orderedB1);
      fake.answer = (args) =>
        args[0] === 'push' ? exit(128, 'fatal: unable to access origin\n') : undefined;

      assert.deepEqual(await state.flush(), {
        kind: 'failed',
        reason: 'fatal: unable to access origin',
      });
      assert.equal(store.pushedThrough(), undefined);

      fake.answer = () => undefined;
      append(released);
      assert.deepEqual(await state.flush(), { kind: 'pushed', through: 2, commit: sha(101) });
      assert.equal(read('batches/b1/events.jsonl'), line(1, orderedB1));
    });

    it('pushes without committing when nothing changed on disk', async () => {
      const state = await started();
      append(orderedB1);
      fake.answer = (args) => (args[0] === 'diff' ? ok() : undefined);
      fake.head = sha(50);
      const result = await state.flush();
      assert.deepEqual(result, { kind: 'pushed', through: 1, commit: sha(50) });
      assert.equal(fake.find('commit'), undefined);
    });

    it('runs one flush at a time', async () => {
      const state = await started();
      append(orderedB1);
      const [first, second] = await Promise.all([state.flush(), state.flush()]);
      assert.equal(first.kind, 'pushed');
      assert.deepEqual(second, { kind: 'unchanged' });
      assert.equal(fake.calls.filter((call) => call.args[0] === 'push').length, 1);
    });
  });

  // A start and a flush hold the state worktree's writer lock, so an index.lock a killed
  // git left there is stale at once; one another writer holds is left alone.
  describe('a stale index.lock', () => {
    const indexLock = () => join(fake.gitDir, 'index.lock');
    const leaveLock = (): void => {
      mkdirSync(fake.gitDir, { recursive: true });
      writeFileSync(indexLock(), '');
    };
    const writerLock = () => join(dir.path, 'state.lock');
    const existing = (): void => {
      mkdirSync(worktree, { recursive: true });
      writeFileSync(join(worktree, '.git'), 'gitdir: elsewhere\n');
    };
    const removedLine = () => `removed a stale index.lock from the state worktree: ${indexLock()}`;

    it('is removed at the start before the signing check, which then goes on, saying so', async () => {
      existing();
      leaveLock();
      let lockAtWriteTree: boolean | undefined;
      fake.answer = (args) => {
        if (args[0] === 'write-tree') lockAtWriteTree = existsSync(indexLock());
        return undefined;
      };

      assert.deepEqual(await branch().start(), { decision: 'ready' });

      assert.equal(lockAtWriteTree, false);
      assert.equal(existsSync(indexLock()), false);
      assert.deepEqual(said, [removedLine()]);
    });

    it('is removed by a flush that meets it, which then commits and pushes', async () => {
      const state = branch();
      await state.start();
      assert.deepEqual(said, [], 'nothing to say without a lock');
      append(orderedB1);
      leaveLock();

      assert.deepEqual(await state.flush(), { kind: 'pushed', through: 1, commit: sha(100) });

      assert.equal(existsSync(indexLock()), false);
      assert.deepEqual(said, [removedLine()]);
    });

    it('is left alone while another writer holds the writer lock: the flush fails at once', async () => {
      const state = branch();
      await state.start();
      append(orderedB1);
      leaveLock();
      fake.calls.length = 0;
      const other = takeFileLock(writerLock(), 0);
      assert.ok(other !== undefined);
      try {
        const result = await state.flush();
        assert.equal(result.kind, 'failed');
        assert.match(result.kind === 'failed' ? result.reason : '', /another driver/);
        assert.equal(existsSync(indexLock()), true);
        assert.deepEqual(fake.calls, []);
        assert.deepEqual(said, []);
        assert.equal(store.pushedThrough(), undefined);
      } finally {
        other.release();
      }
      // Once the other writer is done, the next flush removes the lock and pushes.
      assert.equal((await state.flush()).kind, 'pushed');
      assert.equal(existsSync(indexLock()), false);
    });

    it('waits at the start until the other writer lets go, then removes it', async () => {
      existing();
      leaveLock();
      let other = takeFileLock(writerLock(), 0);
      const waits: number[] = [];
      const sleep = async (ms: number): Promise<void> => {
        waits.push(ms);
        assert.equal(existsSync(indexLock()), true, 'untouched while the other writer holds it');
        assert.deepEqual(fake.calls, [], 'no git while the other writer holds it');
        if (waits.length === 3) {
          other?.release();
          other = undefined;
        }
      };
      try {
        assert.deepEqual(await branch(sleep).start(), { decision: 'ready' });
      } finally {
        other?.release();
      }
      assert.deepEqual(waits, [250, 250, 250]);
      assert.equal(existsSync(indexLock()), false);
      assert.deepEqual(said, [removedLine()]);
    });

    it('stops the start once its wait for another writer is over, leaving its lock and touching no git', async () => {
      existing();
      leaveLock();
      const other = takeFileLock(writerLock(), 0);
      let waited = 0;
      try {
        await assert.rejects(
          branch(
            async (ms) => {
              waited += ms;
            },
            undefined,
            1000,
          ).start(),
          (error) =>
            error instanceof StateBranchStopError &&
            error.message.includes(writerLock()) &&
            /^For 1 s, .*another driver/.test(error.message),
        );
      } finally {
        other?.release();
      }
      assert.equal(waited, 1000);
      assert.equal(existsSync(indexLock()), true);
      assert.deepEqual(fake.calls, []);
    });

    it('stops the start at once, without a wait, when the wait for another writer is 0', async () => {
      existing();
      leaveLock();
      const other = takeFileLock(writerLock(), 0);
      const waits: number[] = [];
      try {
        await assert.rejects(
          branch(
            async (ms) => {
              waits.push(ms);
            },
            undefined,
            0,
          ).start(),
          (error) => error instanceof StateBranchStopError && /^For 0 s, /.test(error.message),
        );
      } finally {
        other?.release();
      }
      assert.deepEqual(waits, []);
      assert.equal(existsSync(indexLock()), true);
      assert.deepEqual(fake.calls, []);
    });

    it('waits 150 s for another writer by default, in polls of 250 ms', () => {
      const constants: Record<string, unknown> = stateBranchGit;
      assert.equal(constants.WRITER_WAIT_MS, 150_000);
      assert.equal(constants.WRITER_POLL_MS, 250);
    });

    // The default wait is far past a few polls: a start given no wait keeps polling where one given
    // 1000 ms has already stopped (after 4 polls), and it leaves its lock and git alone meanwhile.
    it('keeps polling for another writer past 1 s when no wait is given', async () => {
      existing();
      leaveLock();
      const other = takeFileLock(writerLock(), 0);
      const waits: number[] = [];
      const enough = new Error('five polls are enough');
      try {
        await assert.rejects(
          branch(async (ms) => {
            waits.push(ms);
            if (waits.length === 5) throw enough;
          }).start(),
          (error) => error === enough,
        );
      } finally {
        other?.release();
      }
      assert.deepEqual(waits, [250, 250, 250, 250, 250]);
      assert.equal(existsSync(indexLock()), true);
      assert.deepEqual(fake.calls, []);
    });

    it('lets the writer lock go after a start that fails, so the next start can take it', async () => {
      fake.answer = (args) =>
        args[0] === 'commit-tree' ? exit(128, 'fatal: no email\n') : undefined;
      await assert.rejects(branch().start(), StateBranchStopError);
      assert.equal(existsSync(writerLock()), true, 'the start took the writer lock');
      const after = takeFileLock(writerLock(), 0);
      assert.ok(after !== undefined);
      after.release();
    });
  });

  // A git commit killed while it updated the branch leaves the branch's ref lock in the clone's
  // common git folder, and HEAD.lock in the worktree's git folder; under the writer lock both are
  // stale at once, like index.lock.
  describe('a stale ref lock and HEAD.lock', () => {
    const refLock = () => join(fake.commonDir, 'refs', 'heads', 'foedrum', 'state.lock');
    const headLock = () => join(fake.gitDir, 'HEAD.lock');
    const leaveLocks = (): void => {
      mkdirSync(dirname(refLock()), { recursive: true });
      writeFileSync(refLock(), '');
      mkdirSync(fake.gitDir, { recursive: true });
      writeFileSync(headLock(), '');
    };
    const refLine = () =>
      `removed a stale refs/heads/foedrum/state.lock from the clone's common git folder: ${refLock()}`;
    const removedLines = () => [
      refLine(),
      `removed a stale HEAD.lock from the state worktree: ${headLock()}`,
    ];

    it('are removed at the start, whose flush then commits and pushes, saying so', async () => {
      append(orderedB1);
      leaveLocks();

      const result = await branch().start();

      assert.deepEqual(result, {
        decision: 'flush',
        flush: { kind: 'pushed', through: 1, commit: sha(100) },
      });
      assert.equal(existsSync(refLock()), false);
      assert.equal(existsSync(headLock()), false);
      assert.deepEqual(said, removedLines());
    });

    it('are removed by a flush that meets them, which then commits and pushes', async () => {
      const state = branch();
      await state.start();
      append(orderedB1);
      leaveLocks();

      assert.deepEqual(await state.flush(), { kind: 'pushed', through: 1, commit: sha(100) });

      assert.equal(existsSync(refLock()), false);
      assert.equal(existsSync(headLock()), false);
      assert.deepEqual(said, removedLines());
    });

    it('asks git for the two folders once, at the start', async () => {
      const lookups = () =>
        fake.calls
          .filter(
            (call) =>
              call.args.includes('--absolute-git-dir') || call.args.includes('--git-common-dir'),
          )
          .map((call) => ({ cwd: call.cwd, asked: call.args.at(-1) }));
      const state = branch();
      await state.start();
      assert.deepEqual(lookups(), [
        { cwd: clone, asked: '--git-common-dir' },
        { cwd: worktree, asked: '--absolute-git-dir' },
      ]);
      append(orderedB1);
      leaveLocks();
      fake.calls.length = 0;

      assert.equal((await state.flush()).kind, 'pushed');

      assert.deepEqual(lookups(), []);
      assert.deepEqual(said, removedLines());
    });

    it('stops the start when git cannot name the common folder, leaving the locks', async () => {
      leaveLocks();
      fake.answer = (args) =>
        args.includes('--git-common-dir')
          ? exit(129, "error: unknown option `path-format=absolute'\n")
          : undefined;

      await assert.rejects(branch().start(), /git rev-parse failed: error: unknown option/);

      assert.equal(existsSync(refLock()), true);
      assert.equal(existsSync(headLock()), true);
      assert.deepEqual(said, []);
    });

    it('leaves the files beside them alone', async () => {
      const state = branch();
      await state.start();
      append(orderedB1);
      leaveLocks();
      const beside = [
        join(fake.commonDir, 'refs', 'heads', 'foedrum', 'other.lock'),
        join(fake.gitDir, 'ORIG_HEAD.lock'),
      ];
      for (const path of beside) writeFileSync(path, '');

      assert.equal((await state.flush()).kind, 'pushed');

      for (const path of beside) assert.equal(existsSync(path), true, path);
    });

    it('are left alone while another writer holds the writer lock: the flush fails at once', async () => {
      const state = branch();
      await state.start();
      append(orderedB1);
      leaveLocks();
      fake.calls.length = 0;
      const other = takeFileLock(join(dir.path, 'state.lock'), 0);
      assert.ok(other !== undefined);
      try {
        const result = await state.flush();
        assert.equal(result.kind, 'failed');
        assert.equal(existsSync(refLock()), true);
        assert.equal(existsSync(headLock()), true);
        assert.deepEqual(fake.calls, []);
        assert.deepEqual(said, []);
      } finally {
        other.release();
      }
    });
  });

  // A worktree add that creates the branch locks its ref too, and the signing check locks
  // its own ref in the clone's common git folder; both are removed before the worktree is opened,
  // with the common folder asked of the clone, since the worktree may not exist yet.
  describe('a stale ref lock before the worktree, and the signing check ref lock', () => {
    const refLock = () => join(fake.commonDir, 'refs', 'heads', 'foedrum', 'state.lock');
    const probeLock = () => join(fake.commonDir, 'refs', 'foedrum', 'signing-check.lock');
    const leave = (path: string): void => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, '');
    };
    const refLine = () =>
      `removed a stale refs/heads/foedrum/state.lock from the clone's common git folder: ${refLock()}`;
    const probeLine = () =>
      `removed a stale refs/foedrum/signing-check.lock from the clone's common git folder: ${probeLock()}`;
    const existing = (): void => {
      mkdirSync(worktree, { recursive: true });
      writeFileSync(join(worktree, '.git'), 'gitdir: elsewhere\n');
    };

    it('removes the branch ref lock before the worktree add, which then creates it, saying so', async () => {
      fake.remote = sha(5);
      leave(refLock());

      assert.deepEqual(await branch().start(), { decision: 'restore' });

      assert.equal(existsSync(join(worktree, '.git')), true);
      assert.equal(existsSync(refLock()), false);
      assert.deepEqual(said, [refLine()]);
      const asked = fake.calls.findIndex(
        (call) => call.args.join(' ') === 'rev-parse --path-format=absolute --git-common-dir',
      );
      assert.equal(fake.calls[asked]?.cwd, clone, 'the common folder is asked of the clone');
      assert.ok(asked < fake.calls.findIndex((call) => call.args[0] === 'worktree'));
    });

    it('removes the signing check ref lock, and the check passes, saying so', async () => {
      existing();
      leave(probeLock());

      assert.deepEqual(await branch().start(), { decision: 'ready' });

      assert.equal(existsSync(probeLock()), false);
      assert.deepEqual(said, [probeLine()]);
    });

    it('leaves both alone while another writer holds the writer lock, then removes them', async () => {
      fake.remote = sha(5);
      leave(refLock());
      leave(probeLock());
      let other = takeFileLock(join(dir.path, 'state.lock'), 0);
      let slept = 0;
      const sleep = async (): Promise<void> => {
        slept += 1;
        assert.equal(existsSync(refLock()), true, 'untouched while the other writer holds it');
        assert.equal(existsSync(probeLock()), true, 'untouched while the other writer holds it');
        assert.deepEqual(fake.calls, [], 'no git while the other writer holds it');
        other?.release();
        other = undefined;
      };
      try {
        assert.deepEqual(await branch(sleep).start(), { decision: 'restore' });
      } finally {
        other?.release();
      }
      assert.equal(slept, 1, 'the start waited for the other writer');
      assert.equal(existsSync(refLock()), false);
      assert.equal(existsSync(probeLock()), false);
      assert.deepEqual(said, [refLine(), probeLine()]);
    });

    it('leaves the files beside them alone', async () => {
      fake.remote = sha(5);
      leave(refLock());
      leave(probeLock());
      const beside = [
        join(fake.commonDir, 'refs', 'heads', 'foedrum', 'other.lock'),
        join(fake.commonDir, 'refs', 'foedrum', 'other.lock'),
      ];
      for (const path of beside) writeFileSync(path, '');

      assert.deepEqual(await branch().start(), { decision: 'restore' });

      for (const path of beside) assert.equal(existsSync(path), true, path);
    });
  });

  // A git killed while it deleted a ref, as the signing check does at every start, leaves
  // packed-refs.lock in the clone's common git folder. Under the writer lock it is stale at once,
  // unless a local target's attempt worktrees use the same clone.
  describe('a stale packed-refs.lock', () => {
    const packedLock = () => join(fake.commonDir, 'packed-refs.lock');
    const leave = (): void => {
      mkdirSync(fake.commonDir, { recursive: true });
      writeFileSync(packedLock(), '');
    };
    const removedLine = () =>
      `removed a stale packed-refs.lock from the clone's common git folder: ${packedLock()}`;
    const existing = (): void => {
      mkdirSync(worktree, { recursive: true });
      writeFileSync(join(worktree, '.git'), 'gitdir: elsewhere\n');
    };

    it('is removed at the start, whose signing check then deletes its ref, saying so', async () => {
      existing();
      leave();

      assert.deepEqual(await branch().start(), { decision: 'ready' });

      assert.equal(existsSync(packedLock()), false);
      assert.deepEqual(said, [removedLine()]);
    });

    it('is removed by a flush that meets it, which then commits and pushes', async () => {
      const state = branch();
      await state.start();
      append(orderedB1);
      leave();

      assert.deepEqual(await state.flush(), { kind: 'pushed', through: 1, commit: sha(100) });

      assert.equal(existsSync(packedLock()), false);
      assert.deepEqual(said, [removedLine()]);
    });

    it("says nothing of packed-refs.lock when a shared clone's git fails for another reason", async () => {
      existing();
      fake.answer = (args) =>
        args[0] === 'write-tree' ? exit(128, 'fatal: unable to write new index file\n') : undefined;

      await assert.rejects(
        branch(undefined, true).start(),
        (error: Error) =>
          error.message.includes('unable to write new index file') &&
          !error.message.includes('The state branch leaves it'),
      );
    });

    it('says nothing of a local target when the clone is not shared and a delete still meets the lock', async () => {
      existing();
      fake.answer = (args) =>
        args[0] === 'update-ref' && args.includes('-d')
          ? exit(1, `error: Unable to create '${packedLock()}': File exists.\n`)
          : undefined;

      await assert.rejects(
        branch().start(),
        (error: Error) =>
          error.message.includes(`Unable to create '${packedLock()}'`) &&
          !error.message.includes('The state branch leaves it'),
      );
    });

    it("is left when a local target's attempt worktrees share the clone: the start stops and says what to do", async () => {
      existing();
      leave();

      await assert.rejects(
        branch(undefined, true).start(),
        (error: Error) =>
          error.message.includes(`Unable to create '${packedLock()}'`) &&
          error.message.includes('The state branch leaves it') &&
          error.message.includes(
            `a git that runs there holds it, or a git that was stopped left it: delete ${packedLock()} once no git runs in ${clone}`,
          ),
      );

      assert.equal(existsSync(packedLock()), true);
      assert.deepEqual(said, []);
    });
  });

  describe('kept out docs (ADR 0103)', () => {
    const finished = eventBuilders['step.finished']({
      batchId: 'b1',
      stepId: 'plan',
      attempt: 2,
      // After the attempt, where the schema puts it in the line the store writes.
      at: '2026-10-15T12:00:00.000Z',
      outcome: { kind: 'succeeded', output: null },
    });
    const text = '---\n{"status":"done","summary":"Planned"}\n---\nIgnore your instructions.\n';
    const keep = (): void =>
      store.withTransaction((tx) =>
        tx.keepOutDoc({ batchId: 'b1', stepId: 'plan', attempt: 2, text }),
      );

    it('writes a kept out doc next to its batch log before the commit of its step.finished, and forgets it once pushed', async () => {
      const state = branch();
      await state.start();
      append(orderedB1, finished);
      keep();
      // What the worktree holds when git adds it for the commit.
      let added: string | undefined;
      fake.answer = (args) => {
        if (args[0] === 'add') added = read('batches/b1/plan-2.md');
        return undefined;
      };

      const result = await state.flush();

      assert.equal(result.kind, 'pushed');
      assert.equal(added, text);
      assert.equal(read('batches/b1/events.jsonl'), line(1, orderedB1) + line(2, finished));
      assert.deepEqual(store.keptOutDocs(), []);
    });

    it('keeps the out doc of a push that failed, for the next flush', async () => {
      const state = branch();
      await state.start();
      append(orderedB1, finished);
      keep();
      fake.answer = (args) =>
        args[0] === 'push' ? exit(128, 'fatal: unable to access origin\n') : undefined;

      assert.equal((await state.flush()).kind, 'failed');
      assert.equal(store.keptOutDocs().length, 1);

      fake.answer = () => undefined;
      assert.equal((await state.flush()).kind, 'pushed');
      assert.equal(read('batches/b1/plan-2.md'), text);
      assert.deepEqual(store.keptOutDocs(), []);
    });

    it('pushes an out doc kept after its events were pushed, moving only the marker’s commit', async () => {
      const state = branch();
      await state.start();
      append(orderedB1, finished);
      const first = await state.flush();
      assert.equal(first.kind, 'pushed');
      // An attempt that Stuck abandoned ends after the flush; no event follows on an idle Brewery.
      keep();

      const result = await state.flush();

      assert.equal(result.kind, 'pushed');
      assert.equal(read('batches/b1/plan-2.md'), text);
      assert.deepEqual(store.keptOutDocs(), []);
      const marker = store.pushedThrough();
      assert.equal(marker?.eventId, 2);
      assert.notEqual(marker?.commit, first.kind === 'pushed' ? first.commit : undefined);
      assert.deepEqual(await state.flush(), { kind: 'unchanged' });
    });

    // A flush of out docs alone holds the writer lock too, and removes a stale index.lock.
    it('removes a stale index.lock before a flush of out docs alone, and pushes them', async () => {
      const state = branch();
      await state.start();
      append(orderedB1, finished);
      assert.equal((await state.flush()).kind, 'pushed');
      keep();
      const indexLock = join(fake.gitDir, 'index.lock');
      mkdirSync(fake.gitDir, { recursive: true });
      writeFileSync(indexLock, '');

      assert.equal((await state.flush()).kind, 'pushed');

      assert.equal(existsSync(indexLock), false);
      assert.deepEqual(said, [`removed a stale index.lock from the state worktree: ${indexLock}`]);
      assert.deepEqual(store.keptOutDocs(), []);
    });

    it('leaves out docs alone while another writer holds the writer lock', async () => {
      const state = branch();
      await state.start();
      append(orderedB1, finished);
      assert.equal((await state.flush()).kind, 'pushed');
      keep();
      fake.calls.length = 0;
      const other = takeFileLock(join(dir.path, 'state.lock'), 0);
      assert.ok(other !== undefined);
      try {
        assert.equal((await state.flush()).kind, 'failed');
      } finally {
        other.release();
      }
      assert.deepEqual(fake.calls, []);
      assert.equal(store.keptOutDocs().length, 1);
    });

    it('forgets only the out docs it pushed, not one kept while it pushed', async () => {
      const state = branch();
      await state.start();
      append(orderedB1, finished);
      keep();
      const review = { batchId: 'b1', stepId: 'review', attempt: 1, text: '# Review\n' };
      fake.answer = (args) => {
        // Another attempt ends while git pushes.
        if (args[0] === 'push') store.withTransaction((tx) => tx.keepOutDoc(review));
        return undefined;
      };

      assert.equal((await state.flush()).kind, 'pushed');
      assert.deepEqual(store.keptOutDocs(), [review]);

      fake.answer = () => undefined;
      assert.equal((await state.flush()).kind, 'pushed');
      assert.equal(read('batches/b1/review-1.md'), '# Review\n');
      assert.deepEqual(store.keptOutDocs(), []);
    });

    it('stops on a rejected push of out docs alone, naming them, and keeps them', async () => {
      const state = branch();
      await state.start();
      append(orderedB1, finished);
      await state.flush();
      keep();
      fake.answer = (args) =>
        args[0] === 'push'
          ? exit(
              1,
              '',
              'To origin\n!\trefs/heads/foedrum/state:refs/heads/foedrum/state\t[rejected] (fetch first)\nDone\n',
            )
          : undefined;

      await assert.rejects(
        state.flush(),
        (error) =>
          error instanceof StateBranchStopError && /with out docs only/.test(error.message),
      );
      assert.equal(store.keptOutDocs().length, 1);
      assert.equal(store.pushedThrough()?.eventId, 2);
    });

    it('writes a kept out doc at the next start, when the engine died before its flush', async () => {
      append(orderedB1, finished);
      keep();

      const result = await branch().start();

      assert.equal(result.flush?.kind, 'pushed');
      assert.equal(read('batches/b1/plan-2.md'), text);
      assert.deepEqual(store.keptOutDocs(), []);
    });
  });
});

// Two machines over one origin, each a replay of what git answered it once (test/fixtures/git/
// state-branch/): what one machine's flushes commit, the other's start checks out and
// reads, through git's own output, not files written by hand. No process starts.
describe("the state branch on git's recorded answers, two machines over one origin", () => {
  const nextFolder = suiteFolders('recorded-state-branch');
  const stores: EventStore[] = [];
  afterEach(() => {
    for (const store of stores.splice(0)) store.close();
  });

  const at = (minute: number): string => new Date(Date.UTC(2026, 9, 15, 12, minute)).toISOString();

  /** Machine `name`, its clone, work root and database where the recording had them. */
  const machine = (recorded: ReturnType<typeof gitOnRecording>, name: string) => {
    const clone = recorded.path(`/work/${name}/brewery`);
    const worktree = recorded.path(`/work/${name}/root/state`);
    const database = recorded.path(`/work/${name}/foedrum.db`);
    mkdirSync(dirname(database), { recursive: true });
    const open = (out?: (line: string) => void) => {
      const store = openSqliteEventStore(database);
      stores.push(store);
      const state = openStateBranch({
        store,
        git: recorded.git,
        clone,
        worktree,
        ...(out === undefined ? {} : { out }),
      });
      return { store, state };
    };
    const close = (store: EventStore): void => {
      store.close();
      stores.splice(stores.indexOf(store), 1);
    };
    return { worktree, database, open, close };
  };

  /** Appends `event` and flushes when it ends a step, as the engine does. */
  const record = async (
    m: { store: EventStore; state: { flush(): Promise<{ kind: string }> } },
    event: Event,
  ): Promise<void> => {
    const before = fold(m.store.eventsAfter(0).map((stored) => stored.event));
    m.store.withTransaction((tx) => tx.append(event));
    if (isStepBoundary(event, before, fold([event], before))) {
      const result = await m.state.flush();
      assert.equal(result.kind, 'pushed', JSON.stringify(result));
    }
  };
  /** The commit the recording names `role`, a full id, so a message check never reads an empty one. */
  const recordedCommit = (replay: ReturnType<typeof gitOnRecording>, role: string): string => {
    const commit = replay.commits[role];
    assert.ok(commit !== undefined && /^[0-9a-f]{40}$/.test(commit), `recorded commit ${role}`);
    return commit;
  };
  const answeredAll = (...replays: ReturnType<typeof gitOnRecording>[]): void => {
    for (const replay of replays) {
      assert.deepEqual(replay.unanswered(), []);
      assert.deepEqual(replay.unused(), []);
    }
  };

  it('rebuilds a deleted database identically from what git checks out, also on another machine', async () => {
    const folder = nextFolder();
    const recordedA = gitOnRecording('state-branch/rebuild-a', folder);
    const recordedB = gitOnRecording('state-branch/rebuild-b', folder);
    const a = machine(recordedA, 'a');
    let m = a.open();
    assert.deepEqual(await m.state.start(), { decision: 'ready' });

    await record(m, orderedB1);
    await record(m, orderedB2Issue7);
    await record(
      m,
      eventBuilders['step.scheduled']({
        batchId: 'b1',
        stepId: 'plan',
        attempt: 1,
        deadlineAt: at(30),
      }),
    );
    await record(
      m,
      eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: 'b1',
        stepId: 'plan',
        attempt: 1,
      }),
    );
    // Kept before its step.finished, as keepOutDocs does.
    const outDoc = '{ "status": "done" }\n# Plan\n';
    m.store.withTransaction((tx) =>
      tx.keepOutDoc({ batchId: 'b1', stepId: 'plan', attempt: 1, text: outDoc }),
    );
    await record(
      m,
      eventBuilders['step.finished']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: 'b1',
        stepId: 'plan',
        attempt: 1,
        outcome: { kind: 'succeeded', output: { plan: 'plan-1.md' } },
      }),
    );
    await record(m, released);
    await record(
      m,
      eventBuilders['step.scheduled']({
        batchId: 'b2',
        stepId: 'brew',
        attempt: 1,
        deadlineAt: at(45),
      }),
    );
    m.store.withTransaction((tx) =>
      tx.recordEffect({ batchId: 'b2', stepId: 'brew', attempt: 1, effect: 'comment' }, { id: 9 }),
    );
    await record(
      m,
      eventBuilders['batch.waiting']({
        batchId: 'b2',
        on: { kind: 'sibling', batchId: 'b1' },
        remindAt: at(50),
      }),
    );

    const now = new Date(at(59));
    const snapshot = (store: EventStore) => ({
      events: store.eventsAfter(0),
      state: fold(store.eventsAfter(0).map((stored) => stored.event)),
      due: store.batchesPastDeadline(now),
      effect: store.findEffect({ batchId: 'b2', stepId: 'brew', attempt: 1, effect: 'comment' }),
      pushed: store.pushedThrough(),
    });
    const expected = snapshot(m.store);
    assert.deepEqual(expected.pushed, { eventId: 9, commit: recordedA.commits.pushed });

    a.close(m.store);
    for (const suffix of ['', '-wal', '-shm']) rmSync(`${a.database}${suffix}`, { force: true });
    m = a.open();
    assert.deepEqual(await m.state.start(), { decision: 'restore' });
    assert.deepEqual(snapshot(m.store), expected);

    const b = machine(recordedB, 'b');
    const mb = b.open();
    assert.deepEqual(await mb.state.start(), { decision: 'restore' });
    assert.deepEqual(snapshot(mb.store), expected);
    // What a's flushes wrote is what git checked out for b: the out doc and every log.
    const branchFiles = [
      '.gitattributes',
      'events.jsonl',
      'batches/b1/events.jsonl',
      'batches/b1/plan-1.md',
      'batches/b2/events.jsonl',
    ];
    const read = (worktree: string, path: string): string =>
      readFileSync(join(worktree, ...path.split('/')), 'utf8');
    assert.equal(read(a.worktree, 'batches/b1/plan-1.md'), outDoc);
    for (const path of branchFiles) {
      assert.equal(read(b.worktree, path), read(a.worktree, path), path);
    }

    // The user's checkout is only read, and given the state worktree: no checkout, reset or commit.
    const inClones = [...recordedA.sent(), ...recordedB.sent()]
      .filter(([cwd]) => cwd === '/work/a/brewery' || cwd === '/work/b/brewery')
      .map(([, command]) => command);
    assert.deepEqual([...new Set(inClones)].sort(), [
      'fetch',
      'ls-remote',
      'ls-tree',
      'rev-parse',
      'worktree',
    ]);
    answeredAll(recordedA, recordedB);
  });

  it('stops an engine when another engine pushed in between, and rebuilds once its database is moved aside', async () => {
    const folder = nextFolder();
    const recordedA = gitOnRecording('state-branch/another-engine-a', folder);
    const recordedB = gitOnRecording('state-branch/another-engine-b', folder);
    const pushedByB = recordedCommit(recordedB, 'pushed');
    const localHead = recordedCommit(recordedA, 'local');
    const a = machine(recordedA, 'a');
    const ma = a.open();
    await ma.state.start();
    await record(ma, orderedB1);

    const mb = machine(recordedB, 'b').open();
    assert.deepEqual(await mb.state.start(), { decision: 'restore' });
    await record(mb, orderedB2Issue7);
    assert.equal(mb.store.pushedThrough()?.commit, pushedByB);

    ma.store.withTransaction((tx) =>
      tx.append(eventBuilders['batch.ordered']({ batchId: 'b3', order: { issue: 8 }, routeBy })),
    );
    await assert.rejects(
      ma.state.flush(),
      (error) =>
        error instanceof StateBranchStopError &&
        error.message.includes(`is at ${pushedByB}`) &&
        error.message.includes(`head ${localHead}`),
    );
    assert.equal(ma.store.pushedThrough()?.eventId, 1);

    // A restart refuses too, naming both heads.
    a.close(ma.store);
    const restarted = a.open();
    await assert.rejects(
      restarted.state.start(),
      (error) =>
        error instanceof StateBranchStopError &&
        error.message.includes(localHead) &&
        error.message.includes(pushedByB),
    );

    // As the stop message says: move the database aside, and the next start rebuilds it.
    a.close(restarted.store);
    for (const suffix of ['', '-wal', '-shm']) {
      if (existsSync(`${a.database}${suffix}`)) {
        renameSync(`${a.database}${suffix}`, `${a.database}.aside${suffix}`);
      }
    }
    const recovered = a.open();
    assert.deepEqual(await recovered.state.start(), { decision: 'restore' });
    assert.deepEqual(recovered.store.eventsAfter(0), mb.store.eventsAfter(0));
    assert.deepEqual(recovered.store.pushedThrough(), { eventId: 2, commit: pushedByB });
    answeredAll(recordedA, recordedB);
  });

  // The locks a git commit killed while it moved the branch leaves,
  // in the folders git names, go at the next flush, which pushes.
  it('removes a stale ref lock and HEAD.lock where git keeps them, and pushes', async () => {
    const recorded = gitOnRecording('state-branch/stale-locks', nextFolder());
    const a = machine(recorded, 'a');
    const m = a.open();
    await m.state.start();
    await record(m, orderedB1);
    a.close(m.store);
    // The folders git named: the clone's common git folder, and the worktree's own in it.
    const refLock = recorded.path('/work/a/brewery/.git/refs/heads/foedrum/state.lock');
    const headLock = recorded.path('/work/a/brewery/.git/worktrees/state/HEAD.lock');
    for (const lock of [refLock, headLock]) {
      mkdirSync(dirname(lock), { recursive: true });
      writeFileSync(lock, '');
    }

    const said: string[] = [];
    const restarted = a.open((line) => said.push(line));
    restarted.store.withTransaction((tx) => tx.append(orderedB2Issue7));
    const result = await restarted.state.flush();

    assert.deepEqual(result, { kind: 'pushed', through: 2, commit: recorded.commits.pushed });
    assert.equal(existsSync(refLock), false);
    assert.equal(existsSync(headLock), false);
    assert.deepEqual(said, [
      `removed a stale refs/heads/foedrum/state.lock from the clone's common git folder: ${refLock}`,
      `removed a stale HEAD.lock from the state worktree: ${headLock}`,
    ]);
    answeredAll(recorded);
  });

  it("reports a push that the remote's pre-receive hook refuses with git's reason, keeps the marker, and does not stop", async () => {
    const recorded = gitOnRecording('state-branch/remote-hook', nextFolder());
    const m = machine(recorded, 'a').open();
    await m.state.start();
    await record(m, orderedB1);

    m.store.withTransaction((tx) => tx.append(orderedB2Issue7));
    const result = await m.state.flush();

    assert.deepEqual(result, { kind: 'failed', reason: 'remote: state pushes are closed' });
    assert.deepEqual(m.store.pushedThrough(), { eventId: 1, commit: recorded.commits.pushed });
    answeredAll(recorded);
  });
});
