// `foedrum doctor`'s facts from a checkout (doctor-main.ts), the wiring main.ts runs, with a fake
// process runner and a fake PATH: the checkout's foedrum.jsonc and recipe files are read, and gh is
// asked about the host foedrum.jsonc names through the runner it is given.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, describe, it } from 'node:test';
import { diagnose, formatDiagnosis } from '../../src/cli/doctor.ts';
import { doctorFromCheckout } from '../../src/cli/doctor-main.ts';
import { storePath } from '../../src/cli/serve-config.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { breweryConfig, repositoryConfig } from '../helpers/brewery-config.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { makeTempDir } from '../helpers/temp-dir.ts';

const fakeRunner = () => {
  const calls: { file: string; args: readonly string[] }[] = [];
  const exec: ExecProcess = async (file, args) => {
    calls.push({ file, args });
    const output = args[0] === 'auth' ? 'ghe.example\n  ✓ Logged in to ghe.example\n' : '1.0.0\n';
    return { exitCode: 0, stdout: output, stderr: '', output };
  };
  return { exec, calls };
};

describe('doctorFromCheckout', () => {
  const dir = makeTempDir('doctor-main');
  after(() => dir.remove());
  const config = JSON.stringify(
    breweryConfig({ repositories: {}, githubApi: 'https://ghe.example/api/v3' }),
  );
  writeFileSync(join(dir.path, 'foedrum.jsonc'), config);
  mkdirSync(join(dir.path, 'recipes'));
  writeFileSync(join(dir.path, 'recipes', 'pale.jsonc'), '{}');

  it("reads the checkout's files, and asks gh about their host through the runner it is given", async () => {
    const { exec, calls } = fakeRunner();
    const facts = await doctorFromCheckout(dir.path, {
      exec,
      resolve: (name) => `/usr/bin/${name}`,
      // Never the user's own list.
      denylist: () => ({ kind: 'none', path: '/made-up/denylist.txt' }),
    });
    assert.equal(facts.config, config);
    assert.deepEqual(
      facts.brewery?.recipes.map(({ path }) => path),
      ['recipes/pale.jsonc'],
    );
    assert.equal(facts.github?.host, 'ghe.example');
    assert.ok(
      calls.some(
        ({ file, args }) =>
          file === '/usr/bin/gh' && args.join(' ') === 'auth status --hostname ghe.example',
      ),
    );
  });

  it('names the ignored variables of the environment it is given, not its own', async () => {
    const { exec } = fakeRunner();
    const own = 'ANTHROPIC_MADE_UP_OWN';
    process.env[own] = 'a value of this process';
    try {
      const facts = await doctorFromCheckout(dir.path, {
        exec,
        resolve: (name) => `/usr/bin/${name}`,
        denylist: () => ({ kind: 'none', path: '/made-up/denylist.txt' }),
        env: { PATH: '/usr/bin', ANTHROPIC_MADE_UP_GIVEN: 'a value of the given one' },
      });
      const report = formatDiagnosis(diagnose(facts));
      assert.match(report, /ANTHROPIC_MADE_UP_GIVEN/);
      assert.doesNotMatch(report, /ANTHROPIC_MADE_UP_OWN|a value of/);
    } finally {
      delete process.env[own];
    }
  });

  it('reads the system map in each clone through the runner it is given (ADR 0317)', async () => {
    const brewery = makeTempDir('doctor-main-map');
    try {
      const clone = join(brewery.path, 'lib-clone');
      mkdirSync(clone);
      writeFileSync(
        join(brewery.path, 'foedrum.jsonc'),
        JSON.stringify(
          breweryConfig({
            brewery: 'acme/brewery',
            repositories: { 'acme/lib': repositoryConfig() },
          }),
        ),
      );
      mkdirSync(join(brewery.path, '.foedrum'));
      writeFileSync(
        join(brewery.path, '.foedrum', 'local.jsonc'),
        JSON.stringify({ clones: { 'acme/lib': clone } }),
      );
      const tip = 'f'.repeat(40);
      const exec: ExecProcess = async (file, args, options) => {
        const answer = (stdout: string) => ({ exitCode: 0, stdout, stderr: '', output: stdout });
        if (file !== 'git' || options?.cwd !== clone) return answer('1.0.0\n');
        if (args[0] === 'rev-parse') return answer(`${tip}\n`);
        if (args[0] === 'ls-tree')
          return answer(args.includes('--name-only') ? 'package.json\0' : '');
        return answer(JSON.stringify({ name: '@acme/lib' }));
      };
      const facts = await doctorFromCheckout(brewery.path, {
        exec,
        resolve: (name) => `/usr/bin/${name}`,
        denylist: () => ({ kind: 'none', path: '/made-up/denylist.txt' }),
      });
      assert.deepEqual(facts.systemMap, [
        {
          repo: 'acme/lib',
          base: 'origin/main',
          nothingToStart: true,
          read: {
            commit: tip,
            entry: {
              manifests: [{ path: 'package.json', ecosystem: 'npm' }],
              publishes: [{ name: '@acme/lib', ecosystem: 'npm' }],
              dependsOn: [],
              modules: [],
              unreadable: [],
            },
          },
        },
      ]);
    } finally {
      brewery.remove();
    }
  });
});

