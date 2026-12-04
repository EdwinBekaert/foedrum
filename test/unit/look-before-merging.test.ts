// What a person should look at before merging (ADR 0384): `lookOf` finds it from a change's files
// and, for a manifest, its text at both ends; `lookLine` writes it as the merge brief's line.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type FileAt, lookLine, lookOf } from '../../src/engine/look-before-merging.ts';
import type { LookBeforeMerging } from '../../src/schemas/store.ts';
import { MAX_SENSITIVE } from '../../src/schemas/store.ts';

const since = 'a'.repeat(40);
const commit = 'b'.repeat(40);

/** A package.json holding `dependencies` (and `devDependencies`), as git would give its text. */
const pack = (
  dependencies: Record<string, string>,
  devDependencies?: Record<string, string>,
): { text: string } => ({
  text: JSON.stringify({ name: 'app', dependencies, ...(devDependencies && { devDependencies }) }),
});

/** A fake `fileAt` over `files`, by commit and path, and the reads it was asked for. */
const fakeFileAt = (files: Record<string, FileAt>) => {
  const reads: string[] = [];
  const fileAt = async (at: string, path: string): Promise<FileAt> => {
    reads.push(`${at === since ? 'since' : 'commit'}:${path}`);
    return files[`${at === since ? 'since' : 'commit'}:${path}`];
  };
  return { fileAt, reads };
};
const nothing = async (): Promise<FileAt> => undefined;

const changeOf = async (
  before: FileAt,
  after: FileAt,
  path = 'package.json',
): Promise<NonNullable<LookBeforeMerging['dependencies']> | undefined> => {
  const { fileAt } = fakeFileAt({ [`since:${path}`]: before, [`commit:${path}`]: after });
  return (await lookOf([path], since, commit, fileAt))?.dependencies;
};

