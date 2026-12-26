// The `foedrum` command line through runCli with fake facts and an in-memory event store: the
// command registry, argument errors, and each command's output as a snapshot (cli.test.ts.snapshot; `node --test --test-update-snapshots` rewrites it, so review the diff).
// doctor's facts from the real tools' recorded answers are in doctor-facts.test.ts.

import assert from 'node:assert/strict';
import { join, sep } from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { commands } from '../../src/cli/commands.ts';
import { type CliContext, type CliResult, runCli } from '../../src/cli/run.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import { breweryConfig, repositoryConfig } from '../helpers/brewery-config.ts';
import { linux, ran, windows } from '../helpers/doctor-facts.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

const cwd = join(sep, 'work', 'brewery');
const storePath = join(cwd, '.foedrum', 'index.db');

// The same text on every platform: the store's path is the one thing built with node:path.
const normalise = (text: string): string =>
  text.replaceAll(storePath, '<brewery>/.foedrum/index.db');

const snapshot = (t: TestContext, text: string): void =>
  t.assert.snapshot(normalise(text), { serializers: [(value) => String(value)] });

const storeWith = (events: readonly Event[]): EventStore => {
  const store = openSqliteEventStore(':memory:');
  store.withTransaction((tx) => {
    for (const event of events) tx.append(event);
  });
  // A serve drives this Brewery, so no line above the batches says that none does.
  return { ...store, serveSeen: () => new Date(D1) };
};

// A store whose close is counted instead of done, so the test can still read it afterwards.
const watchedStore = (events: readonly Event[]) => {
  const inner = storeWith(events);
  let closed = 0;
  const store: EventStore = {
    ...inner,
    close: () => {
      closed++;
    },
  };
  const afterRun = () => {
    const lastEventId = inner.lastEventId();
    inner.close();
    return { closed, lastEventId };
  };
  return { store, afterRun };
};

/** A foedrum.jsonc with room for every order, so no limit line comes above the board. */
const roomy = (): BreweryConfig =>
  ({
    ...BreweryConfig.parse(breweryConfig({ repositories: {} })),
    openOrders: 20,
  }) as BreweryConfig;

const context = (overrides: Partial<CliContext> = {}): CliContext => ({
  cwd,
  gatherDoctorFacts: async () => linux(),
  openStore: () => undefined,
  openWritableStore: () => undefined,
  recipes: () => ({ find: () => undefined }),
  brewers: () => assert.fail('no brewer files to read'),
  lenses: () => assert.fail('no lens files to read'),
  user: () => 'ada',
  surface: 'terminal',
  now: () => new Date(D1),
  zone: () => 'UTC',
  readKeptBranches: async () => assert.fail('no kept branch to read'),
  resolveRewindCommits: async () => assert.fail('no commit to resolve'),
  config: () => assert.fail('no foedrum.jsonc to read'),
  claims: () => assert.fail('no claim host to reach'),
  queue: () => assert.fail('no queue to read'),
  serve: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
  brew: async () => assert.fail('no brew here'),
  watch: async () => assert.fail('no watch here'),
  resume: async () => assert.fail('no session to resume'),
  applyEffects: async () => [],
  driverRuns: () => true,
  setupProblems: async () => [],
  init: async () => assert.fail('no init here'),
  version: () => assert.fail('no version here'),
  env: {},
  ...overrides,
});

const run = (argv: string[], overrides: Partial<CliContext> = {}): Promise<CliResult> =>
  runCli(argv, context(overrides));

// A command line error: exit 2, one line on stderr, nothing on stdout.
const assertUsageError = (result: CliResult, line: string): void => {
  assert.deepEqual(result, { exitCode: 2, stdout: '', stderr: `${line}\n` });
};

const D1 = '2026-10-15T10:00:00.000Z';
const D2 = '2026-10-15T12:00:00.000Z';
const REMIND = '2026-10-17T09:00:00.000Z';
const SHA = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

// The events below take the builders' defaults: an order is routed by 2026-12-31 00:00 UTC, and
// an attempt is the first, started and finished at 2026-10-15 12:00 UTC.
const succeeded: StepOutcome = { kind: 'succeeded', output: {} };

// A batch in every lane, with every reason a batch waits or is Stuck. Store ids are positions + 1.
const brewery: Event[] = [
  eventBuilders['batch.ordered']({ batchId: '11-1', order: { issue: 11 } }),
  // 12-1: brewing, after a failed and a succeeded plan; ids 2 to 12.
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 } }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'feature', reason: 'label recipe:feature' }),
  eventBuilders['step.scheduled']({ batchId: '12-1', stepId: 'plan', deadlineAt: D1 }),
  eventBuilders['step.started']({ batchId: '12-1', stepId: 'plan' }),
  eventBuilders['step.finished']({
    batchId: '12-1',
    stepId: 'plan',
    outcome: { kind: 'failed', retryable: true, reason: 'the out doc is missing' },
  }),
  eventBuilders['step.scheduled']({ batchId: '12-1', stepId: 'plan', attempt: 2, deadlineAt: D1 }),
  eventBuilders['step.started']({ batchId: '12-1', stepId: 'plan', attempt: 2 }),
  eventBuilders['step.finished']({
    batchId: '12-1',
    stepId: 'plan',
    attempt: 2,
    outcome: succeeded,
  }),
  eventBuilders['step.scheduled']({ batchId: '12-1', stepId: 'implement', deadlineAt: D2 }),
  eventBuilders['step.started']({ batchId: '12-1', stepId: 'implement' }),
  eventBuilders['effect.applied']({
    key: JSON.stringify(['12-1', 'implement', 1, 'push']),
    result: { commit: SHA },
  }),
  eventBuilders['batch.ordered']({ batchId: '13-1', order: { issue: 13 } }),
  eventBuilders['batch.waiting']({
    batchId: '13-1',
    on: { kind: 'release', repo: 'acme/lib', package: '@acme/lib', minVersion: '2.4.0' },
    remindAt: REMIND,
  }),
  // 14-1: a sub-order batch rewound after its deadline passed; ids 15 to 19.
  eventBuilders['batch.ordered']({ batchId: '14-1', order: { issue: 14 }, parentBatchId: '12-1' }),
  recipeChosenBy.human({
    batchId: '14-1',
    recipe: 'bugfix',
    reason: 'a smaller fix will do',
    by: 'alice',
    via: 'terminal',
  }),
  eventBuilders['step.scheduled']({ batchId: '14-1', stepId: 'plan', deadlineAt: D1 }),
  eventBuilders['batch.stuck']({
    batchId: '14-1',
    reason: { kind: 'deadline_passed', stepId: 'plan', deadlineAt: D1 },
    options: ['retry', 'rewind', 'cancel'],
    remindAt: REMIND,
  }),
  eventBuilders['batch.rewound']({
    batchId: '14-1',
    toStepId: 'plan',
    by: 'alice',
    via: 'plugin',
    shas: { 'acme/app': SHA },
  }),
  eventBuilders['batch.ordered']({ batchId: '15-1', order: { issue: 15 } }),
  eventBuilders['batch.stuck']({
    batchId: '15-1',
    reason: {
      kind: 'needs_input',
      stepId: 'plan',
      questions: [
        {
          q: 'Which database?',
          options: ['sqlite', 'postgres'],
          recommended: 'sqlite',
          whyBlocking: 'The schema depends on it',
        },
      ],
    },
    options: ['retry', 'cancel'],
    remindAt: REMIND,
  }),
  eventBuilders['batch.ordered']({ batchId: '16-1', order: { issue: 16 } }),
  eventBuilders['batch.on_tap']({
    batchId: '16-1',
    pullRequests: ['https://github.com/acme/app/pull/7'],
  }),
  eventBuilders['batch.ordered']({ batchId: '17-1', order: { issue: 17 } }),
  eventBuilders['batch.cancelled']({ batchId: '17-1', by: 'bob', via: 'comment' }),
  eventBuilders['batch.ordered']({ batchId: '18-1', order: { issue: 18 } }),
  eventBuilders['batch.waiting']({
    batchId: '18-1',
    on: { kind: 'merge', pullRequest: 'https://github.com/acme/app/pull/8' },
    remindAt: REMIND,
  }),
  eventBuilders['batch.ordered']({ batchId: '19-1', order: { issue: 19 } }),
  eventBuilders['batch.waiting']({
    batchId: '19-1',
    on: { kind: 'sibling', batchId: '13-1' },
    remindAt: REMIND,
  }),
  eventBuilders['batch.ordered']({ batchId: '20-1', order: { issue: 20 } }),
  eventBuilders['batch.stuck']({
    batchId: '20-1',
    reason: {
      kind: 'blocked',
      stepId: 'review',
      blockerKind: 'environment',
      summary: 'denied Bash(curl)',
    },
    options: ['retry', 'cancel'],
    remindAt: REMIND,
  }),
  eventBuilders['batch.ordered']({ batchId: '21-1', order: { issue: 21 } }),
  eventBuilders['batch.stuck']({
    batchId: '21-1',
    reason: { kind: 'attempts_exhausted', stepId: 'test', attempts: 3, lastReason: 'tests fail' },
    options: ['retry', 'cancel'],
    remindAt: REMIND,
  }),
  eventBuilders['batch.ordered']({ batchId: '22-1', order: { issue: 22 } }),
  eventBuilders['batch.stuck']({
    batchId: '22-1',
    reason: { kind: 'waiting_for_session', stepId: 'analyze' },
    options: ['retry', 'cancel'],
    remindAt: REMIND,
  }),
  eventBuilders['batch.ordered']({ batchId: '23-1', order: { issue: 23 } }),
  eventBuilders['batch.stuck']({
    batchId: '23-1',
    reason: {
      kind: 'stalled',
      stepId: 'implement',
      lastProgressAt: '2026-10-15T11:00:00.000Z',
      turnsWithoutProgress: 12,
    },
    options: ['retry', 'cancel'],
    remindAt: REMIND,
  }),
  eventBuilders['batch.ordered']({ batchId: '24-1', order: { issue: 24 } }),
  eventBuilders['batch.stuck']({
    batchId: '24-1',
    reason: { kind: 'deadline_passed', stepId: 'plan', deadlineAt: D1 },
    options: ['retry', 'cancel'],
    remindAt: REMIND,
  }),
  eventBuilders['batch.ordered']({ batchId: '25-1', order: { issue: 25 } }),
  eventBuilders['batch.stuck']({
    batchId: '25-1',
    reason: { kind: 'routing', deadlineAt: D1 },
    options: ['retry', 'cancel'],
    remindAt: REMIND,
  }),
];

