// The check step of the guest-tasting recipe, run by the real check runner on fake process runners:
// a failed check goes on, to the checks after it and to the Tasters, since a stranger's pull request
// is reviewed whatever its checks say; and its head never runs where nothing sandboxes it, so the
// step ends blocked on the environment before the repository's setup, at the permissions-only
// level and on native Windows. The batches of other recipes keep stopping at a failed check and
// running where they did.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createCheckRunner } from '../../src/checks/check-runner.ts';
import type { RepositoryChecks } from '../../src/checks/gravity.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes, type StepChecks } from '../../src/engine/recipe-files.ts';
import type { ExecProcess, ExecResult } from '../../src/platform/processes.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { CheckRef } from '../../src/schemas/recipe.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { APPROVED_HEAD, claimOrigin } from '../helpers/pull-request-claim.ts';

const now = new Date('2026-12-18T12:00:00.000Z');
const deadlineAt = '2026-12-18T12:30:00.000Z';
const env = { base: { PATH: '/usr/bin' }, forced: { npm_config_ignore_scripts: 'true' } };
const limits = { outDoc: { file: 'out.md', schema: undefined as never } };
const batchId = 'web-7';
const worktree = join('/work', 'acme.web', 'attempts', batchId, 'check', '1');

/** What the repository's five checks run as. */
const commands = {
  build: 'npm run build',
  typecheck: 'npm run typecheck',
  lint: 'npm run lint',
  format: 'npm run format',
  test: 'npm test',
} as const;
const repository: RepositoryChecks = { ...commands };

const loadedDefaults = () => {
  const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  return loaded;
};

/** The guest-tasting recipe's check step, and the checks it names, as the defaults ship them. */
const guestCheckStep = () => {
  const loaded = loadedDefaults();
  const recipe = loaded.recipes.find('guest-tasting');
  assert.ok(recipe !== undefined, 'the defaults ship no recipe guest-tasting');
  const stepId = recipe.steps.find((id) => loaded.checks.find('guest-tasting', id) !== undefined);
  assert.ok(stepId !== undefined, 'guest-tasting has no check step');
  const refs = loaded.checks.find('guest-tasting', stepId) ?? [];
  const names = refs.flatMap((ref) => (typeof ref === 'string' ? [ref] : []));
  assert.equal(names.length, refs.length, 'a default recipe names its checks');
  return { checks: loaded.checks, stepId, names };
};

/** A batch's events: ordered, routed to `recipe`, and `stepId` started in its worktree. */
const eventsOf = (recipe: string, stepId: string, claimed: boolean, repo = 'acme/web'): Event[] => [
  eventBuilders['batch.ordered']({
    batchId,
    order: { issue: 7, repo },
    routeBy: deadlineAt,
    ...(claimed ? { claimedPullRequest: claimOrigin(APPROVED_HEAD) } : {}),
  }),
  recipeChosenBy.label({ batchId, recipe, reason: 'the label named it' }),
  eventBuilders['step.scheduled']({ batchId, stepId, attempt: 1, deadlineAt }),
  eventBuilders['step.started']({
    batchId,
    stepId,
    attempt: 1,
    at: now.toISOString(),
    worktree: {
      repo,
      path: worktree,
      branch: `foedrum/${batchId}/${stepId}/1`,
      commit: APPROVED_HEAD,
    },
  }),
];

/** A process runner that answers as scripted by command line, and records what it ran in `calls`. */
const fakeExec = (name: string, calls: string[], scripts: Record<string, Partial<ExecResult>>) => {
  const exec: ExecProcess = (file) => {
    calls.push(`${name} ${file}`);
    const script = scripts[file] ?? {};
    const output = script.output ?? '';
    return Promise.resolve({ exitCode: 0, stdout: output, stderr: '', output, ...script });
  };
  return exec;
};

interface RunOptions {
  recipe: string;
  stepId: string;
  claimed: boolean;
  checks: StepChecks;
  scripts?: Record<string, Partial<ExecResult>>;
  platform?: NodeJS.Platform;
  sandbox?: boolean;
}

/** One attempt of the check step, with a setup that always passes. */
const run = async ({
  recipe,
  stepId,
  claimed,
  checks,
  scripts = {},
  platform = 'linux',
  sandbox,
}: RunOptions) => {
  const calls: string[] = [];
  const events = eventsOf(recipe, stepId, claimed);
  const runner = createCheckRunner({
    state: () => fold(events),
    checks,
    repositoryChecks: () => repository,
    testReport: () => undefined,
    exec: fakeExec('check', calls, scripts),
    setup: {
      of: () => ({ command: 'npm ci', timeout: '10m' }),
      exec: fakeExec('setup', calls, {}),
    },
    git: () => Promise.reject(new Error('a check step reads no commits')),
    clone: () => {
      throw new Error('a check step reads no commits');
    },
    env,
    clock: () => now,
    platform,
    ...(sandbox === undefined ? {} : { sandbox }),
  });
  const end = await runner.start({ ref: { batchId, stepId, attempt: 1 }, limits }).ended;
  return { calls, end };
};

/** The guest recipe's check step on a claimed pull request's batch. */
const guestRun = async (more: Partial<RunOptions> = {}) => {
  const { checks, stepId } = guestCheckStep();
  return run({ recipe: 'guest-tasting', stepId, claimed: true, checks, ...more });
};