describe('lookOf: the dependencies of a manifest (ADR 0384)', () => {
  it('finds nothing in a change with no manifest, lock, CI file or migration: regression test', async () => {
    assert.equal(await lookOf([], since, commit, nothing), undefined);
    assert.equal(await lookOf(['src/a.ts', 'README.md'], since, commit, nothing), undefined);
  });

  it('finds nothing in a manifest whose dependencies did not change: regression test', async () => {
    const same = pack({ 'left-pad': '^1.0.0' });
    assert.equal(await changeOf(same, same), undefined);
  });

  it('names a dependency the manifest adds: regression test', async () => {
    const found = await changeOf(pack({}), pack({ 'left-pad': '^1.0.0' }));
    assert.deepEqual(found, {
      count: 1,
      changes: [{ manifest: 'package.json', kind: 'added', name: 'left-pad', to: '^1.0.0' }],
    });
  });

  it('names a dependency the manifest removes: regression test', async () => {
    const found = await changeOf(pack({ 'left-pad': '^1.0.0' }), pack({}));
    assert.deepEqual(found, {
      count: 1,
      changes: [{ manifest: 'package.json', kind: 'removed', name: 'left-pad', from: '^1.0.0' }],
    });
  });

  it('names a dependency whose version changes, and not one that stays: regression test', async () => {
    const found = await changeOf(
      pack({ 'left-pad': '^1.0.0', stay: '2.0.0' }),
      pack({ 'left-pad': '^1.1.0', stay: '2.0.0' }),
    );
    assert.deepEqual(found, {
      count: 1,
      changes: [
        {
          manifest: 'package.json',
          kind: 'changed',
          name: 'left-pad',
          from: '^1.0.0',
          to: '^1.1.0',
        },
      ],
    });
  });

  it('lists the added, the changed and the removed of one manifest in that order: regression test', async () => {
    const found = await changeOf(
      pack({ gone: '1.0.0', moves: '1.0.0' }),
      pack({ moves: '2.0.0', fresh: '3.0.0' }),
    );
    assert.deepEqual(
      found?.changes.map(({ kind }) => kind),
      ['changed', 'added', 'removed'],
    );
    assert.equal(found?.count, 3);
  });

  it('reads a manifest with no file before it as all added, and none after it as all removed: regression test', async () => {
    const made = await changeOf(undefined, pack({ one: '1.0.0', two: '2.0.0' }));
    assert.deepEqual(
      made?.changes.map(({ kind }) => kind),
      ['added', 'added'],
    );
    const dropped = await changeOf(pack({ one: '1.0.0' }), undefined);
    assert.deepEqual(dropped?.changes, [
      { manifest: 'package.json', kind: 'removed', name: 'one', from: '1.0.0' },
    ]);
  });

  it('joins a dependency named in two fields with two versions, and names a shared version once: regression test', async () => {
    const found = await changeOf(
      pack({}),
      pack({ both: '1.0.0', same: '3.0.0' }, { both: '2.0.0', same: '3.0.0' }),
    );
    assert.deepEqual(
      found?.changes.map((each) => ('to' in each ? [each.name, each.to] : [])),
      [
        ['both', '1.0.0, 2.0.0'],
        ['same', '3.0.0'],
      ],
    );
  });

  it('reads a git dependency by its URL and ref, and a folder by its path from the root: regression test', async () => {
    const found = await changeOf(
      { text: '{}' },
      {
        text: JSON.stringify({
          dependencies: {
            bare: 'git+https://example.com/a.git',
            pinned: 'git+https://example.com/b.git#main',
            local: 'file:../lib',
            any: '',
          },
        }),
      },
      'packages/web/package.json',
    );
    assert.deepEqual(
      found?.changes.map((each) => ('to' in each ? [each.name, each.to] : [])),
      [
        ['bare', 'git+https://example.com/a.git'],
        ['pinned', 'git+https://example.com/b.git#main'],
        ['local', 'packages/lib'],
        ['any', 'any version'],
      ],
    );
  });

  it('writes a name and a version as one line, a backtick as a quote: regression test', async () => {
    const found = await changeOf(
      { text: '{}' },
      { text: JSON.stringify({ dependencies: { 'a`b': '1.0\n2.0', ' ': '9.9.9' } }) },
    );
    assert.deepEqual(found?.changes, [
      { manifest: 'package.json', kind: 'added', name: "a'b", to: '1.0 2.0' },
    ]);
  });

  it('names a manifest git could not read before the change, at where the change starts: regression test', async () => {
    const found = await changeOf({ unread: 'too large' }, pack({ one: '1.0.0' }));
    assert.deepEqual(found, {
      count: 1,
      changes: [{ manifest: 'package.json', kind: 'unread', at: since, why: 'too large' }],
    });
  });

  it('names a manifest git could not read after the change, at the commit: regression test', async () => {
    const found = await changeOf(pack({ one: '1.0.0' }), { unread: 'too large' });
    assert.deepEqual(found?.changes, [
      { manifest: 'package.json', kind: 'unread', at: commit, why: 'too large' },
    ]);
  });

  it('gives a reason of its own when git gave none: regression test', async () => {
    const found = await changeOf(pack({}), { unread: ' ' });
    assert.deepEqual(found?.changes, [
      { manifest: 'package.json', kind: 'unread', at: commit, why: 'git could not read it' },
    ]);
  });

  it('names a manifest that is not JSON as unread, at the end it is not, and nothing else of it: regression test', async () => {
    const broken = { text: 'not json' };
    const after = await changeOf(pack({ one: '1.0.0' }), broken);
    assert.deepEqual(after?.changes, [
      { manifest: 'package.json', kind: 'unread', at: commit, why: 'it is not a JSON object' },
    ]);
    const before = await changeOf(broken, pack({ one: '1.0.0' }));
    assert.deepEqual(before?.changes, [
      { manifest: 'package.json', kind: 'unread', at: since, why: 'it is not a JSON object' },
    ]);
  });

  it('names the end it could not read first when both are unread: regression test', async () => {
    const found = await changeOf({ unread: 'old' }, { unread: 'new' });
    assert.deepEqual(found?.changes, [
      { manifest: 'package.json', kind: 'unread', at: since, why: 'old' },
    ]);
  });

  it('reads each manifest of the change at both ends, and nothing else: regression test', async () => {
    const { fileAt, reads } = fakeFileAt({});
    await lookOf(['src/a.ts', 'package.json', 'web/package.json'], since, commit, fileAt);
    assert.deepEqual(reads, [
      'since:package.json',
      'commit:package.json',
      'since:web/package.json',
      'commit:web/package.json',
    ]);
  });

  it('does not read a manifest in an installed folder: regression test', async () => {
    const { fileAt, reads } = fakeFileAt({});
    assert.equal(await lookOf(['node_modules/x/package.json'], since, commit, fileAt), undefined);
    assert.deepEqual(reads, []);
  });

  it('keeps to the first 64 manifests and counts the rest as left unread: regression test', async () => {
    const paths = Array.from({ length: 70 }, (_, index) => `app${index}/package.json`);
    const { fileAt, reads } = fakeFileAt({});
    const found = (await lookOf(paths, since, commit, fileAt))?.dependencies;
    assert.deepEqual(found, { count: 0, changes: [], left: 6 });
    assert.equal(reads.length, 128);
    assert.ok(!reads.some((read) => read.includes('app64/')));
  });

  it('counts the manifests left even when the rest hold changes: regression test', async () => {
    const paths = Array.from({ length: 65 }, (_, index) => `app${index}/package.json`);
    const { fileAt } = fakeFileAt({ 'commit:app0/package.json': pack({ one: '1.0.0' }) });
    const found = (await lookOf(paths, since, commit, fileAt))?.dependencies;
    assert.equal(found?.count, 1);
    assert.equal(found?.left, 1);
  });

  it('keeps no more changes than the ledger holds, and counts them all: regression test', async () => {
    const many = Object.fromEntries(
      Array.from({ length: MAX_SENSITIVE + 10 }, (_, index) => [`dep${index}`, '1.0.0']),
    );
    const found = await changeOf(pack({}), pack(many));
    assert.equal(found?.count, MAX_SENSITIVE + 10);
    assert.equal(found?.changes.length, MAX_SENSITIVE);
  });
});