// The fold refuses it: an attempt that was never scheduled starts.
const invalidLog: Event[] = [
  eventBuilders['batch.ordered']({ batchId: '11-1', order: { issue: 11 } }),
  eventBuilders['step.started']({ batchId: '11-1', stepId: 'plan' }),
];

describe('foedrum: the command line', () => {
  it('lists the commands for --help and -h', async (t) => {
    const help = await run(['--help']);
    assert.equal(help.exitCode, 0);
    assert.equal(help.stderr, '');
    snapshot(t, help.stdout);
    assert.deepEqual(await run(['-h']), help);
    // The options every command of the registry takes.
    assert.match(
      help.stdout,
      /^Every command takes --via <plugin\|terminal> and --as <name> but serve:/m,
    );
  });

  it('shows in --help the exact form of an answer for each stop, each with --note', async () => {
    const { stdout } = await run(['--help']);
    for (const line of [
      'foedrum answer <issue> "<answer 1>" "<answer 2>" [--note "<text>"]',
      'foedrum answer <issue> fix <numbers> ignore <numbers> [--note "<text>"]',
      'foedrum answer <issue> fix all [--note "<text>"]',
      'foedrum answer <issue> 1,3 [--note "<text>"]',
      'foedrum answer <issue> none [--note "<text>"]',
    ]) {
      assert.ok(stdout.includes(line), `${line} is not in:\n${stdout}`);
    }
  });

  it('shows in --help the three answers of a stop on a secret, which take no note', async () => {
    const { stdout } = await run(['--help']);
    const lines = stdout.split('\n');
    const at = lines.findIndex((line) =>
      /^ {2}secret {6}foedrum answer <issue> continue$/.test(line),
    );
    assert.ok(at > 0, `no secret row in:\n${stdout}`);
    assert.deepStrictEqual(lines.slice(at, at + 3), [
      '  secret      foedrum answer <issue> continue',
      '              foedrum answer <issue> keep',
      '              foedrum answer <issue> stop',
    ]);
    assert.ok(!lines.slice(at, at + 3).some((line) => line.includes('--note')), stdout);
  });

  it("foedrum --version prints the package's version", async () => {
    const { exitCode, stdout, stderr } = await run(['--version'], { version: () => '1.2.3' });
    assert.deepEqual(
      { exitCode, version: stdout.split('\n')[0], stderr },
      { exitCode: 0, version: '1.2.3', stderr: '' },
    );
  });

  it('foedrum --version prints the version alone on its first line, then the copyright and the source', async () => {
    assert.deepEqual(await run(['--version'], { version: () => '1.2.3' }), {
      exitCode: 0,
      stdout:
        '1.2.3\n' +
        'Copyright (C) 2026 Edwin Bekaert. AGPL-3.0, no warranty.\n' +
        'Source: https://github.com/EdwinBekaert/foedrum\n',
      stderr: '',
    });
  });

  it('foedrum --help ends with the copyright and the source', async () => {
    const { stdout } = await run(['--help']);
    assert.ok(
      stdout.endsWith(
        '\n\nCopyright (C) 2026 Edwin Bekaert. AGPL-3.0, no warranty.\n' +
          'Source: https://github.com/EdwinBekaert/foedrum\n',
      ),
      stdout,
    );
  });

  it('runs foedrum serve through its context, with its exit code (ADR 0063)', async () => {
    const result = { exitCode: 1, stdout: '', stderr: 'foedrum serve: no brewery\n' };
    let served = 0;
    const serve = async () => {
      served++;
      return result;
    };
    assert.deepEqual(await run(['serve'], { serve }), result);
    assert.equal(served, 1);
  });

  it('runs foedrum init through its context, with no argument (ADR 0199)', async () => {
    const result = { exitCode: 1, stdout: '', stderr: '' };
    let ran = 0;
    const init = async () => {
      ran++;
      return result;
    };
    assert.deepEqual(await run(['init'], { init }), result);
    assert.equal(ran, 1);
    assertUsageError(
      await run(['init', 'now'], { init }),
      'foedrum init: unexpected argument "now"',
    );
    const command = commands.find(({ name }) => name === 'init');
    assert.equal(command?.changesState, false);
  });

  it('gives foedrum init its answers as options, repeated ones as lists, and carries it in the plugin (ADR 0212)', async () => {
    const inputs: unknown[] = [];
    const init = async (input: unknown) => {
      inputs.push(input);
      return { exitCode: 0, stdout: '', stderr: '' };
    };
    const argv = [
      'init',
      '--create',
      'y',
      '--folder',
      '../brewery',
      '--brewery',
      'acme/brewery',
      '--existing',
      'n',
      '--visibility',
      'private',
      '--targets',
      'acme/web acme/api',
      '--alias',
      'acme/web=web',
      '--alias',
      'acme/api=api',
      '--use-checks',
      'acme/web=y',
      '--check',
      'acme/api:build=make',
      '--change',
      '.gitignore=n',
      '--label',
      'acme/web=y',
      '--push',
      'y',
      '--shim',
      '1',
      '--repoint',
      'n',
      '--no-input',
      '--via',
      'plugin',
    ];
    assert.equal((await run(argv, { init })).exitCode, 0);
    assert.deepStrictEqual(inputs, [
      {
        command: 'init',
        create: 'y',
        folder: '../brewery',
        brewery: 'acme/brewery',
        existing: 'n',
        visibility: 'private',
        targets: 'acme/web acme/api',
        alias: ['acme/web=web', 'acme/api=api'],
        'use-checks': ['acme/web=y'],
        check: ['acme/api:build=make'],
        change: ['.gitignore=n'],
        label: ['acme/web=y'],
        push: 'y',
        shim: '1',
        repoint: 'n',
        'no-input': true,
      },
    ]);
    assert.equal(commands.find(({ name }) => name === 'init')?.terminalOnly, undefined);
  });

  it('runs foedrum resume through its context, with or without its step (ADR 0126)', async () => {
    const inputs: unknown[] = [];
    const resume = async (input: unknown) => {
      inputs.push(input);
      return { exitCode: 3, stdout: '', stderr: '' };
    };
    const openStore = () =>
      storeWith([eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 } })]);
    assert.equal((await run(['resume', '12'], { resume, openStore })).exitCode, 3);
    assert.equal((await run(['resume', '12', 'plan#2'], { resume, openStore })).exitCode, 3);
    assert.deepEqual(inputs, [
      { batch: '12-1', step: undefined },
      { batch: '12-1', step: 'plan#2' },
    ]);
    assertUsageError(
      await run(['resume', '12', 'plan', 'now'], { resume }),
      'foedrum resume: unexpected argument "now"',
    );
    assertUsageError(await run(['resume'], { resume }), 'foedrum resume: missing <issue>');
  });

  it('refuses an argument to foedrum serve, which takes none', async () => {
    assertUsageError(await run(['serve', 'now']), 'foedrum serve: unexpected argument "now"');
    assertUsageError(await run(['serve', '--now']), 'foedrum serve: unknown option "--now"');
    // --via is the registry's commands'.
    assertUsageError(
      await run(['serve', '--via', 'plugin']),
      'foedrum serve: unknown option "--via"',
    );
  });

  it('refuses --as to foedrum serve, as it refuses --via', async () => {
    assertUsageError(
      await run(['serve', '--as', 'foedrum-consultant']),
      'foedrum serve: unknown option "--as"',
    );
  });

  it('offers no batch id in any command summary or terminal-only reason (ADR 0450)', () => {
    const retry = commands.find(({ name }) => name === 'retry');
    assert.match(retry?.terminalOnly ?? '', /run as foedrum <option> <issue>/);
    for (const { name, summary, terminalOnly } of commands) {
      for (const text of [summary, terminalOnly ?? '']) {
        assert.doesNotMatch(text, /batch id|run as: line/, name);
      }
    }
  });

  it('lists the commands for --help after a command', async () => {
    assert.deepEqual(await run(['replay', '--help']), await run(['--help']));
  });

  it('refuses a missing command', async () => {
    assertUsageError(
      await run([]),
      'foedrum: no command given; run foedrum --help for the commands',
    );
  });

  it('refuses an unknown command', async () => {
    assertUsageError(
      await run(['pour', '13']),
      'foedrum: unknown command "pour"; run foedrum --help for the commands',
    );
  });

  it('refuses an unknown option before the command', async () => {
    assertUsageError(
      await run(['--verbose', 'status']),
      'foedrum: unknown option "--verbose"; run foedrum --help for the commands',
    );
  });

  it('refuses an unknown option of a command, long or short', async () => {
    assertUsageError(await run(['status', '--json']), 'foedrum status: unknown option "--json"');
    assertUsageError(await run(['doctor', '-v']), 'foedrum doctor: unknown option "-v"');
    assertUsageError(
      await run(['replay', '12', '--batch=12']),
      'foedrum replay: unknown option "--batch"',
    );
  });

  it('refuses an argument a command does not take', async () => {
    assertUsageError(
      await run(['status', '11', 'now']),
      'foedrum status: unexpected argument "now"',
    );
    assertUsageError(await run(['replay', '12', '14']), 'foedrum replay: unexpected argument "14"');
  });

  it('refuses a missing argument', async () => {
    assertUsageError(await run(['replay']), 'foedrum replay: missing <issue>');
  });

  it('refuses an argument its command schema rejects, with the reason', async () => {
    assertUsageError(
      await run(['replay', 'B1']),
      'foedrum replay: invalid <issue> "B1": Must be <alias>#<n> of a target repository, or #<n> of the Brewery',
    );
  });

  it('takes what follows -- as arguments', async () => {
    assertUsageError(
      await run(['replay', '--', '-1']),
      'foedrum replay: invalid <issue> "-1": Must be <alias>#<n> of a target repository, or #<n> of the Brewery',
    );
  });
});