describe('doctorFromCheckout: the models brewer attempts reported (ADR 0419)', () => {
  const options = {
    exec: fakeRunner().exec,
    resolve: (name: string) => `/usr/bin/${name}`,
    denylist: () => ({ kind: 'none' as const, path: '/made-up/denylist.txt' }),
  };

  it("reads them from the Brewery's event log", async () => {
    const brewery = makeTempDir('doctor-main-tasting');
    try {
      mkdirSync(join(brewery.path, '.foedrum'));
      const store = openSqliteEventStore(storePath(brewery.path));
      const ref = { batchId: 'b1', stepId: 'brew', attempt: 1 };
      try {
        store.withTransaction((tx) => {
          tx.append(
            eventBuilders['batch.ordered']({
              batchId: 'b1',
              order: { issue: 1 },
              routeBy: '2026-12-31T00:00:00.000Z',
            }),
          );
          tx.append(recipeChosenBy.label({ batchId: 'b1', recipe: 'nip', reason: 'label' }));
          tx.append(
            eventBuilders['step.scheduled']({ ...ref, deadlineAt: '2026-11-29T12:00:00.000Z' }),
          );
          tx.append(
            eventBuilders['step.started']({
              at: '2026-10-15T12:00:00.000Z',
              ...ref,
              session: {
                id: '0f8fad5b-d9cb-469f-a165-708677289501',
                agent: 'claude_api',
                worktree: 'work/b1/brew/1',
              },
            }),
          );
          tx.append(
            eventBuilders['step.finished']({
              at: '2026-10-15T12:00:00.000Z',
              ...ref,
              outcome: { kind: 'succeeded', output: null },
              program: { version: '2.1.301', model: 'claude-opus-5-6' },
            }),
          );
        });
      } finally {
        // Closed before the folder goes: Windows cannot delete an open file.
        store.close();
      }
      const facts = await doctorFromCheckout(brewery.path, options);
      assert.deepEqual(facts.tasting?.used, [
        {
          recipe: 'nip',
          stepId: 'brew',
          model: 'claude-opus-5-6',
          agent: 'claude_api',
          deadlineAt: new Date('2026-11-29T12:00:00.000Z'),
        },
      ]);
    } finally {
      brewery.remove();
    }
  });

  it("reads the last slow serve loop from the Brewery's store (#1566)", async () => {
    const brewery = makeTempDir('doctor-main-slow-loop');
    try {
      mkdirSync(join(brewery.path, '.foedrum'));
      const slow = {
        at: new Date('2026-12-06T15:26:40.000Z'),
        ms: 61_000,
        slowest: [
          { part: 'tick' as const, ms: 61_000 },
          { part: 'drive' as const, batchId: '12-1', ms: 60_000 },
        ],
      };
      const store = openSqliteEventStore(storePath(brewery.path));
      try {
        store.withTransaction((tx) => tx.putSlowLoop(slow));
      } finally {
        store.close();
      }
      const facts = await doctorFromCheckout(brewery.path, options);
      assert.deepEqual(facts.slowLoop, slow);
    } finally {
      brewery.remove();
    }
  });

  it('reads none, and makes no event log, where the Brewery has none yet', async () => {
    const brewery = makeTempDir('doctor-main-no-store');
    try {
      const facts = await doctorFromCheckout(brewery.path, options);
      assert.deepEqual(facts.tasting?.used, []);
      assert.equal(existsSync(storePath(brewery.path)), false);
    } finally {
      brewery.remove();
    }
  });

  // A store at another schema version: made by this Foedrum, then its version set by hand.
  const storeAtVersion = (brewery: string, version: number) => {
    mkdirSync(join(brewery, '.foedrum'));
    openSqliteEventStore(storePath(brewery)).close();
    const db = new DatabaseSync(storePath(brewery));
    try {
      db.exec(`PRAGMA user_version = ${version}`);
    } finally {
      db.close();
    }
  };
  const versionOf = (brewery: string): unknown => {
    const db = new DatabaseSync(storePath(brewery));
    try {
      return db.prepare('PRAGMA user_version').get()?.user_version;
    } finally {
      db.close();
    }
  };

  it('reads an event log older than this Foedrum as older, by its version, not as unreadable (#1163)', async () => {
    const brewery = makeTempDir('doctor-main-older-store');
    try {
      storeAtVersion(brewery.path, 4);
      const facts = await doctorFromCheckout(brewery.path, options);
      assert.equal(facts.tasting?.olderSchema, 4);
      assert.equal(facts.tasting?.unreadable, undefined);
      assert.deepEqual(facts.tasting?.used, []);
    } finally {
      brewery.remove();
    }
  });

  it('leaves an event log older than this Foedrum as it was: regression test (#1163)', async () => {
    const brewery = makeTempDir('doctor-main-older-store-kept');
    try {
      storeAtVersion(brewery.path, 4);
      await doctorFromCheckout(brewery.path, options);
      assert.equal(versionOf(brewery.path), 4);
    } finally {
      brewery.remove();
    }
  });

  it('still says an event log newer than this Foedrum cannot be read: regression test (#1163)', async () => {
    const brewery = makeTempDir('doctor-main-newer-store');
    try {
      storeAtVersion(brewery.path, 99);
      const facts = await doctorFromCheckout(brewery.path, options);
      assert.match(facts.tasting?.unreadable ?? '', /schema version 99/);
      assert.equal(facts.tasting?.olderSchema, undefined);
      assert.deepEqual(facts.tasting?.used, []);
    } finally {
      brewery.remove();
    }
  });

  it('says why, and still reports, when the event log cannot be read', async () => {
    const brewery = makeTempDir('doctor-main-bad-store');
    try {
      mkdirSync(join(brewery.path, '.foedrum'));
      writeFileSync(storePath(brewery.path), 'not a database, but text of the same name\n');
      let facts: Awaited<ReturnType<typeof doctorFromCheckout>> | undefined;
      await assert.doesNotReject(async () => {
        facts = await doctorFromCheckout(brewery.path, options);
      });
      assert.deepEqual(facts?.tasting?.used, []);
      assert.match(facts?.tasting?.unreadable ?? '', /\S/);
    } finally {
      brewery.remove();
    }
  });
});