describe('lookOf: lock files, CI files and migrations by their path (ADR 0384)', () => {
  const kinds = async (files: string[]) => {
    const found = await lookOf(files, since, commit, nothing);
    return found === undefined ? undefined : { ...found };
  };

  it('names a lock file by its name at any depth, never reading it: regression test', async () => {
    const { fileAt, reads } = fakeFileAt({});
    const names = ['package-lock.json', 'web/yarn.lock', 'a/b/Cargo.lock', 'go.sum', 'bun.lockb'];
    const found = await lookOf(names, since, commit, fileAt);
    assert.deepEqual(found, { locks: { count: 5, files: names } });
    assert.deepEqual(reads, []);
  });

  it('does not take a file for a lock file by part of its name: regression test', async () => {
    assert.equal(await kinds(['notes/yarn.lock.md', 'my-package-lock.json.bak']), undefined);
  });

  it('names a CI file by its folder from the root, and the root CI files: regression test', async () => {
    const names = [
      '.github/workflows/ci.yml',
      '.github/actions/setup/action.yml',
      '.circleci/config.yml',
      'azure-pipelines.yml',
      'Jenkinsfile',
    ];
    assert.deepEqual(await kinds(names), { ci: { count: 5, files: names } });
  });

  it('does not take a CI folder or file deeper than the root for CI: regression test', async () => {
    assert.equal(
      await kinds(['docs/.github/workflows/ci.yml', 'sub/Jenkinsfile', '.github/CODEOWNERS']),
      undefined,
    );
  });

  it('names a file in a migrations folder at any depth, whatever its case: regression test', async () => {
    const names = ['db/migrations/001-init.sql', 'Api/Migrations/002-add.cs'];
    assert.deepEqual(await kinds(names), { migrations: { count: 2, files: names } });
  });

  it('does not take a file called migrations for one in a migrations folder: regression test', async () => {
    assert.equal(await kinds(['db/migrations', 'db/migrations.md']), undefined);
  });

  it('names each kind apart, and a file of two kinds under both: regression test', async () => {
    const found = await kinds([
      'package-lock.json',
      '.github/workflows/ci.yml',
      'db/migrations/001-init.sql',
      'src/a.ts',
    ]);
    assert.deepEqual(found, {
      locks: { count: 1, files: ['package-lock.json'] },
      ci: { count: 1, files: ['.github/workflows/ci.yml'] },
      migrations: { count: 1, files: ['db/migrations/001-init.sql'] },
    });
  });

  it('counts every file of a kind but keeps only the first the ledger holds: regression test', async () => {
    const names = Array.from({ length: MAX_SENSITIVE + 5 }, (_, index) => `app${index}/yarn.lock`);
    const found = await lookOf(names, since, commit, nothing);
    assert.equal(found?.locks?.count, MAX_SENSITIVE + 5);
    assert.deepEqual(found?.locks?.files, names.slice(0, MAX_SENSITIVE));
  });

  it('holds a manifest change and a lock file together: regression test', async () => {
    const { fileAt } = fakeFileAt({ 'commit:package.json': pack({ one: '1.0.0' }) });
    const found = await lookOf(['package.json', 'package-lock.json'], since, commit, fileAt);
    assert.equal(found?.dependencies?.count, 1);
    assert.deepEqual(found?.locks, { count: 1, files: ['package-lock.json'] });
  });
});