describe('foedrum doctor', () => {
  it('reports every tool and a sandbox on Linux, and exits 0', async (t) => {
    const result = await run(['doctor'], { gatherDoctorFacts: async () => linux() });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, '');
    snapshot(t, result.stdout);
  });

  it('reports permissions only on native Windows, recommends WSL2, and exits 0', async (t) => {
    const result = await run(['doctor'], { gatherDoctorFacts: async () => windows });
    assert.equal(result.exitCode, 0);
    snapshot(t, result.stdout);
  });

  it('reports what is missing, and exits 1 when a required tool is', async (t) => {
    const facts = linux({ claude: undefined, bwrap: undefined });
    const result = await run(['doctor'], { gatherDoctorFacts: async () => facts });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, '');
    snapshot(t, result.stdout);
  });

  it('opens no event store', async () => {
    let opened = 0;
    await run(['doctor'], {
      openStore: () => {
        opened++;
        return undefined;
      },
    });
    assert.equal(opened, 0);
  });
});

describe('foedrum status', () => {
  it('opens the event store in .foedrum of the working directory', async () => {
    const opened: string[] = [];
    await run(['status'], {
      openStore: (path) => {
        opened.push(path);
        return storeWith([]);
      },
    });
    assert.deepEqual(opened, [storePath]);
  });

  it('says there are no batches yet in a Brewery without an event store', async () => {
    assert.deepEqual(await run(['status']), {
      exitCode: 0,
      stdout: 'No batches yet.\n',
      stderr: '',
    });
  });

  it('says there are no batches in an empty store', async () => {
    assert.deepEqual(await run(['status'], { openStore: () => storeWith([]) }), {
      exitCode: 0,
      stdout: 'No batches.\n',
      stderr: '',
    });
  });

  it('lists every batch with its issue, lane and what it waits for', async (t) => {
    const result = await run(['status', '--all'], {
      openStore: () => storeWith(brewery),
      config: roomy,
    });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, '');
    snapshot(t, result.stdout);
  });

  // The Brewery above with a second batch finished: 11-1 is cancelled too.
  const withTwoFinished: Event[] = [
    ...brewery,
    eventBuilders['batch.cancelled']({ batchId: '11-1', by: 'ann', via: 'terminal' }),
  ];

  it('lists the open batches by default, and says under them how many finished', async () => {
    const result = await run(['status'], {
      openStore: () => storeWith(withTwoFinished),
      config: roomy,
    });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, '');
    const lines = result.stdout.split('\n');
    assert.equal(lines[0], '13 batches');
    const ids = lines.flatMap((line) => /^ {2}(\d+-\d+) /.exec(line)?.[1] ?? []);
    assert.deepEqual(
      ids,
      ['12', '13', '14', '15', '16', '18', '19', '20', '21', '22', '23', '24', '25'].map(
        (issue) => `${issue}-1`,
      ),
    );
    assert.equal(lines.at(-2), '2 finished batches (foedrum status --all)');
  });

  it('lists the batches that wait for you by default, Stuck ones included, beside the finished line', async () => {
    const result = await run(['status'], {
      openStore: () => storeWith(withTwoFinished),
      config: roomy,
    });
    assert.match(result.stdout, /^ {2}15-1 +#15 +waiting for you +answer a question/m);
    assert.match(result.stdout, /^ {2}21-1 +#21 +waiting for you +look at a failure/m);
    assert.match(result.stdout, /^2 finished batches \(foedrum status --all\)$/m);
  });

  it('foedrum status --all lists the finished batches too, and says nothing of how many finished', async () => {
    const result = await run(['status', '--all'], {
      openStore: () => storeWith(withTwoFinished),
      config: roomy,
    });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, '');
    assert.match(result.stdout, /^15 batches\n/);
    assert.match(result.stdout, /^ {2}11-1 +#11 +done +cancelled/m);
    assert.match(result.stdout, /^ {2}17-1 +#17 +done +cancelled/m);
    assert.doesNotMatch(result.stdout, /finished/);
  });

  it('foedrum status --all says there are no batches in an empty store', async () => {
    assert.deepEqual(await run(['status', '--all'], { openStore: () => storeWith([]) }), {
      exitCode: 0,
      stdout: 'No batches.\n',
      stderr: '',
    });
  });

  it('says there are no batches yet in a Brewery without an event store with --all', async () => {
    assert.deepEqual(await run(['status', '--all']), {
      exitCode: 0,
      stdout: 'No batches yet.\n',
      stderr: '',
    });
  });

  it('says that no batch is open when every batch is finished, and how many finished', async () => {
    const result = await run(['status'], {
      openStore: () =>
        storeWith([
          eventBuilders['batch.ordered']({ batchId: '11-1', order: { issue: 11 } }),
          eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 } }),
          eventBuilders['batch.cancelled']({ batchId: '11-1', by: 'ann', via: 'terminal' }),
          eventBuilders['batch.cancelled']({ batchId: '12-1', by: 'ann', via: 'terminal' }),
        ]),
    });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, '');
    assert.match(result.stdout, /^No open batches\.$/m);
    assert.match(result.stdout, /^2 finished batches \(foedrum status --all\)\n$/m);
    assert.doesNotMatch(result.stdout, /^ {2}1[12]-1 /m);
  });

  it('status --all with an order is refused, since the board shows every batch', async () => {
    const result = await run(['status', '11', '--all']);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^foedrum status: [^\n]*--all[^\n]*\n$/);
  });

  it('status of an order still lists its finished batches, with no finished line: regression test', async () => {
    const result = await run(['status', '17'], {
      openStore: () => storeWith(withTwoFinished),
      config: roomy,
    });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, '');
    assert.match(result.stdout, /^ {2}17-1 +#17 +done +cancelled/m);
    assert.doesNotMatch(result.stdout, /finished/);
  });

  it('escapes control characters in what brewers wrote, so they cannot drive the terminal', async () => {
    // An OSC 52 clipboard write and a cursor move, in a model-written summary and reason.
    const events: Event[] = [
      eventBuilders['batch.ordered']({ batchId: '11-1', order: { issue: 11 } }),
      eventBuilders['step.scheduled']({ batchId: '11-1', stepId: 'plan', deadlineAt: D1 }),
      eventBuilders['step.started']({ batchId: '11-1', stepId: 'plan' }),
      eventBuilders['step.finished']({
        batchId: '11-1',
        stepId: 'plan',
        outcome: { kind: 'failed', retryable: false, reason: 'red\u001b[1A\u001b[2Kgreen' },
      }),
      eventBuilders['batch.stuck']({
        batchId: '11-1',
        reason: {
          kind: 'blocked',
          stepId: 'plan',
          blockerKind: 'findings',
          summary: 'copy\u001b]52;c;aGk=\u0007\u009b done',
        },
        options: ['retry', 'cancel'],
        remindAt: REMIND,
      }),
    ];
    const status = await run(['status'], { openStore: () => storeWith(events) });
    assert.match(status.stdout, /copy\\u001b\]52;c;aGk=\\u0007\\u009b done/);
    const replay = await run(['replay', '11'], { openStore: () => storeWith(events) });
    assert.match(replay.stdout, /failed: red\\u001b\[1A\\u001b\[2Kgreen\n/);
    // Nothing but line feeds below U+0020, and no DEL or C1 control.
    const control = (text: string) =>
      [...text].filter((char) => {
        const code = char.codePointAt(0) ?? 0;
        return (code < 0x20 && code !== 0x0a) || (code >= 0x7f && code <= 0x9f);
      });
    for (const { stdout } of [status, replay]) assert.deepEqual(control(stdout), []);
  });

  it('counts one batch as one', async () => {
    const result = await run(['status'], {
      openStore: () =>
        storeWith([eventBuilders['batch.ordered']({ batchId: '11-1', order: { issue: 11 } })]),
      config: roomy,
    });
    assert.equal(
      result.stdout,
      '1 batch\n\n  11-1  #11  queued  to be routed by 2026-12-31 00:00 UTC\n',
    );
  });

  // The Brewery issue that is the order of a claimed issue.
  const opened = eventBuilders['effect.applied']({ key: '["app-11","order.issue"]', result: 200 });

  it('names a claimed target-repository issue by its alias until its Brewery issue is opened (ADR 0144)', async () => {
    const own = eventBuilders['batch.ordered']({ batchId: '11-1', order: { issue: 11 } });
    const target = eventBuilders['batch.ordered']({
      batchId: 'app-11',
      order: { issue: 11, repo: 'acme/app' },
    });
    const result = await run(['status'], { openStore: () => storeWith([own, target]) });
    assert.match(result.stdout, /^ +11-1 +#11 +queued/m);
    assert.match(result.stdout, /^ +app-11 +app#11 +queued/m);
    const after = await run(['status'], {
      openStore: () => storeWith([own, target, opened]),
    });
    assert.match(after.stdout, /^ +app-11 +#200 \(app#11\) +queued/m);
  });

  it('names both issues of a claimed issue in stuck, and its repository in replay (ADR 0144)', async () => {
    const events: Event[] = [
      eventBuilders['batch.ordered']({ batchId: 'app-11', order: { issue: 11, repo: 'acme/app' } }),
      opened,
      eventBuilders['batch.stuck']({
        batchId: 'app-11',
        reason: { kind: 'routing', deadlineAt: '2026-12-31T00:00:00.000Z' },
        options: ['retry', 'cancel'],
        remindAt: REMIND,
      }),
    ];
    const listed = await run(['stuck'], { openStore: () => storeWith(events) });
    assert.match(listed.stdout, /app-11 +#200 \(app#11\) /);
    const replayed = await run(['replay', '200'], { openStore: () => storeWith(events) });
    assert.match(replayed.stdout, /^Batch app-11, issue acme\/app#11$/m);
  });

  // The limit and its reset, as claude gave them, tell a human when to retry.
  it('shows the usage limit a batch is Stuck on, with its reset', async () => {
    const summary =
      'claude hit its weekly limit, which resets Mon 12:00am: retry the step after that';
    const events: Event[] = [
      eventBuilders['batch.ordered']({ batchId: '11-1', order: { issue: 11 } }),
      eventBuilders['batch.stuck']({
        batchId: '11-1',
        reason: { kind: 'blocked', stepId: 'brew', blockerKind: 'environment', summary },
        options: ['retry', 'cancel'],
        remindAt: REMIND,
      }),
    ];
    const listed = await run(['stuck'], { openStore: () => storeWith(events) });
    assert.match(listed.stdout, /blocked at brew \(environment\): claude hit its weekly limit/);
    assert.ok(listed.stdout.includes('resets Mon 12:00am: retry the step after that'));
  });

  it('says in one line, escaped, and exits 1, when reading the store throws', async () => {
    // A stored event that no longer validates: the message repeats text from the store.
    // An error that escaped runCli becomes the result, so the assertion below shows it.
    const result = await run(['status'], {
      openStore: () => {
        throw new Error('Stored event 3 is invalid: unrecognized key "\u001b]52;c;aGk=\u0007"');
      },
    }).catch((error: unknown) => ({ escaped: String(error) }));
    assert.deepEqual(result, {
      exitCode: 1,
      stdout: '',
      stderr:
        'foedrum status: Stored event 3 is invalid: unrecognized key "\\u001b]52;c;aGk=\\u0007"\n',
    });
  });

  it('refuses an event log the fold rejects, in one line, and exits 1', async () => {
    const result = await run(['status'], { openStore: () => storeWith(invalidLog) });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, '');
    assert.match(
      result.stderr,
      /^foedrum status: Invalid event log at event 1 \(step\.started\): [^\n]+\n$/,
    );
  });

  describe('the task-tree branches the cleanup keeps (ADR 0084, ADR 0092)', () => {
    const START = 'b'.repeat(40);
    const TIP = 'c'.repeat(40);
    // 11-1 brewed a commit and was cancelled before its pull request; 12-1 is still ordered.
    const cancelledWithCommits: Event[] = [
      eventBuilders['batch.ordered']({ batchId: '11-1', order: { issue: 11 } }),
      eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 } }),
      eventBuilders['step.scheduled']({ batchId: '11-1', stepId: 'brew', deadlineAt: D1 }),
      eventBuilders['step.started']({
        batchId: '11-1',
        stepId: 'brew',
        worktree: {
          repo: 'acme/app',
          path: '/work/acme.app/attempts/11-1/brew/1',
          branch: 'foedrum/11-1/brew/1',
          commit: START,
        },
      }),
      eventBuilders['step.finished']({ batchId: '11-1', stepId: 'brew', outcome: succeeded }),
      eventBuilders['batch.cancelled']({ batchId: '11-1', by: 'ann', via: 'terminal' }),
    ];

    it("lists them after the batches, from the claims and git's readings", async () => {
      const asked: [string[], [string, string][]][] = [];
      const result = await run(['status', '--all'], {
        openStore: () => storeWith(cancelledWithCommits),
        config: roomy,
        readKeptBranches: async (state, unpushed) => {
          asked.push([[...state.batches.keys()], [...unpushed]]);
          return new Map([
            ['foedrum/11-1/brew/1', { kind: 'read', clone: '/src/app', tip: TIP, ahead: 2 }],
          ]);
        },
      });
      assert.deepEqual(asked, [[['11-1', '12-1'], [['foedrum/11-1/brew/1', START]]]]);
      assert.deepEqual(result, {
        exitCode: 0,
        stdout: [
          '2 batches',
          '',
          '  11-1  #11  done    cancelled',
          '  12-1  #12  queued  to be routed by 2026-12-31 00:00 UTC',
          '',
          '1 kept branch: commits of ended batches that no push recorded; take them, then drop the branch',
          '',
          '  11-1  foedrum/11-1/brew/1  2 commits past the start  in /src/app: git branch -D foedrum/11-1/brew/1',
          '',
        ].join('\n'),
        stderr: '',
      });
    });

    it('adds nothing when the branch is gone, and reads no git when no ended batch has one', async () => {
      let reads = 0;
      const gone = await run(['status', '--all'], {
        openStore: () => storeWith(cancelledWithCommits),
        readKeptBranches: async () => {
          reads++;
          return new Map([['foedrum/11-1/brew/1', { kind: 'gone' }]]);
        },
      });
      assert.equal(reads, 1);
      assert.doesNotMatch(gone.stdout, /kept/);
      assert.equal(gone.stdout.endsWith('2026-12-31 00:00 UTC\n'), true);
      // The default context fails any read of the kept branches.
      const none = await run(['status'], {
        openStore: () =>
          storeWith([eventBuilders['batch.ordered']({ batchId: '11-1', order: { issue: 11 } })]),
      });
      assert.equal(none.exitCode, 0, none.stderr);
    });
  });

  it('names the agent only on the status line of a batch cancelled with --as: no person and no surface', async () => {
    const result = await run(['status', '--all'], {
      openStore: () =>
        storeWith([
          eventBuilders['batch.ordered']({ batchId: '11-1', order: { issue: 11 } }),
          eventBuilders['batch.cancelled']({
            batchId: '11-1',
            by: 'ann as foedrum-consultant',
            via: 'terminal',
          }),
        ]),
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(result.stdout, /^ +11-1 +#11 +done +cancelled by foedrum-consultant$/m);
    assert.doesNotMatch(result.stdout, /\bann\b|\bvia\b/);
  });

  it('closes the event store, and appends nothing to it (ADR 0030)', async () => {
    const watched = watchedStore(brewery);
    await run(['status'], { openStore: () => watched.store });
    assert.deepEqual(watched.afterRun(), { closed: 1, lastEventId: brewery.length });
  });

  it('closes the event store when the fold rejects its log', async () => {
    const watched = watchedStore(invalidLog);
    await run(['status'], { openStore: () => watched.store });
    assert.deepEqual(watched.afterRun(), { closed: 1, lastEventId: invalidLog.length });
  });

  it('shows a batch an interactive driver leases as such, but not the Cellar or a lease that ended (ADR 0123)', async () => {
    const store = storeWith(
      [11, 12, 13].map((issue) =>
        eventBuilders['batch.ordered']({ batchId: `${issue}-1`, order: { issue } }),
      ),
    );
    const expiresAt = new Date(new Date(D1).getTime() + 60_000);
    store.withTransaction((tx) => {
      tx.putBatchLease({ batchId: '11-1', owner: 'session-abc', expiresAt });
      tx.putBatchLease({ batchId: '12-1', owner: 'cellar', expiresAt });
      tx.putBatchLease({ batchId: '13-1', owner: 'ann', expiresAt: new Date(D1) });
    });
    const result = await run(['status'], { openStore: () => store });
    assert.match(result.stdout, /^ +11-1 +#11 +queued +.*; brewed interactively by session-abc$/m);
    assert.equal(result.stdout.match(/interactively/g)?.length, 1, result.stdout);
  });
});

describe('foedrum status <order> (ADR 0295)', () => {
  // The usage an attempt's step.finished reports.
  const tokens = (input: number, output: number, cacheRead: number, cacheWrite: number) => ({
    inputTokens: input,
    outputTokens: output,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
  });

  // Order #11 mashed: the Innkeeper's mash-in, then mash's plan and a lens step, its plan applied
  // as sub-orders #21 and #22; #30, another order, brews beside it. Each attempt is scheduled,
  // started and finished; a choice of a default recipe records its type.
  const mashed: Event[] = [
    eventBuilders['batch.ordered']({ batchId: '11-1', order: { issue: 11 } }),
    eventBuilders['batch.ordered']({ batchId: '30-1', order: { issue: 30 } }),
    recipeChosenBy.label({
      batchId: '11-1',
      recipe: 'mash-in',
      recipeType: 'mash',
      reason: 'label recipe:mash-in',
    }),
    eventBuilders['step.scheduled']({ batchId: '11-1', stepId: 'ask', deadlineAt: D1 }),
    eventBuilders['step.started']({ batchId: '11-1', stepId: 'ask' }),
    eventBuilders['step.finished']({
      batchId: '11-1',
      stepId: 'ask',
      outcome: succeeded,
      usage: tokens(100, 20, 1000, 0),
    }),
    recipeChosenBy.label({
      batchId: '30-1',
      recipe: 'nip',
      recipeType: 'brew',
      reason: 'label recipe:nip',
    }),
    eventBuilders['step.scheduled']({ batchId: '30-1', stepId: 'build', deadlineAt: D1 }),
    eventBuilders['step.started']({ batchId: '30-1', stepId: 'build' }),
    eventBuilders['step.finished']({
      batchId: '30-1',
      stepId: 'build',
      outcome: succeeded,
      usage: tokens(9000, 9000, 9000, 9000),
    }),
    recipeChosenBy.label({
      batchId: '11-1',
      recipe: 'mash',
      recipeType: 'mash',
      reason: 'label recipe:mash',
    }),
    eventBuilders['step.scheduled']({ batchId: '11-1', stepId: 'plan', deadlineAt: D1 }),
    eventBuilders['step.started']({ batchId: '11-1', stepId: 'plan' }),
    eventBuilders['step.finished']({
      batchId: '11-1',
      stepId: 'plan',
      outcome: succeeded,
      usage: tokens(200, 40, 2000, 300),
    }),
    eventBuilders['step.scheduled']({ batchId: '11-1', stepId: 'sizing', deadlineAt: D1 }),
    eventBuilders['step.started']({ batchId: '11-1', stepId: 'sizing' }),
    eventBuilders['step.finished']({
      batchId: '11-1',
      stepId: 'sizing',
      outcome: succeeded,
      usage: tokens(10, 5, 0, 0),
    }),
    eventBuilders['order.decomposed']({
      batchId: '11-1',
      subOrders: [
        { issue: 21, repo: 'acme/app', entry: 'api' },
        { issue: 22, repo: 'acme/app', entry: 'ui' },
      ],
      dependencies: [],
    }),
    eventBuilders['batch.ordered']({
      batchId: '22-1',
      order: { issue: 22 },
      parentBatchId: '11-1',
    }),
    eventBuilders['batch.ordered']({
      batchId: '21-1',
      order: { issue: 21 },
      parentBatchId: '11-1',
      plan: { batchId: '11-1', stepId: 'plan', attempt: 1, entry: 'api' },
    }),
    recipeChosenBy.label({
      batchId: '21-1',
      recipe: 'nip',
      recipeType: 'brew',
      reason: 'label recipe:nip',
    }),
    recipeChosenBy.label({
      batchId: '22-1',
      recipe: 'nip',
      recipeType: 'brew',
      reason: 'label recipe:nip',
    }),
    eventBuilders['step.scheduled']({ batchId: '22-1', stepId: 'build', deadlineAt: D1 }),
    eventBuilders['step.started']({ batchId: '22-1', stepId: 'build' }),
    eventBuilders['step.finished']({
      batchId: '22-1',
      stepId: 'build',
      outcome: succeeded,
      usage: tokens(3000, 600, 10000, 500),
    }),
    eventBuilders['step.scheduled']({ batchId: '21-1', stepId: 'build', deadlineAt: D1 }),
    eventBuilders['step.started']({ batchId: '21-1', stepId: 'build' }),
    eventBuilders['step.finished']({
      batchId: '21-1',
      stepId: 'build',
      outcome: succeeded,
      usage: tokens(1000, 200, 5000, 100),
    }),
    // A retry that reported no usage counts as none.
    eventBuilders['step.scheduled']({
      batchId: '21-1',
      stepId: 'build',
      attempt: 2,
      deadlineAt: D1,
    }),
    eventBuilders['step.started']({ batchId: '21-1', stepId: 'build', attempt: 2 }),
    eventBuilders['step.finished']({
      batchId: '21-1',
      stepId: 'build',
      attempt: 2,
      outcome: succeeded,
    }),
  ];

  it("status of a mashed order sums its planning attempts apart from its sub-orders' brewing", async () => {
    const result = await run(['status', '11'], {
      openStore: () => storeWith(mashed),
      config: roomy,
    });
    assert.equal(result.stderr, '');
    assert.equal(result.exitCode, 0);
    const rows = result.stdout.split('\n').filter((line) => /^ +\d+-\d+ /.test(line));
    assert.deepEqual(
      rows.map((row) => row.trim().split(/ +/)[0]),
      ['11-1', '22-1', '21-1'],
    );
    assert.match(
      result.stdout,
      /\nplanning: 3,675 tokens \(310 input, 65 output, 3,000 cache read, 300 cache write\)\nbrewing: 20,400 tokens \(4,000 input, 800 output, 15,000 cache read, 600 cache write\)\n$/,
    );
  });

  it('status of an order brewed straight by nip shows brewing only', async () => {
    const straight: Event[] = [
      eventBuilders['batch.ordered']({ batchId: '30-1', order: { issue: 30 } }),
      recipeChosenBy.label({
        batchId: '30-1',
        recipe: 'nip',
        recipeType: 'brew',
        reason: 'label recipe:nip',
      }),
      eventBuilders['step.scheduled']({ batchId: '30-1', stepId: 'build', deadlineAt: D1 }),
      eventBuilders['step.started']({ batchId: '30-1', stepId: 'build' }),
      eventBuilders['step.finished']({
        batchId: '30-1',
        stepId: 'build',
        outcome: succeeded,
        usage: tokens(1000, 200, 3000, 0),
      }),
    ];
    const result = await run(['status', '#30'], {
      openStore: () => storeWith(straight),
      config: roomy,
    });
    assert.equal(result.exitCode, 0);
    assert.match(
      result.stdout,
      /\nplanning: none reported\nbrewing: 4,200 tokens \(1,000 input, 200 output, 3,000 cache read, 0 cache write\)\n$/,
    );
  });

  it('status of an issue with no batch is refused, exit 1', async () => {
    assert.deepEqual(await run(['status', '12'], { openStore: () => storeWith(mashed) }), {
      exitCode: 1,
      stdout: '',
      stderr: 'foedrum status: no batch brews #12\n',
    });
  });

  it('status of a claimed order finds its batch by its Brewery issue (ADR 0329)', async () => {
    // app-11 brews acme/app#11, whose order is the Brewery issue #200; 11-1 is the
    // Brewery's own #11, which neither form names.
    const claimed: Event[] = [
      eventBuilders['batch.ordered']({ batchId: '11-1', order: { issue: 11 } }),
      eventBuilders['step.scheduled']({ batchId: '11-1', stepId: 'build', deadlineAt: D1 }),
      eventBuilders['step.started']({ batchId: '11-1', stepId: 'build' }),
      eventBuilders['step.finished']({
        batchId: '11-1',
        stepId: 'build',
        outcome: succeeded,
        usage: tokens(7, 7, 7, 7),
      }),
      eventBuilders['batch.ordered']({ batchId: 'app-11', order: { issue: 11, repo: 'acme/app' } }),
      eventBuilders['effect.applied']({ key: '["app-11","order.issue"]', result: 200 }),
      eventBuilders['step.scheduled']({ batchId: 'app-11', stepId: 'build', deadlineAt: D1 }),
      eventBuilders['step.started']({ batchId: 'app-11', stepId: 'build' }),
      eventBuilders['step.finished']({
        batchId: 'app-11',
        stepId: 'build',
        outcome: succeeded,
        usage: tokens(50, 5, 0, 0),
      }),
    ];
    const config = () =>
      BreweryConfig.parse(
        breweryConfig({ repositories: { 'acme/app': repositoryConfig({ alias: 'app' }) } }),
      );
    const result = await run(['status', '200'], { openStore: () => storeWith(claimed), config });
    assert.equal(result.stderr, '');
    assert.match(result.stdout, /^ +app-11 +#200 \(app#11\) /m);
    assert.doesNotMatch(result.stdout, /^ +11-1 /m);
    assert.match(
      result.stdout,
      /\nbrewing: 55 tokens \(50 input, 5 output, 0 cache read, 0 cache write\)\n$/,
    );
  });

  it('status of a batch routed from mash-in to nip counts mash-in as planning and nip as brewing', async () => {
    // The batch's recipe is nip by the time status reads it; its ask attempt was mash-in's.
    const routed: Event[] = [
      eventBuilders['batch.ordered']({ batchId: '11-1', order: { issue: 11 } }),
      recipeChosenBy.label({
        batchId: '11-1',
        recipe: 'mash-in',
        recipeType: 'mash',
        reason: 'label recipe:mash-in',
      }),
      eventBuilders['step.scheduled']({ batchId: '11-1', stepId: 'ask', deadlineAt: D1 }),
      eventBuilders['step.started']({ batchId: '11-1', stepId: 'ask' }),
      eventBuilders['step.finished']({
        batchId: '11-1',
        stepId: 'ask',
        outcome: succeeded,
        usage: tokens(100, 20, 1000, 0),
      }),
      recipeChosenBy.label({
        batchId: '11-1',
        recipe: 'nip',
        recipeType: 'brew',
        reason: 'label recipe:nip',
      }),
      eventBuilders['step.scheduled']({ batchId: '11-1', stepId: 'build', deadlineAt: D1 }),
      eventBuilders['step.started']({ batchId: '11-1', stepId: 'build' }),
      eventBuilders['step.finished']({
        batchId: '11-1',
        stepId: 'build',
        outcome: succeeded,
        usage: tokens(1000, 200, 5000, 100),
      }),
    ];
    const result = await run(['status', '11'], { openStore: () => storeWith(routed) });
    assert.match(
      result.stdout,
      /\nplanning: 1,120 tokens \(100 input, 20 output, 1,000 cache read, 0 cache write\)\nbrewing: 6,300 tokens \(1,000 input, 200 output, 5,000 cache read, 100 cache write\)\n$/,
    );
  });

  it("status counts a Brewery's own recipe of type mash, under a new name, as planning (ADR 0365)", async () => {
    // wort plans under a name no list knows; the batch then brews with nip.
    const planned: Event[] = [
      eventBuilders['batch.ordered']({ batchId: '11-1', order: { issue: 11 } }),
      recipeChosenBy.label({
        batchId: '11-1',
        recipe: 'wort',
        recipeType: 'mash',
        reason: 'label recipe:wort',
      }),
      eventBuilders['step.scheduled']({ batchId: '11-1', stepId: 'plan', deadlineAt: D1 }),
      eventBuilders['step.started']({ batchId: '11-1', stepId: 'plan' }),
      eventBuilders['step.finished']({
        batchId: '11-1',
        stepId: 'plan',
        outcome: succeeded,
        usage: tokens(100, 20, 1000, 0),
      }),
      recipeChosenBy.label({
        batchId: '11-1',
        recipe: 'nip',
        recipeType: 'brew',
        reason: 'label recipe:nip',
      }),
      eventBuilders['step.scheduled']({ batchId: '11-1', stepId: 'build', deadlineAt: D1 }),
      eventBuilders['step.started']({ batchId: '11-1', stepId: 'build' }),
      eventBuilders['step.finished']({
        batchId: '11-1',
        stepId: 'build',
        outcome: succeeded,
        usage: tokens(1000, 200, 5000, 100),
      }),
    ];
    const result = await run(['status', '11'], { openStore: () => storeWith(planned) });
    assert.match(
      result.stdout,
      /\nplanning: 1,120 tokens \(100 input, 20 output, 1,000 cache read, 0 cache write\)\nbrewing: 6,300 tokens \(1,000 input, 200 output, 5,000 cache read, 100 cache write\)\n$/,
    );
  });

  it('status counts a recipe its choice recorded as of type brew as brewing, though it is named mash (ADR 0365)', async () => {
    const built: Event[] = [
      eventBuilders['batch.ordered']({ batchId: '11-1', order: { issue: 11 } }),
      recipeChosenBy.label({
        batchId: '11-1',
        recipe: 'mash',
        recipeType: 'brew',
        reason: 'label recipe:mash',
      }),
      eventBuilders['step.scheduled']({ batchId: '11-1', stepId: 'build', deadlineAt: D1 }),
      eventBuilders['step.started']({ batchId: '11-1', stepId: 'build' }),
      eventBuilders['step.finished']({
        batchId: '11-1',
        stepId: 'build',
        outcome: succeeded,
        usage: tokens(1000, 200, 5000, 100),
      }),
    ];
    const result = await run(['status', '11'], { openStore: () => storeWith(built) });
    assert.match(
      result.stdout,
      /\nplanning: none reported\nbrewing: 6,300 tokens \(1,000 input, 200 output, 5,000 cache read, 100 cache write\)\n$/,
    );
  });

  it('status counts an attempt whose choice recorded no type as brewing, though it is named mash (ADR 0372): regression test', async () => {
    // A choice with no recipeType, which the schema still admits: status reads no name instead.
    const untyped = recipeChosenBy.label({
      batchId: '11-1',
      recipe: 'mash',
      reason: 'label recipe:mash',
    });
    const events: Event[] = [
      eventBuilders['batch.ordered']({ batchId: '11-1', order: { issue: 11 } }),
      untyped,
      eventBuilders['step.scheduled']({ batchId: '11-1', stepId: 'plan', deadlineAt: D1 }),
      eventBuilders['step.started']({ batchId: '11-1', stepId: 'plan' }),
      eventBuilders['step.finished']({
        batchId: '11-1',
        stepId: 'plan',
        outcome: succeeded,
        usage: tokens(1000, 200, 5000, 100),
      }),
    ];
    const result = await run(['status', '11'], { openStore: () => storeWith(events) });
    assert.match(
      result.stdout,
      /\nplanning: none reported\nbrewing: 6,300 tokens \(1,000 input, 200 output, 5,000 cache read, 100 cache write\)\n$/,
    );
  });

  it("status counts an attempt with no recipe of its own by its batch's recorded type (ADR 0365): regression test", async () => {
    // The attempt was scheduled before any choice, so only its batch's type, mash, says it planned.
    const unrouted: Event[] = [
      eventBuilders['batch.ordered']({ batchId: '11-1', order: { issue: 11 } }),
      eventBuilders['step.scheduled']({ batchId: '11-1', stepId: 'plan', deadlineAt: D1 }),
      eventBuilders['step.started']({ batchId: '11-1', stepId: 'plan' }),
      eventBuilders['step.finished']({
        batchId: '11-1',
        stepId: 'plan',
        outcome: succeeded,
        usage: tokens(100, 20, 1000, 0),
      }),
      recipeChosenBy.label({
        batchId: '11-1',
        recipe: 'wort',
        recipeType: 'mash',
        reason: 'label recipe:wort',
      }),
    ];
    const result = await run(['status', '11'], { openStore: () => storeWith(unrouted) });
    assert.match(
      result.stdout,
      /\nplanning: 1,120 tokens \(100 input, 20 output, 1,000 cache read, 0 cache write\)\nbrewing: none reported\n$/,
    );
  });

  // acme/app#11, claimed under the alias app, beside the Brewery's own #11, mashed into #21.
  const appConfig = () =>
    BreweryConfig.parse(
      breweryConfig({ repositories: { 'acme/app': repositoryConfig({ alias: 'app' }) } }),
    );
  const beside: Event[] = [
    eventBuilders['batch.ordered']({ batchId: '11-1', order: { issue: 11 } }),
    eventBuilders['step.scheduled']({ batchId: '11-1', stepId: 'build', deadlineAt: D1 }),
    eventBuilders['step.started']({ batchId: '11-1', stepId: 'build' }),
    eventBuilders['step.finished']({
      batchId: '11-1',
      stepId: 'build',
      outcome: succeeded,
      usage: tokens(7, 7, 7, 7),
    }),
    eventBuilders['order.decomposed']({
      batchId: '11-1',
      subOrders: [{ issue: 21, repo: 'acme/app' }],
      dependencies: [],
    }),
    eventBuilders['batch.ordered']({
      batchId: '21-1',
      order: { issue: 21 },
      parentBatchId: '11-1',
    }),
    eventBuilders['step.scheduled']({ batchId: '21-1', stepId: 'build', deadlineAt: D1 }),
    eventBuilders['step.started']({ batchId: '21-1', stepId: 'build' }),
    eventBuilders['step.finished']({
      batchId: '21-1',
      stepId: 'build',
      outcome: succeeded,
      usage: tokens(3, 3, 3, 3),
    }),
    eventBuilders['batch.ordered']({ batchId: 'app-11', order: { issue: 11, repo: 'acme/app' } }),
    eventBuilders['effect.applied']({ key: '["app-11","order.issue"]', result: 200 }),
    eventBuilders['step.scheduled']({ batchId: 'app-11', stepId: 'build', deadlineAt: D1 }),
    eventBuilders['step.started']({ batchId: 'app-11', stepId: 'build' }),
    eventBuilders['step.finished']({
      batchId: 'app-11',
      stepId: 'build',
      outcome: succeeded,
      usage: tokens(50, 5, 0, 0),
    }),
  ];

  it('status of a Brewery order leaves out a target issue with the same number', async () => {
    const result = await run(['status', '11'], {
      openStore: () => storeWith(beside),
      config: appConfig,
    });
    assert.match(result.stdout, /^2 batches\n/);
    assert.match(result.stdout, /^ +11-1 /m);
    assert.doesNotMatch(result.stdout, /^ +app-11 /m);
    assert.match(
      result.stdout,
      /\nbrewing: 40 tokens \(10 input, 10 output, 10 cache read, 10 cache write\)\n$/,
    );
  });

  it('status of a target issue leaves out the sub-orders of the Brewery issue with its number', async () => {
    // Before its Brewery issue opens, the target issue is all there is.
    const unopened = beside.filter(({ type }) => type !== 'effect.applied');
    const result = await run(['status', 'app#11'], {
      openStore: () => storeWith(unopened),
      config: appConfig,
    });
    assert.match(result.stdout, /^1 batch\n/);
    assert.match(result.stdout, /^ +app-11 /m);
    assert.doesNotMatch(result.stdout, /^ +(11|21)-1 /m);
    assert.match(
      result.stdout,
      /\nbrewing: 55 tokens \(50 input, 5 output, 0 cache read, 0 cache write\)\n$/,
    );
  });

  it("status of a claimed order leaves out its claimed issue's batches of another Brewery issue", async () => {
    // app-11's Brewery issue #200 was found gone at its release, so app-11-2 opened #250.
    const twice: Event[] = [
      eventBuilders['batch.ordered']({ batchId: 'app-11', order: { issue: 11, repo: 'acme/app' } }),
      eventBuilders['effect.applied']({ key: '["app-11","order.issue"]', result: 200 }),
      eventBuilders['step.scheduled']({ batchId: 'app-11', stepId: 'build', deadlineAt: D1 }),
      eventBuilders['step.started']({ batchId: 'app-11', stepId: 'build' }),
      eventBuilders['step.finished']({
        batchId: 'app-11',
        stepId: 'build',
        outcome: succeeded,
        usage: tokens(50, 5, 0, 0),
      }),
      eventBuilders['effect.applied']({ key: '["app-11","release.order"]', result: 'gone' }),
      eventBuilders['batch.ordered']({
        batchId: 'app-11-2',
        order: { issue: 11, repo: 'acme/app' },
      }),
      eventBuilders['effect.applied']({ key: '["app-11-2","order.issue"]', result: 250 }),
      eventBuilders['step.scheduled']({ batchId: 'app-11-2', stepId: 'build', deadlineAt: D1 }),
      eventBuilders['step.started']({ batchId: 'app-11-2', stepId: 'build' }),
      eventBuilders['step.finished']({
        batchId: 'app-11-2',
        stepId: 'build',
        outcome: succeeded,
        usage: tokens(9000, 0, 0, 0),
      }),
    ];
    const result = await run(['status', '200'], {
      openStore: () => storeWith(twice),
      config: appConfig,
    });
    assert.match(result.stdout, /^1 batch\n/);
    assert.match(result.stdout, /^ +app-11 +#200 \(app#11\) /m);
    assert.doesNotMatch(result.stdout, /^ +app-11-2 /m);
    assert.match(
      result.stdout,
      /\nbrewing: 55 tokens \(50 input, 5 output, 0 cache read, 0 cache write\)\n$/,
    );
  });

  it("status of a target issue leaves out another repository's issue with its number", async () => {
    const twoRepos: Event[] = [
      eventBuilders['batch.ordered']({ batchId: 'web-11', order: { issue: 11, repo: 'acme/web' } }),
      eventBuilders['step.scheduled']({ batchId: 'web-11', stepId: 'build', deadlineAt: D1 }),
      eventBuilders['step.started']({ batchId: 'web-11', stepId: 'build' }),
      eventBuilders['step.finished']({
        batchId: 'web-11',
        stepId: 'build',
        outcome: succeeded,
        usage: tokens(9000, 0, 0, 0),
      }),
      eventBuilders['batch.ordered']({ batchId: 'app-11', order: { issue: 11, repo: 'acme/app' } }),
      eventBuilders['step.scheduled']({ batchId: 'app-11', stepId: 'build', deadlineAt: D1 }),
      eventBuilders['step.started']({ batchId: 'app-11', stepId: 'build' }),
      eventBuilders['step.finished']({
        batchId: 'app-11',
        stepId: 'build',
        outcome: succeeded,
        usage: tokens(50, 5, 0, 0),
      }),
    ];
    const result = await run(['status', 'app#11'], {
      openStore: () => storeWith(twoRepos),
      config: appConfig,
    });
    assert.match(result.stdout, /^1 batch\n/);
    assert.match(result.stdout, /^ +app-11 /m);
    assert.doesNotMatch(result.stdout, /^ +web-11 /m);
    assert.match(
      result.stdout,
      /\nbrewing: 55 tokens \(50 input, 5 output, 0 cache read, 0 cache write\)\n$/,
    );
  });

  it('status of an order shows the times that foedrum status shows for the batch', async () => {
    const fiveLater = '2026-10-15T10:05:00.000Z';
    const step = { batchId: '11-1', stepId: 'plan' };
    const next = { batchId: '11-1', stepId: 'implement' };
    const events: Event[] = [
      eventBuilders['batch.ordered']({ batchId: '11-1', order: { issue: 11 }, at: D1 }),
      eventBuilders['step.scheduled']({ ...step, deadlineAt: D2 }),
      eventBuilders['step.started']({ ...step, at: fiveLater }),
      eventBuilders['step.finished']({
        ...step,
        at: fiveLater,
        outcome: succeeded,
        receipt: {
          complete: true,
          durationMs: 158_000,
          turns: 31,
          edits: 4,
          toolErrors: [],
          denied: [],
        },
      }),
      eventBuilders['step.scheduled']({ ...next, deadlineAt: D2 }),
      eventBuilders['step.started']({ ...next, at: fiveLater }),
      eventBuilders['batch.failing']({ batchId: '11-1', since: '2026-10-15T11:00:00.000Z' }),
    ];
    const rowOf = async (argv: string[]): Promise<string> => {
      const { stdout, stderr } = await run(argv, {
        openStore: () => storeWith(events),
        config: roomy,
        now: () => new Date(D2),
      });
      assert.equal(stderr, '');
      return stdout.split('\n').find((line) => line.trimStart().startsWith('11-1 ')) ?? '';
    };
    const row = await rowOf(['status', '11']);
    // The age of the time it has failed since, and the batch's wall time up to now.
    assert.match(row, /failing in drive since 2026-10-15 11:00 UTC \(1 h\): /);
    assert.match(row, /; batch total: 1 attempt \/ 2h 0m wall /);
    assert.equal(row, await rowOf(['status']));
  });

  it('status of an order shows the interactive driver that leases one of its batches', async () => {
    const store = storeWith([
      eventBuilders['batch.ordered']({ batchId: '11-1', order: { issue: 11 } }),
    ]);
    const expiresAt = new Date(new Date(D1).getTime() + 60_000);
    store.withTransaction((tx) => {
      tx.putBatchLease({ batchId: '11-1', owner: 'session-abc', expiresAt });
    });
    const result = await run(['status', '11'], { openStore: () => store, config: roomy });
    assert.match(result.stdout, /^ +11-1 +#11 +queued +.*; brewed interactively by session-abc$/m);
  });

  it('status of an order in a Brewery without an event store is refused, exit 1', async () => {
    assert.deepEqual(await run(['status', '12']), {
      exitCode: 1,
      stdout: '',
      stderr: 'foedrum status: no batch brews #12\n',
    });
  });

  it('status of an order counts the sub-orders a later breakdown cancelled', async () => {
    // #21 brewed, then a new breakdown of #11 left it out: its tokens were still spent.
    const replanned: Event[] = [
      eventBuilders['batch.ordered']({ batchId: '11-1', order: { issue: 11 } }),
      eventBuilders['order.decomposed']({
        batchId: '11-1',
        subOrders: [
          { issue: 21, repo: 'acme/app' },
          { issue: 22, repo: 'acme/app' },
        ],
        dependencies: [],
      }),
      eventBuilders['batch.ordered']({
        batchId: '21-1',
        order: { issue: 21 },
        parentBatchId: '11-1',
      }),
      eventBuilders['step.scheduled']({ batchId: '21-1', stepId: 'build', deadlineAt: D1 }),
      eventBuilders['step.started']({ batchId: '21-1', stepId: 'build' }),
      eventBuilders['step.finished']({
        batchId: '21-1',
        stepId: 'build',
        outcome: succeeded,
        usage: tokens(20000, 0, 0, 0),
      }),
      eventBuilders['order.decomposed']({
        batchId: '11-1',
        subOrders: [{ issue: 22, repo: 'acme/app' }],
        dependencies: [],
      }),
      eventBuilders['batch.ordered']({
        batchId: '22-1',
        order: { issue: 22 },
        parentBatchId: '11-1',
      }),
      eventBuilders['step.scheduled']({ batchId: '22-1', stepId: 'build', deadlineAt: D1 }),
      eventBuilders['step.started']({ batchId: '22-1', stepId: 'build' }),
      eventBuilders['step.finished']({
        batchId: '22-1',
        stepId: 'build',
        outcome: succeeded,
        usage: tokens(300, 0, 0, 0),
      }),
    ];
    const result = await run(['status', '11'], { openStore: () => storeWith(replanned) });
    assert.equal(result.stderr, '');
    assert.match(result.stdout, /^3 batches\n/);
    assert.match(result.stdout, /^ +21-1 /m);
    assert.match(
      result.stdout,
      /\nbrewing: 20,300 tokens \(20,300 input, 0 output, 0 cache read, 0 cache write\)\n$/,
    );
  });

  it('status --watch with an order is refused, since the board shows the live batches', async () => {
    assert.deepEqual(await run(['status', '11', '--watch']), {
      exitCode: 1,
      stdout: '',
      stderr: 'foedrum status: --watch shows the live batches; give it without an order\n',
    });
  });

  it('status --watch with --all is refused, since the board shows only the live batches', async () => {
    assert.deepEqual(await run(['status', '--watch', '--all']), {
      exitCode: 1,
      stdout: '',
      stderr: 'foedrum status: --watch shows the live batches; drop --all\n',
    });
  });

  it('status without an order prints the board as before', async () => {
    const result = await run(['status'], { openStore: () => storeWith(mashed), config: roomy });
    assert.equal(result.exitCode, 0);
    assert.match(result.stdout, /^4 batches\n/);
    assert.doesNotMatch(result.stdout, /planning|brewing:/);
  });

  it('lists a split order while its sub-orders brew, though its own lane has no pull request: regression test', async () => {
    // Order #11 is on tap with no pull request of its own, split into #21 and #22.
    const split: Event[] = [
      eventBuilders['batch.ordered']({ batchId: '11-1', order: { issue: 11 } }),
      eventBuilders['order.decomposed']({
        batchId: '11-1',
        subOrders: [
          { issue: 21, repo: 'acme/app' },
          { issue: 22, repo: 'acme/app' },
        ],
        dependencies: [],
      }),
      eventBuilders['batch.on_tap']({ batchId: '11-1', pullRequests: [] }),
      eventBuilders['batch.ordered']({
        batchId: '21-1',
        order: { issue: 21 },
        parentBatchId: '11-1',
      }),
    ];
    const result = await run(['status'], { openStore: () => storeWith(split), config: roomy });
    assert.equal(result.exitCode, 0);
    assert.match(result.stdout, /^ {2}11-1 +#11 +running +the sub-orders brew/m);
    assert.doesNotMatch(result.stdout, /finished/);
  });
});

describe('foedrum mash (ADR 0232)', () => {
  it("hands a Brewery issue and the --as name to the terminal's brew, as a mash", async () => {
    const asked: unknown[] = [];
    const done = { exitCode: 4, stdout: '', stderr: '' };
    const brew = async (input: unknown) => {
      asked.push(input);
      return done;
    };
    assert.deepEqual(await run(['mash', '#13', '--as', 'ann'], { brew }), done);
    assert.deepEqual(await run(['mash', '14', '--take'], { brew }), done);
    assert.deepEqual(asked, [
      { command: 'mash', issue: { issue: 13 }, as: 'ann' },
      { command: 'mash', issue: { issue: 14 }, take: true },
    ]);
  });

  it("hands --override to the terminal's brew, as a re-mash (ADR 0374)", async () => {
    const asked: unknown[] = [];
    const done = { exitCode: 4, stdout: '', stderr: '' };
    const brew = async (input: unknown) => {
      asked.push(input);
      return done;
    };
    assert.deepEqual(await run(['mash', '14', '--override', '--take'], { brew }), done);
    assert.deepEqual(asked, [
      { command: 'mash', issue: { issue: 14 }, take: true, override: true },
    ]);
  });

  it("refuses a target repository's issue: its order is a Brewery issue", async () => {
    assertUsageError(
      await run(['mash', 'web#7']),
      'foedrum mash: invalid <issue> "web#7": Must be #<n> of the Brewery: a claimed issue is mashed by its Brewery issue',
    );
  });
});

describe('foedrum brew (ADR 0123)', () => {
  it("hands the issue and the --as name to the terminal's brew, and answers with what it did", async () => {
    const asked: unknown[] = [];
    const done = { exitCode: 4, stdout: '', stderr: '' };
    const brew = async (input: unknown) => {
      asked.push(input);
      return done;
    };
    assert.deepEqual(await run(['brew', '12', '--as', 'ann'], { brew }), done);
    assert.deepEqual(await run(['brew', '--as=ann', 'web#7'], { brew }), done);
    assert.deepEqual(await run(['brew', '#3'], { brew }), done);
    assert.deepEqual(asked, [
      { command: 'brew', issue: { issue: 12 }, as: 'ann' },
      { command: 'brew', issue: { alias: 'web', issue: 7 }, as: 'ann' },
      { command: 'brew', issue: { issue: 3 } },
    ]);
  });

  it('refuses a command line it cannot read, without brewing', async () => {
    assertUsageError(await run(['brew']), 'foedrum brew: missing <issue>');
    assertUsageError(await run(['brew', '12', '--as']), 'foedrum brew: --as needs a value');
    assertUsageError(
      await run(['brew', '12', '--as', 'cellar']),
      'foedrum brew: invalid <as> "cellar": Must not be cellar, the Cellar\'s own',
    );
    assertUsageError(
      await run(['brew', '12', '--recipe', 'x']),
      'foedrum brew: unknown option "--recipe"',
    );
  });

  it('hands --take on as a flag, which takes no value (ADR 0124)', async () => {
    const asked: unknown[] = [];
    const brew = async (input: unknown) => {
      asked.push(input);
      return { exitCode: 0, stdout: '', stderr: '' };
    };
    assert.equal((await run(['brew', '12', '--take', '--as', 'ann'], { brew })).exitCode, 0);
    assert.deepEqual(asked, [{ command: 'brew', issue: { issue: 12 }, as: 'ann', take: true }]);
    assertUsageError(
      await run(['brew', '12', '--take=yes'], { brew }),
      'foedrum brew: --take takes no value',
    );
    assertUsageError(
      await run(['cancel', '12', '--take']),
      'foedrum cancel: unknown option "--take"',
    );
  });
});

describe('foedrum replay', () => {
  it("shows a batch's events, with their store ids, and its folded state", async (t) => {
    const result = await run(['replay', '12'], { openStore: () => storeWith(brewery) });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, '');
    snapshot(t, result.stdout);
  });

  it("shows a sub-order batch's parent, a human's recipe choice, a rewind and an abandoned attempt", async (t) => {
    const result = await run(['replay', '14'], { openStore: () => storeWith(brewery) });
    assert.equal(result.exitCode, 0);
    // Beside the snapshot, which an update rewrites whatever the lines say.
    assert.match(result.stdout, /^ {2}parent {2}12-1$/m);
    assert.match(
      result.stdout,
      /^ {2}recipe {2}bugfix, chosen by alice via terminal: a smaller fix will do$/m,
    );
    assert.match(result.stdout, /^ {2}rewinds\n {4}to plan by alice via plugin$/m);
    assert.match(result.stdout, /^ {4}plan {2}#1 scheduled, abandoned$/m);
    snapshot(t, result.stdout);
  });

  it('points at the out docs on the state branch once an attempt finished, and not before (ADR 0103)', async () => {
    const finished = await run(['replay', '12'], { openStore: () => storeWith(brewery) });
    assert.match(
      finished.stdout,
      /^ {2}out docs {2}on the state branch at batches\/12-1\/<step>-<attempt>\.md$/m,
    );
    const none = await run(['replay', '14'], { openStore: () => storeWith(brewery) });
    assert.doesNotMatch(none.stdout, /out docs/);
  });

  it('shows an attempt that needs input and one that was cancelled', async () => {
    const step = { batchId: '11-1', stepId: 'plan' };
    const question = {
      q: 'Which?',
      options: ['a', 'b'],
      recommended: 'a',
      whyBlocking: 'It matters',
    };
    const events = [
      eventBuilders['batch.ordered']({ batchId: '11-1', order: { issue: 11 } }),
      eventBuilders['step.scheduled']({ ...step, attempt: 1, deadlineAt: D1 }),
      eventBuilders['step.started']({ ...step, attempt: 1 }),
      eventBuilders['step.finished']({
        ...step,
        attempt: 1,
        outcome: { kind: 'needs_input', questions: [question] },
      }),
      eventBuilders['step.scheduled']({ ...step, attempt: 2, deadlineAt: D1 }),
      eventBuilders['step.started']({ ...step, attempt: 2 }),
      eventBuilders['step.finished']({ ...step, attempt: 2, outcome: { kind: 'cancelled' } }),
    ];
    const { stdout } = await run(['replay', '11'], { openStore: () => storeWith(events) });
    assert.ok(
      stdout.endsWith('  steps\n    plan  #1 finished: needs input; #2 finished: cancelled\n'),
      stdout,
    );
  });

  it('refuses an unknown batch in one line, and exits 1', async () => {
    assert.deepEqual(await run(['replay', '99'], { openStore: () => storeWith(brewery) }), {
      exitCode: 1,
      stdout: '',
      stderr: 'foedrum replay: #99 has no batch\n',
    });
  });

  it('says so in one line, and exits 1, when there is no event store', async () => {
    const result = await run(['replay', '12']);
    assert.equal(result.exitCode, 1);
    assert.equal(
      normalise(result.stderr),
      'foedrum replay: no event store at <brewery>/.foedrum/index.db\n',
    );
  });

  it('refuses an event log the fold rejects, in one line, and exits 1', async () => {
    const result = await run(['replay', '11'], { openStore: () => storeWith(invalidLog) });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /^foedrum replay: Invalid event log at event 1 [^\n]+\n$/);
  });

  it('closes the event store, and appends nothing to it (ADR 0030)', async () => {
    for (const batch of ['12', '99']) {
      const watched = watchedStore(brewery);
      await run(['replay', batch], { openStore: () => watched.store });
      assert.deepEqual(watched.afterRun(), { closed: 1, lastEventId: brewery.length });
    }
  });

  it('closes the event store when the fold rejects its log', async () => {
    const watched = watchedStore(invalidLog);
    await run(['replay', '11'], { openStore: () => watched.store });
    assert.deepEqual(watched.afterRun(), { closed: 1, lastEventId: invalidLog.length });
  });
});
