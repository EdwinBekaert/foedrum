// The openPullRequest push on git's own output (ADR 0071, ADR 0557): openBranchPush on a git that
// answers with what git answered it once in real repositories (test/fixtures/git/push/), so the
// lines the push parses are the ones git prints, not ones written by hand. No process starts
// (ADR 0021).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pushOnRecording } from '../helpers/recorded-push-git.ts';

const bottle = 'foedrum/acme.brewery/12-1/acme.app';
// A bottle branch an ended batch left, which another clone moved on.
const left = 'foedrum/acme.brewery/13-1/acme.app';

describe("openBranchPush on git's recorded pushes (ADR 0507)", () => {
  const { push, commits, outsideClone } = pushOnRecording('pushes');
  const plan = commits.plan ?? '';

  it('pushes the commit to a new bottle branch, and answers nothing', async () => {
    assert.equal(await push.push(plan, bottle), undefined);
  });

  it("answers with git's rejected line for a push that is no fast-forward", async () => {
    assert.deepEqual(await push.push(plan, left), {
      rejected: `! [rejected]        ${plan} -> ${left} (fetch first)`,
    });
  });

  it("answers with git's rejected line when the branch moved after the lease was read", async () => {
    assert.deepEqual(await push.replace(plan, left, commits.left ?? ''), {
      rejected: `! [rejected]        ${plan} -> ${left} (stale info)`,
    });
  });

  it('pushes over the tip the lease names, and answers nothing', async () => {
    assert.equal(await push.replace(plan, left, commits.moved ?? ''), undefined);
    assert.deepEqual(outsideClone(), []);
  });
});

describe("openBranchPush on git's recorded diffs of a change (ADR 0201, ADR 0384, ADR 0422)", () => {
  const { push, commits, outsideClone } = pushOnRecording('files');
  const { start = '', sensitive = '', web = '', sources = '', image = '' } = commits;

  it('names every file the change adds, deletes and renames as git does, a name with a space and an accent unquoted', async () => {
    assert.deepEqual(await push.touchedFiles(start, sensitive), [
      '.github/workflows/ci.yml',
      'auth/ré adme.txt',
      'plan.txt',
      'readme.txt',
    ]);
    assert.deepEqual(await push.touchedFiles(sensitive, web), [
      'db/migrations/1.sql',
      'web/package.json',
    ]);
  });

  it('reads a manifest at the end of the change, and nothing at its start, which lacks it', async () => {
    assert.deepEqual(await push.fileAt(web, 'web/package.json'), {
      text: '{"dependencies":{"zod":"3.24.0"}}\n',
    });
    assert.equal(await push.fileAt(sensitive, 'web/package.json'), undefined);
  });

  it('counts the lines git diff counts for each file, and none for a binary file', async () => {
    assert.deepEqual(await push.changedLines(web, sources), [
      { path: 'package-lock.json', lines: 2 },
      { path: 'src/a.ts', lines: 3 },
      { path: 'src/b.ts', lines: 1 },
    ]);
    assert.deepEqual(await push.changedLines(sources, image), [
      { path: 'src/c.ts', lines: 2 },
      { path: 'src/logo.png' },
    ]);
    assert.deepEqual(outsideClone(), []);
  });
});

describe("openBranchPush: the secret scan on git's recorded history (ADR 0079, ADR 0418)", () => {
  /** What the scan finds in the recording `name`, from its start to its tip, and that tip. */
  const scan = async (name: string) => {
    const { push, commits, outsideClone } = pushOnRecording(`scan-${name}`);
    const tip = commits.tip ?? '';
    const findings = await push.secretScan(commits.start ?? '', tip);
    assert.deepEqual(outsideClone(), []);
    return { findings, tip };
  };

  it('finds nothing in a plan that holds no secret', async () => {
    assert.deepEqual((await scan('clean')).findings, []);
  });

  it('finds a credential in the author', async () => {
    const { findings, tip } = await scan('author');
    assert.deepEqual(findings, [{ commit: tip, place: 'author', kind: 'GitHub token' }]);
  });

  it("finds a credential in a commit's encoding header", async () => {
    const { findings, tip } = await scan('encoding');
    assert.deepEqual(findings, [{ commit: tip, place: 'header encoding', kind: 'GitHub token' }]);
  });

  it('names the line git shows for a finding, past the unchanged part of the file', async () => {
    const { findings, tip } = await scan('line');
    assert.deepEqual(findings, [{ commit: tip, place: 'a.txt', line: 15, kind: 'GitHub token' }]);
  });

  it('refuses a binary file, which it cannot read, as git prints its patch', async () => {
    const { findings, tip } = await scan('binary');
    assert.deepEqual(findings, [{ commit: tip, place: 'src/logo.png', kind: 'binary file' }]);
  });

  it('finds a credential that only a merge commit adds, on its line', async () => {
    const { findings, tip } = await scan('merge');
    assert.deepEqual(findings, [{ commit: tip, place: 'plan.txt', line: 2, kind: 'GitHub token' }]);
  });
});
