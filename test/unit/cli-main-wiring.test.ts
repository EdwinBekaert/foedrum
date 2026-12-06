// What cliFromCheckout reads from foedrum.jsonc and .foedrum/local.jsonc for the commands of
// #1174: the work root where the drivers hold their locks, and the clone of a kept branch. Real
// files, and no process: gh answers from captured output over a runner that starts nothing, and
// git from a fake exec that records the command lines it was asked (ADR 0086, ADR 0362).

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { cliFromCheckout } from '../../src/cli/cli-main.ts';
import { type DriverLock, lockDriver } from '../../src/engine/driver-lock.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { removeTree } from '../../src/platform/remove.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { cannedGhLogin, MADE_UP_GH, noDenylist } from '../helpers/canned-gh.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { config } from '../helpers/serve-brewery.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const startsNothing: ExecProcess = async (file) => {
  const output = `${file}: not started in a unit test`;
  return { exitCode: null, stdout: '', stderr: output, output };
};
const madeUpPath = (name: string): string => (name === 'gh' ? MADE_UP_GH : `/made-up/bin/${name}`);

describe("cliFromCheckout reads the Brewery's files for the commands of #1174", () => {
  let brewery: TempDir;
  let store: string;
  let workRoot: string;
  let held: DriverLock[];
  beforeEach(() => {
    brewery = makeTempDir('cli-wiring');
    store = join(brewery.path, '.foedrum', 'index.db');
    workRoot = join(brewery.path, 'work');
    held = [];
    mkdirSync(join(brewery.path, '.foedrum'));
  });
  afterEach(() => {
    for (const lock of held) lock.release();
    removeTree(brewery.path);
  });

  const foedrum = (...args: string[]) =>
    cliFromCheckout(args, brewery.path, {
      exec: cannedGhLogin(startsNothing),
      resolve: madeUpPath,
      denylist: noDenylist,
    });

  // 12-1 brews pale and got Stuck at its roaster step, with the answers `options` offers. With
  // `ran` the roaster was scheduled and started once, the step a rewind goes back to; without it
  // a retry schedules the roaster's first attempt.
  const stuckAtRoaster = (
    options: ('retry' | 'rewind' | 'cancel')[],
    local: object,
    ran = false,
  ) => {
    writeFileSync(join(brewery.path, 'foedrum.jsonc'), config());
    writeFileSync(join(brewery.path, '.foedrum', 'local.jsonc'), JSON.stringify(local));
    mkdirSync(join(brewery.path, 'brewers'));
    mkdirSync(join(brewery.path, 'recipes'));
    writeFileSync(join(brewery.path, 'brewers', 'roaster.md'), brewerText('roaster'));
    writeFileSync(
      join(brewery.path, 'recipes', 'pale.jsonc'),
      recipeText('pale', [brewerStep(undefined, 'roaster')]),
    );
    const writer = openSqliteEventStore(store);
    const attempt = { batchId: '12-1', stepId: 'roaster', attempt: 1 };
    writer.withTransaction((tx) => {
      tx.append({
        type: 'batch.ordered',
        batchId: '12-1',
        order: { issue: 12 },
        routeBy: '2026-12-31T00:00:00.000Z',
      });
      tx.append({
        type: 'batch.recipe_chosen',
        batchId: '12-1',
        recipe: 'pale',
        reason: 'label recipe:pale',
        source: 'label',
      });
      if (ran) {
        tx.append({ type: 'step.scheduled', ...attempt, deadlineAt: '2026-12-31T00:00:00.000Z' });
        tx.append({ type: 'step.started', at: '2026-10-15T12:00:00.000Z', ...attempt });
      }
      tx.append({
        type: 'batch.stuck',
        at: '2026-10-15T12:00:00.000Z',
        batchId: '12-1',
        reason: {
          kind: 'attempts_exhausted',
          stepId: 'roaster',
          attempts: 2,
          lastReason: 'tests fail',
        },
        options,
        remindAt: '2026-12-31T00:00:00.000Z',
      });
    });
    writer.close();
  };
  const lastEventId = (): number => {
    const reader = openSqliteEventStore(store, { readOnly: true });
    try {
      return reader.lastEventId();
    } finally {
      reader.close();
    }
  };

  describe('the work root of the drivers', () => {
    beforeEach(() => stuckAtRoaster(['retry', 'cancel'], { workRoot }));

    it('says nothing runs the batch when no driver holds the work root local.jsonc names', async () => {
      const { exitCode, stdout, stderr } = await foedrum('retry', '12');
      assert.equal(stderr, '');
      assert.equal(exitCode, 0);
      const lines = stdout.trimEnd().split('\n');
      assert.match(lines[0] ?? '', /^#12 brewing: roaster #1 scheduled/);
      assert.equal(lines.at(-1), 'nothing runs it until foedrum serve or foedrum brew 12');
    });

    it('says nothing of it while a driver holds that work root', async () => {
      held.push(lockDriver(workRoot, { brewery: 'Acme/Brewery', owner: 'cellar' }));
      const { exitCode, stdout, stderr } = await foedrum('retry', '12');
      assert.equal(stderr, '');
      assert.equal(exitCode, 0);
      assert.match(stdout, /^#12 brewing: roaster #1 scheduled/);
      assert.equal(stdout.includes('nothing runs it'), false, stdout);
    });
  });

  describe("the clone of a rewind's commit (ADR 0459)", () => {
    const short = 'b3c7031';
    const clone = () => join(brewery.path, 'clones', 'web');
    beforeEach(() =>
      stuckAtRoaster(['retry', 'rewind', 'cancel'], { clones: { 'acme/web': clone() } }, true),
    );

    it('refuses a repository the files name no clone for, before git runs, and records nothing', async () => {
      const before = lastEventId();
      const { exitCode, stdout, stderr } = await foedrum(
        'rewind',
        '12',
        'roaster',
        `acme/docs=${short}`,
      );
      assert.equal(stdout, '');
      assert.match(
        stderr,
        /^foedrum rewind: .*acme\/docs.*no clone|^foedrum rewind: .*no clone.*acme\/docs/,
      );
      assert.equal(exitCode, 1);
      assert.equal(lastEventId(), before);
    });

    it('refuses a clone local.jsonc names that is not there yet, before git runs, and records nothing', async () => {
      const before = lastEventId();
      const { exitCode, stdout, stderr } = await foedrum(
        'rewind',
        '12',
        'roaster',
        `acme/web=${short}`,
      );
      assert.equal(stdout, '');
      assert.match(
        stderr,
        /^foedrum rewind: .*acme\/web.*no clone|^foedrum rewind: .*no clone.*acme\/web/,
      );
      assert.equal(exitCode, 1);
      assert.equal(lastEventId(), before);
    });

    // The git of the factory is the one `exec` gives, as doctor's and init's are, so the commit is
    // resolved by a fake that starts nothing, and the event keeps what git answered.
    it('resolves a short commit through the git the factory passes on, in the clone, and records the full sha', async () => {
      mkdirSync(clone(), { recursive: true });
      const full = `${short}${'0'.repeat(33)}`;
      const calls: { file: string; args: readonly string[]; cwd: string | undefined }[] = [];
      const gitAnswers: ExecProcess = async (file, args, options) => {
        const line = `${file} ${args.join(' ')}`;
        if (file !== 'git' || args[0] !== 'rev-parse') throw new Error(`${line} has no answer`);
        calls.push({ file, args, cwd: options?.cwd });
        const output = `${full}\n`;
        return { exitCode: 0, stdout: output, stderr: '', output };
      };
      const before = lastEventId();
      const { exitCode, stdout, stderr } = await cliFromCheckout(
        ['rewind', '12', 'roaster', `acme/web=${short}`],
        brewery.path,
        { exec: cannedGhLogin(gitAnswers), resolve: madeUpPath, denylist: noDenylist },
      );
      assert.equal(stderr, '');
      assert.equal(exitCode, 0);
      assert.match(stdout, /^#12 brewing: roaster/);
      assert.deepEqual(calls, [
        {
          file: 'git',
          args: ['rev-parse', '--verify', '--end-of-options', `${short}^{commit}`],
          cwd: clone(),
        },
      ]);
      const reader = openSqliteEventStore(store, { readOnly: true });
      try {
        const rewound = reader
          .eventsAfter(before)
          .map(({ event }) => event)
          .filter((event) => event.type === 'batch.rewound');
        assert.deepEqual(
          rewound.map((event) => event.shas),
          [{ 'acme/web': full }],
        );
      } finally {
        reader.close();
      }
    });
  });

  it("finds a kept branch's clone from the files, and says when they name none", async () => {
    writeFileSync(join(brewery.path, 'foedrum.jsonc'), config());
    const step = { batchId: '11-1', stepId: 'brew', attempt: 1 };
    const writer = openSqliteEventStore(store);
    writer.withTransaction((tx) => {
      for (const event of [
        {
          type: 'batch.ordered',
          batchId: '11-1',
          order: { issue: 11 },
          routeBy: '2026-12-31T00:00:00.000Z',
        },
        { type: 'step.scheduled', ...step, deadlineAt: '2026-12-31T00:00:00.000Z' },
        {
          type: 'step.started',
          at: '2026-10-15T12:00:00.000Z',
          ...step,
          worktree: {
            repo: 'acme/web',
            path: join(brewery.path, 'attempts', '11-1', 'brew', '1'),
            branch: 'foedrum/11-1/brew/1',
            commit: 'a'.repeat(40),
          },
        },
        {
          type: 'step.finished',
          at: '2026-10-15T12:00:00.000Z',
          ...step,
          outcome: { kind: 'succeeded', output: {} },
        },
        {
          type: 'batch.cancelled',
          at: '2026-10-15T12:00:00.000Z',
          batchId: '11-1',
          by: 'ann',
          via: 'terminal',
        },
      ] as const) {
        tx.append(event);
      }
    });
    writer.close();
    const { exitCode, stdout, stderr } = await foedrum('status');
    assert.equal(stderr, '');
    assert.equal(exitCode, 0);
    assert.match(
      stdout,
      /foedrum\/11-1\/brew\/1 {2}not read: no clone for acme\/web in foedrum\.jsonc and \.foedrum\/local\.jsonc\n/,
    );
  });

  // The git of the factory is the one `exec` gives here too (ADR 0092): the branch is read by a
  // fake that starts nothing, in a clone that is only a path, and the command lines it was asked are
  // the ones the line is built from.
  it('lists a kept branch from the git the factory passes on, in the clone local.jsonc names (ADR 0092)', async () => {
    const clone = join(brewery.path, 'clones', 'web');
    const start = 'a'.repeat(40);
    const tip = 'b'.repeat(40);
    const branch = 'foedrum/11-1/brew/1';
    writeFileSync(join(brewery.path, 'foedrum.jsonc'), config());
    writeFileSync(
      join(brewery.path, '.foedrum', 'local.jsonc'),
      JSON.stringify({ clones: { 'acme/web': clone } }),
    );
    const step = { batchId: '11-1', stepId: 'brew', attempt: 1 };
    const writer = openSqliteEventStore(store);
    writer.withTransaction((tx) => {
      for (const event of [
        {
          type: 'batch.ordered',
          batchId: '11-1',
          order: { issue: 11 },
          routeBy: '2026-12-31T00:00:00.000Z',
        },
        { type: 'step.scheduled', ...step, deadlineAt: '2026-12-31T00:00:00.000Z' },
        {
          type: 'step.started',
          at: '2026-10-15T12:00:00.000Z',
          ...step,
          worktree: {
            repo: 'acme/web',
            path: join(brewery.path, 'attempts', '11-1', 'brew', '1'),
            branch,
            commit: start,
          },
        },
        {
          type: 'step.finished',
          at: '2026-10-15T12:00:00.000Z',
          ...step,
          outcome: { kind: 'succeeded', output: {} },
        },
        {
          type: 'batch.cancelled',
          at: '2026-10-15T12:00:00.000Z',
          batchId: '11-1',
          by: 'ann',
          via: 'terminal',
        },
      ] as const) {
        tx.append(event);
      }
    });
    writer.close();
    const calls: { file: string; args: readonly string[]; cwd: string | undefined }[] = [];
    const gitAnswers: ExecProcess = async (file, args, options) => {
      const line = `${file} ${args.join(' ')}`;
      const answer =
        file === 'git' && args[0] === 'rev-parse'
          ? `${tip}\n`
          : file === 'git' && args[0] === 'rev-list'
            ? '2\n'
            : undefined;
      if (answer === undefined) throw new Error(`${line} has no answer`);
      calls.push({ file, args, cwd: options?.cwd });
      return { exitCode: 0, stdout: answer, stderr: '', output: answer };
    };

    const { exitCode, stdout, stderr } = await cliFromCheckout(['status'], brewery.path, {
      exec: cannedGhLogin(gitAnswers),
      resolve: madeUpPath,
      denylist: noDenylist,
      checkout: () => undefined,
    });

    assert.equal(stderr, '');
    assert.equal(exitCode, 0);
    // The whole line, as text: the clone's path may hold regex characters.
    assert.ok(
      stdout
        .split('\n')
        .includes(
          `  11-1  ${branch}  2 commits past the start  in ${clone}: git branch -D ${branch}`,
        ),
      stdout,
    );
    assert.deepEqual(calls, [
      {
        file: 'git',
        args: ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`],
        cwd: clone,
      },
      { file: 'git', args: ['rev-list', '--count', `${start}..${tip}`], cwd: clone },
    ]);
  });
});
