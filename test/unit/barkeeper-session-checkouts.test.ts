// The read-only checkouts of the Barkeeper's session: the commit each holds, when they are
// removed, and a checkout that cannot be made. git, claude and the signals are fakes: no process
// starts.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS } from '../../src/engine/brewery-files.ts';
import {
  type BarkeeperSession,
  barkeeperSession,
  type Checkout,
  SHAS,
  valuesOf,
} from '../helpers/barkeeper-session.ts';

const opened: BarkeeperSession[] = [];
const session = (): BarkeeperSession => {
  const made = barkeeperSession();
  opened.push(made);
  return made;
};
afterEach(() => {
  for (const each of opened.splice(0)) each.remove();
});

const heldBy = (checkouts: readonly Checkout[]) =>
  Object.fromEntries(checkouts.map(({ repo, sha }) => [repo, sha]));

const left = (barkeeper: BarkeeperSession) =>
  barkeeper.made.filter(({ path }) => existsSync(path)).map(({ path }) => path);

/** Every file below `folder`, by its path, with its bytes. */
const filesBelow = (folder: string): [string, string][] =>
  readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    return statSync(path).isDirectory()
      ? filesBelow(path)
      : [[path, readFileSync(path, 'latin1')] as [string, string]];
  });

describe("the checkouts of the Barkeeper's session", () => {
  it("hold the commit each repository's base points at after a fetch, also where the base is not main", async () => {
    const start = await session().open();
    assert.deepEqual(heldBy(start.checkouts), {
      'acme/web': SHAS.webFresh,
      'acme/api': SHAS.apiFresh,
    });
  });

  it('are removed when the session ends', async () => {
    const barkeeper = session();
    // A file that turned up in a checkout does not keep it.
    const start = await barkeeper.open({
      during: ({ checkouts }) => {
        for (const { path } of checkouts) writeFileSync(join(path, 'stray.txt'), 'stray');
      },
    });
    assert.equal(start.checkouts.length, 2);
    assert.deepEqual(left(barkeeper), []);
  });

  it('are no longer worktrees of their clones once the session ends', async () => {
    const barkeeper = session();
    await barkeeper.open();
    assert.equal(barkeeper.made.length, 2);
    assert.deepEqual([...barkeeper.checkouts.keys()], []);
  });

  it('are removed when claude cannot start', async () => {
    const barkeeper = session();
    const result = await barkeeper.run({
      during: () => {
        throw new Error('spawn claude ENOENT');
      },
    });
    assert.notEqual(result.exitCode, 0, result.stdout);
    assert.equal(barkeeper.made.length, 2);
    assert.deepEqual(left(barkeeper), []);
  });

  for (const signal of ['SIGHUP', 'SIGINT'] as const) {
    it(`are removed when a ${signal} reaches Foedrum while claude runs`, async () => {
      const barkeeper = session();
      let listening = 0;
      await barkeeper.open({
        during: () => {
          // With no listener the signal would end the process before it removed anything.
          listening = barkeeper.signals.listening(signal);
          barkeeper.signals.emit(signal);
          return 129;
        },
      });
      assert.ok(listening > 0, `nothing listens for ${signal}`);
      assert.equal(barkeeper.made.length, 2);
      assert.deepEqual(left(barkeeper), []);
      assert.equal(barkeeper.signals.listening(signal), 0);
    });
  }

  it('are removed, and claude does not open, when an interrupt comes while they are made', async () => {
    const barkeeper = session();
    let interrupted = false;
    barkeeper.hooks.onAdd = () => {
      interrupted = true;
      barkeeper.signals.emit('SIGINT');
    };
    await barkeeper.run();
    assert.ok(interrupted, 'no checkout was made');
    assert.deepEqual(left(barkeeper), []);
    assert.equal(barkeeper.starts.length, 0);
  });

  it('are not made for a further repository once an interrupt came', async () => {
    const barkeeper = session();
    barkeeper.hooks.onAdd = () => barkeeper.signals.emit('SIGINT');
    await barkeeper.run();
    assert.deepEqual(
      barkeeper.made.map(({ repo }) => repo),
      ['acme/web'],
    );
  });

  it('leave no lock file of their session in the work root when it ends', async () => {
    const barkeeper = session();
    const root = join(barkeeper.workRoot, 'barkeeper');
    let during: string[] = [];
    await barkeeper.open({
      during: () => {
        during = readdirSync(root);
      },
    });
    assert.equal(during.filter((name) => name.endsWith('.lock')).length, 1, during.join(' '));
    assert.deepEqual(readdirSync(root), []);
  });

  it('are removed at the next start after Foedrum was killed', async () => {
    const barkeeper = session();
    // What a killed Foedrum leaves: the files as they are while claude runs.
    let files: [string, string][] = [];
    let records: Checkout[] = [];
    await barkeeper.open({
      during: (start) => {
        for (const { path } of start.checkouts) writeFileSync(join(path, 'left.txt'), 'left');
        records = start.checkouts.map((each) => ({ ...each }));
        files = filesBelow(barkeeper.root);
      },
    });
    assert.equal(records.length, 2);
    // The killed process is no longer alive, so wherever its id stands, another stands in its place.
    const gone = (text: string) => text.replaceAll(String(process.pid), '999999999');
    for (const [path, bytes] of files) {
      mkdirSync(dirname(gone(path)), { recursive: true });
      writeFileSync(gone(path), gone(bytes), 'latin1');
    }
    for (const each of records) {
      barkeeper.checkouts.set(resolve(gone(each.path)), { ...each, path: gone(each.path) });
    }
    const leftFiles = records.map(({ path }) => join(gone(path), 'left.txt'));
    assert.deepEqual(
      leftFiles.filter((file) => !existsSync(file)),
      [],
    );

    let during: string[] = leftFiles;
    await barkeeper.open({
      during: () => {
        during = leftFiles.filter((file) => existsSync(file));
      },
    });
    assert.deepEqual(during, []);
    assert.deepEqual(
      leftFiles.filter((file) => existsSync(file)),
      [],
    );
  });

  it('stay while their session runs, when a second session starts and ends', async () => {
    const barkeeper = session();
    let still: boolean[] = [];
    // Not `open`, which counts the starts of claude while it runs: the second session's is one more.
    await barkeeper.run({
      during: async (first) => {
        for (const { path } of first.checkouts) writeFileSync(join(path, 'mine.txt'), 'mine');
        await barkeeper.open();
        still = first.checkouts.map(({ path }) => existsSync(join(path, 'mine.txt')));
      },
    });
    assert.deepEqual(still, [true, true]);
  });

  for (const [what, failing] of [
    ['its fetch fails', 'fetch'],
    ['git cannot add it', 'add'],
  ] as const) {
    it(`are made without one where ${what}: it is named in one line and the session opens`, async () => {
      const barkeeper = session();
      barkeeper.failing[failing].add('api');
      let stderr = '';
      const start = await barkeeper.run().then((result) => {
        stderr = result.stderr;
        return barkeeper.starts[0];
      });
      assert.ok(start, `claude was not started: ${stderr}`);
      assert.deepEqual(heldBy(start.checkouts), { 'acme/web': SHAS.webFresh });
      const named = [...barkeeper.said, ...stderr.split('\n')].filter((line) =>
        line.includes('acme/api'),
      );
      assert.equal(named.length, 1, named.join('\n'));
      const added = [
        ...(start.settings.permissions?.additionalDirectories ?? []),
        ...valuesOf(start.args, '--add-dir'),
      ];
      // Beside the Brewery and the shipped docs, no folder is named that holds no checkout.
      const docs = resolve(FOEDRUM_DEFAULTS, '..', 'docs');
      // `heads` of the session's folder is where its checkouts of pull request heads go.
      const heads = join(dirname(start.checkouts[0]?.path ?? ''), 'heads');
      const held = start.checkouts.map(({ path }) => path);
      const may = [resolve(barkeeper.brewery), docs, heads, ...held];
      assert.deepEqual(
        added.map((folder) => resolve(start.cwd, folder)).filter((folder) => !may.includes(folder)),
        [],
      );
    });
  }
});
