// Committing the Lab tech's proof to the proof branch (ADR 1879): its files land in the batch's
// folder, only that branch is pushed, and a file outside its folder, too big, or a text that looks
// like a secret stops the write. Played on a fake git that records every call and a folder in the
// checkout: no git starts.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { MAX_PROOF_FILE_BYTES, type ProofFile, writeProof } from '../../src/engine/proof.ts';
import type { Git } from '../../src/workspace/git.ts';
import { type Answer, failed, fakeGit } from '../helpers/attempt-worktrees.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

// Built at run time, so no scanner takes this file for one that holds a token.
const token = ['ghp', 'A1b2'.repeat(9)].join('_');

/** Every byte value, so a text decoding of the file would change it. */
const allBytes = Uint8Array.from({ length: 256 }, (_, at) => at);
const png: ProofFile = { file: 'shots/1-after.png', bytes: allBytes };
const video: ProofFile = {
  file: 'walkthrough.webm',
  bytes: Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3]),
};
const text: ProofFile = {
  file: 'out/1-after.txt',
  bytes: new TextEncoder().encode('{"ok":true}\n'),
};

describe('writing the proof of a step to the proof branch (ADR 1879)', () => {
  let folder: TempDir;
  let worktree: string;
  let count = 0;
  before(() => {
    folder = makeTempDir('proof-write');
  });
  after(() => folder.remove());
  beforeEach(() => {
    count += 1;
    worktree = join(folder.path, `worktree-${count}`);
    mkdirSync(worktree, { recursive: true });
  });

  const write = (
    files: readonly ProofFile[],
    answer?: Answer,
    ids: { batchId?: string; stepId?: string } = {},
    git?: Git,
  ) => {
    const fake = fakeGit(answer);
    const options = {
      git: git ?? fake.git,
      clone: join(folder.path, 'clone'),
      worktree,
      batchId: ids.batchId ?? 'web-7',
      stepId: ids.stepId ?? 'verify',
      files,
    };
    return { fake, result: writeProof(options) };
  };
  const onDisk = (path: string): Buffer => readFileSync(join(worktree, ...path.split('/')));
  const subcommands = (calls: readonly string[][]): string[] =>
    calls.map(([, ...args]) => args[0] ?? '');
  const pushes = (calls: readonly string[][]) =>
    calls.filter(([, subcommand]) => subcommand === 'push');

  it('writes each file under the batch’s folder with the bytes it was given, and says where', async () => {
    const { result } = write([png, video, text]);
    assert.deepEqual(await result, {
      kind: 'pushed',
      paths: [
        'web-7/verify/shots/1-after.png',
        'web-7/verify/walkthrough.webm',
        'web-7/verify/out/1-after.txt',
      ],
    });
    assert.deepEqual(onDisk('web-7/verify/shots/1-after.png'), Buffer.from(allBytes));
    assert.deepEqual(onDisk('web-7/verify/walkthrough.webm'), Buffer.from(video.bytes));
    assert.equal(onDisk('web-7/verify/out/1-after.txt').toString(), '{"ok":true}\n');
  });

  it('has the files on disk when git commits them, and commits before it pushes', async () => {
    let atCommit: boolean | undefined;
    const answer: Answer = (_cwd, args) => {
      if (args[0] === 'commit') {
        atCommit = existsSync(join(worktree, 'web-7', 'verify', 'shots', '1-after.png'));
      }
      return undefined;
    };
    const { fake, result } = write([png], answer);
    await result;
    assert.equal(atCommit, true);
    const steps = subcommands(fake.calls);
    assert.ok(steps.includes('commit') && steps.includes('push'), steps.join(' '));
    assert.ok(steps.indexOf('commit') < steps.indexOf('push'), steps.join(' '));
  });

  it('names the batch in its commit message', async () => {
    const { fake, result } = write([png]);
    await result;
    const commit = fake.calls.find(([, subcommand]) => subcommand === 'commit');
    assert.ok(commit?.join(' ').includes('web-7'), commit?.join(' '));
  });

  it('pushes the proof branch and nothing else, with no force', async () => {
    const { fake, result } = write([png]);
    await result;
    const sent = pushes(fake.calls);
    assert.ok(sent.length > 0, 'nothing was pushed');
    for (const [, , ...args] of sent) {
      assert.ok(
        !args.some((arg) => ['--force', '-f', '--mirror', '--all', '--tags'].includes(arg)),
        args.join(' '),
      );
      const refs = args.filter((arg) => !arg.startsWith('-') && arg !== 'origin');
      assert.ok(refs.length > 0, args.join(' '));
      for (const ref of refs)
        assert.match(ref.split(':').at(-1) ?? '', /(?:^|\/)foedrum\/proof$/, ref);
    }
  });

  it('refuses a file outside the step’s folder, naming it, and writes and pushes nothing', async () => {
    const outside: ProofFile = { file: '../escape.png', bytes: allBytes };
    const { fake, result } = write([png, outside]);
    const written = await result;
    assert.equal(written.kind, 'refused');
    assert.ok(
      written.kind === 'refused' && written.reason.includes('../escape.png'),
      JSON.stringify(written),
    );
    assert.equal(existsSync(join(dirname(worktree), 'escape.png')), false);
    assert.equal(existsSync(join(worktree, 'web-7', 'verify', 'shots', '1-after.png')), false);
    assert.deepEqual(pushes(fake.calls), []);
  });

  it('refuses an absolute path and a drive path the same way', async () => {
    for (const file of ['/etc/passwd', 'C:\\Windows\\x.png']) {
      const { fake, result } = write([{ file, bytes: allBytes }]);
      assert.equal((await result).kind, 'refused', file);
      assert.deepEqual(pushes(fake.calls), [], file);
    }
  });

  it('takes a file of exactly the size limit, and refuses one a byte past it, writing nothing', async () => {
    const atLimit: ProofFile = {
      file: 'walkthrough.webm',
      bytes: new Uint8Array(MAX_PROOF_FILE_BYTES),
    };
    assert.equal((await write([atLimit]).result).kind, 'pushed');
    const over: ProofFile = { file: 'big.webm', bytes: new Uint8Array(MAX_PROOF_FILE_BYTES + 1) };
    const { fake, result } = write([png, over], undefined, { batchId: 'web-8' });
    const written = await result;
    assert.equal(written.kind, 'refused');
    assert.ok(
      written.kind === 'refused' && written.reason.includes('big.webm'),
      JSON.stringify(written),
    );
    assert.equal(existsSync(join(worktree, 'web-8')), false);
    assert.deepEqual(pushes(fake.calls), []);
  });

  it('refuses a text file that looks like a secret, without quoting it, and writes nothing', async () => {
    const leaky: ProofFile = {
      file: 'out/1-after.txt',
      bytes: new TextEncoder().encode(`$ env\nGH=${token}\n`),
    };
    const { fake, result } = write([png, leaky]);
    const written = await result;
    assert.equal(written.kind, 'refused');
    assert.ok(written.kind === 'refused' && written.reason.includes('out/1-after.txt'));
    assert.doesNotMatch(JSON.stringify(written), /ghp|A1b2/);
    assert.equal(existsSync(join(worktree, 'web-7')), false);
    assert.deepEqual(pushes(fake.calls), []);
  });

  it('refuses a file whose name looks like a secret, binary or not, without quoting it', async () => {
    for (const file of [`out/${token}-after.txt`, `shots/${token}.png`]) {
      const { fake, result } = write([png, { file, bytes: allBytes }]);
      const written = await result;
      assert.equal(written.kind, 'refused', file);
      assert.match(JSON.stringify(written), /file name/, file);
      assert.doesNotMatch(JSON.stringify(written), /ghp|A1b2/, file);
      assert.equal(existsSync(join(worktree, 'web-7')), false, file);
      assert.deepEqual(pushes(fake.calls), [], file);
    }
  });

  it('takes a screenshot and a video as they are: binary files are not read as text', async () => {
    const withToken = (file: string): ProofFile => ({
      file,
      bytes: new TextEncoder().encode(`\u0089PNG ${token}`),
    });
    const { result } = write([withToken('shots/1.png'), withToken('walkthrough.webm')]);
    assert.equal((await result).kind, 'pushed');
  });

  it('says a push the remote refused as a failure with its reason, and does not throw', async () => {
    const answer: Answer = (_cwd, args) =>
      args[0] === 'push' ? failed('! [rejected] HEAD -> foedrum/proof (fetch first)\n') : undefined;
    const { result } = write([png], answer);
    const written = await result;
    assert.equal(written.kind, 'failed');
    assert.ok(
      written.kind === 'failed' && written.reason.includes('rejected'),
      JSON.stringify(written),
    );
  });

  it('replaces a step’s folder at its next write, and leaves the other steps and batches alone', async () => {
    await write([png, video]).result;
    await write([png], undefined, { stepId: 'other' }).result;
    await write([png], undefined, { batchId: 'web-8' }).result;
    const newer = new Uint8Array([7, 7, 7]);
    await write([{ file: 'shots/1-after.png', bytes: newer }]).result;
    assert.deepEqual(onDisk('web-7/verify/shots/1-after.png'), Buffer.from(newer));
    assert.equal(existsSync(join(worktree, 'web-7', 'verify', 'walkthrough.webm')), false);
    assert.deepEqual(onDisk('web-7/other/shots/1-after.png'), Buffer.from(allBytes));
    assert.deepEqual(onDisk('web-8/verify/shots/1-after.png'), Buffer.from(allBytes));
  });

  it('keeps two writes at once apart: one commits and pushes before the other starts', async () => {
    const fake = fakeGit();
    // Every call yields, so a write that did not wait for the other would interleave.
    const slow: Git = async (cwd, args, options) => {
      await new Promise((resolve) => setImmediate(resolve));
      return fake.git(cwd, args, options);
    };
    const results = await Promise.all([
      write([png], undefined, { batchId: 'web-7' }, slow).result,
      write([video], undefined, { batchId: 'web-8' }, slow).result,
    ]);
    assert.deepEqual(
      results.map(({ kind }) => kind),
      ['pushed', 'pushed'],
    );
    const steps = subcommands(fake.calls).filter((name) => name === 'commit' || name === 'push');
    assert.deepEqual(steps, ['commit', 'push', 'commit', 'push']);
    // The first commit holds the first write's files only.
    assert.equal(existsSync(join(worktree, 'web-7', 'verify', 'shots', '1-after.png')), true);
    assert.equal(existsSync(join(worktree, 'web-8', 'verify', 'walkthrough.webm')), true);
  });

  it('ends with its result when git cannot start, and does not hang', async () => {
    const answer: Answer = () => ({ code: null, stdout: '', stderr: 'fatal: no git here' });
    const { result } = write([png], answer);
    const written = await result;
    assert.equal(written.kind, 'failed');
    assert.ok(
      written.kind === 'failed' && written.reason.includes('no git here'),
      JSON.stringify(written),
    );
  });
});