/** The `pale` recipe's one check step `green`, of the batches that are no guest's. */
const paleChecks = (refs: readonly CheckRef[]): StepChecks => ({
  find: (recipe, stepId) => (recipe === 'pale' && stepId === 'green' ? refs : undefined),
  any: () => true,
  proves: () => undefined,
  redProof: () => undefined,
});
const paleRun = (more: Partial<RunOptions> = {}) =>
  run({
    recipe: 'pale',
    stepId: 'green',
    claimed: false,
    checks: paleChecks(['typecheck', 'test', 'lint']),
    ...more,
  });

describe('the check step of guest-tasting: a failed check goes on', () => {
  it('runs every check the step names after the first one failed', async () => {
    const { names } = guestCheckStep();
    assert.ok(names.length >= 2, `the step names ${names.length} check`);
    const [failing] = names;
    assert.ok(failing !== undefined);
    const { calls } = await guestRun({
      sandbox: true,
      scripts: { [commands[failing]]: { exitCode: 1, output: 'not ok 1\n' } },
    });
    assert.deepEqual(
      calls.filter((call) => call.startsWith('check ')),
      names.map((name) => `check ${commands[name]}`),
    );
  });

  it('ends the step so the batch goes on, with each failed check read as it failed', async () => {
    const { names } = guestCheckStep();
    const [failing] = names;
    assert.ok(failing !== undefined);
    const { end } = await guestRun({
      sandbox: true,
      scripts: { [commands[failing]]: { exitCode: 1, output: 'not ok 1\n' } },
    });
    assert.equal(end.ending.kind, 'succeeded');
    assert.deepEqual(
      end.readings?.filter((reading) => 'exitCode' in reading && reading.exitCode !== 0),
      [
        {
          result: 'exited',
          check: failing,
          command: commands[failing],
          durationMs: 0,
          exitCode: 1,
          tail: 'not ok 1\n',
        },
      ],
    );
  });

  it('reads every check when several fail, each with its own exit code', async () => {
    const { names } = guestCheckStep();
    const scripts = Object.fromEntries(
      names.map((name, index) => [commands[name], { exitCode: index + 1 }]),
    );
    const { end } = await guestRun({ sandbox: true, scripts });
    assert.equal(end.ending.kind, 'succeeded');
    assert.deepEqual(
      end.readings?.flatMap((reading) =>
        'check' in reading && 'exitCode' in reading ? [[reading.check, reading.exitCode]] : [],
      ),
      names.map((name, index) => [name, index + 1]),
    );
  });

  it('still stops the step of another recipe at its first failed check, ending it failed: regression test', async () => {
    const { calls, end } = await paleRun({
      scripts: { [commands.test]: { exitCode: 1, output: 'not ok 1\n' } },
    });
    assert.deepEqual(
      calls.filter((call) => call.startsWith('check ')),
      [`check ${commands.typecheck}`, `check ${commands.test}`],
    );
    assert.equal(end.ending.kind, 'failed');
  });
});

describe('the check step of guest-tasting: blocked before the setup where nothing sandboxes it', () => {
  const blocked = (end: Awaited<ReturnType<typeof run>>['end']) => {
    assert.equal(end.ending.kind, 'blocked');
    assert.equal(end.ending.kind === 'blocked' ? end.ending.blockerKind : undefined, 'environment');
    assert.match(end.ending.kind === 'blocked' ? end.ending.summary : '', /sandbox/i);
  };

  it('on native Windows, runs neither the setup nor a check', async () => {
    const { calls, end } = await guestRun({ platform: 'win32', sandbox: true });
    blocked(end);
    assert.deepEqual(calls, []);
  });

  it('at the permissions-only level, runs neither the setup nor a check', async () => {
    const { calls, end } = await guestRun({ sandbox: false });
    blocked(end);
    assert.deepEqual(calls, []);
  });

  it('on native Windows at the permissions-only level, runs neither the setup nor a check', async () => {
    const { calls, end } = await guestRun({ platform: 'win32', sandbox: false });
    blocked(end);
    assert.deepEqual(calls, []);
  });

  it('still runs the setup, then the checks, on Linux at the sandboxed level, where the head is sandboxed', async () => {
    const { names } = guestCheckStep();
    const { calls, end } = await guestRun({ platform: 'linux', sandbox: true });
    assert.deepEqual(calls, ['setup npm ci', ...names.map((name) => `check ${commands[name]}`)]);
    assert.equal(end.ending.kind, 'succeeded');
  });

  it('runs the setup and the checks of another recipe on native Windows: regression test', async () => {
    const { calls, end } = await paleRun({ platform: 'win32', sandbox: false });
    assert.deepEqual(calls, [
      'setup npm ci',
      `check ${commands.typecheck}`,
      `check ${commands.test}`,
      `check ${commands.lint}`,
    ]);
    assert.equal(end.ending.kind, 'succeeded');
  });

  it('runs the setup and the checks of another recipe at the permissions-only level: regression test', async () => {
    const { calls, end } = await paleRun({ platform: 'linux', sandbox: false });
    assert.equal(calls[0], 'setup npm ci');
    assert.equal(calls.length, 4);
    assert.equal(end.ending.kind, 'succeeded');
  });
});