describe('lookLine: the merge brief line (ADR 0384)', () => {
  const HEAD = '**Look at before merging:**';
  const list = (count: number, name = 'file'): string[] =>
    Array.from({ length: count }, (_, index) => `${name}${index + 1}`);

  it('says nothing when the push recorded nothing: regression test', () => {
    assert.equal(lookLine({}), undefined);
    assert.equal(lookLine({ look: {} }), undefined);
  });

  it('writes a lock file, a CI file and a migration, each by its label: regression test', () => {
    assert.equal(
      lookLine({
        look: {
          locks: { count: 1, files: ['package-lock.json'] },
          ci: { count: 2, files: ['Jenkinsfile', 'azure-pipelines.yml'] },
          migrations: { count: 1, files: ['db/migrations/001-init.sql'] },
        },
      }),
      `${HEAD} a lock file changed: package-lock.json; a CI file changed: Jenkinsfile, azure-pipelines.yml; a migration changed: db/migrations/001-init.sql.`,
    );
  });

  it('names the first ten files of a kind and counts the rest: regression test', () => {
    assert.equal(
      lookLine({ look: { locks: { count: 13, files: list(12) } } }),
      `${HEAD} a lock file changed: ${list(10).join(', ')} and 3 more.`,
    );
  });

  it('writes a file name as plain text: regression test', () => {
    assert.equal(
      lookLine({ look: { ci: { count: 1, files: ['ci/a_b *.yml'] } } }),
      `${HEAD} a CI file changed: ci/a\\_b \\*.yml.`,
    );
  });

  it('writes each kind of dependency change, by manifest: regression test', () => {
    const changes: NonNullable<LookBeforeMerging['dependencies']>['changes'] = [
      { manifest: 'package.json', kind: 'added', name: 'left-pad', to: '^1.0.0' },
      { manifest: 'package.json', kind: 'removed', name: 'right-pad', from: '2.0.0' },
      { manifest: 'package.json', kind: 'changed', name: 'pad', from: '1.0.0', to: '2.0.0' },
      { manifest: 'web/package.json', kind: 'unread', at: since, why: 'too large' },
    ];
    assert.equal(
      lookLine({ look: { dependencies: { count: 4, changes } } }),
      `${HEAD} a dependency changed: package.json (new: left-pad ^1.0.0, removed: right-pad 2.0.0, pad 1.0.0 → 2.0.0), web/package.json (not read at \`aaaaaaaa\`: too large).`,
    );
  });

  it('names the first ten dependency changes and counts the rest: regression test', () => {
    const changes = list(12, 'dep').map(
      (name): NonNullable<LookBeforeMerging['dependencies']>['changes'][number] => ({
        manifest: 'package.json',
        kind: 'added',
        name,
        to: '1.0.0',
      }),
    );
    const line = lookLine({ look: { dependencies: { count: 15, changes } } });
    assert.ok(line?.includes('new: dep10 1.0.0) and 5 more.'), line);
    assert.ok(!line?.includes('dep11'), line);
  });

  it('counts the manifests left unread after the changes it names: regression test', () => {
    const changes: NonNullable<LookBeforeMerging['dependencies']>['changes'] = [
      { manifest: 'package.json', kind: 'added', name: 'left-pad', to: '^1.0.0' },
    ];
    assert.equal(
      lookLine({ look: { dependencies: { count: 1, changes, left: 3 } } }),
      `${HEAD} a dependency changed: package.json (new: left-pad ^1.0.0), and 3 more manifests not read.`,
    );
  });

  it('says only how many manifests were not read when no change was found: regression test', () => {
    assert.equal(
      lookLine({ look: { dependencies: { count: 0, changes: [], left: 6 } } }),
      `${HEAD} 6 changed manifests not read.`,
    );
  });

  it('writes the dependencies first, then the files, then the sensitive paths: regression test', () => {
    const line = lookLine({
      look: {
        dependencies: {
          count: 1,
          changes: [{ manifest: 'package.json', kind: 'added', name: 'one', to: '1.0.0' }],
        },
        locks: { count: 1, files: ['package-lock.json'] },
        migrations: { count: 1, files: ['db/migrations/001-init.sql'] },
      },
      sensitive: { count: 1, files: ['src/auth/login.ts'] },
    });
    assert.equal(
      line,
      `${HEAD} a dependency changed: package.json (new: one 1.0.0); a lock file changed: package-lock.json; a migration changed: db/migrations/001-init.sql; sensitive paths: src/auth/login.ts.`,
    );
  });

  it('writes the sensitive paths alone when nothing else was found: regression test', () => {
    assert.equal(
      lookLine({ sensitive: { count: 2, files: ['src/auth/login.ts', 'src/auth/.env'] } }),
      `${HEAD} sensitive paths: src/auth/login.ts, src/auth/.env.`,
    );
  });

  it('leaves out a sensitive file another kind names, and the count with it: regression test', () => {
    const line = lookLine({
      look: { locks: { count: 1, files: ['package-lock.json'] } },
      sensitive: { count: 2, files: ['package-lock.json', 'src/auth/login.ts'] },
    });
    assert.equal(
      line,
      `${HEAD} a lock file changed: package-lock.json; sensitive paths: src/auth/login.ts.`,
    );
  });

  it('leaves out the sensitive paths when another kind names them all: regression test', () => {
    const line = lookLine({
      look: { locks: { count: 1, files: ['package-lock.json'] } },
      sensitive: { count: 1, files: ['package-lock.json'] },
    });
    assert.equal(line, `${HEAD} a lock file changed: package-lock.json.`);
  });

  it('leaves out a sensitive manifest a dependency change names: regression test', () => {
    const line = lookLine({
      look: {
        dependencies: {
          count: 1,
          changes: [{ manifest: 'package.json', kind: 'added', name: 'one', to: '1.0.0' }],
        },
      },
      sensitive: { count: 1, files: ['package.json'] },
    });
    assert.equal(line, `${HEAD} a dependency changed: package.json (new: one 1.0.0).`);
  });

  it('counts the sensitive files the ledger did not keep: regression test', () => {
    const line = lookLine({
      look: { locks: { count: 1, files: ['package-lock.json'] } },
      sensitive: { count: 60, files: ['package-lock.json', ...list(11, 'src')] },
    });
    assert.equal(
      line,
      `${HEAD} a lock file changed: package-lock.json; sensitive paths: ${list(10, 'src').join(', ')} and 49 more.`,
    );
  });

  it('keeps a sensitive file the line lists past its first ten of a kind: regression test', () => {
    const line = lookLine({
      look: { locks: { count: 12, files: list(12, 'lock') } },
      sensitive: { count: 2, files: ['lock3', 'lock11'] },
    });
    assert.ok(line?.endsWith('; sensitive paths: lock11.'), line);
  });
});
