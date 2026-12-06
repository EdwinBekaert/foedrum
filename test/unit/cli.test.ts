// The `foedrum` command line through runCli with fake facts and an in-memory event store
// (ADR 0021): the command registry, argument errors, and each command's output as a snapshot
// (cli.test.ts.snapshot; `node --test --test-update-snapshots` rewrites it, so review the diff).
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
import { linux, ran, windows } from '../helpers/doctor-facts.ts';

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
  // A serve drives this Brewery, so no line above the batches says that none does (#1376).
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

/** A foedrum.jsonc with room for every order, so no limit line comes above the board (ADR 0217). */
const roomy = (): BreweryConfig =>
  ({ ...BreweryConfig.parse({ repositories: {} }), openOrders: 20 }) as BreweryConfig;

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

const ordered = (issue: number, parentBatchId?: string): Event => ({
  type: 'batch.ordered',
  batchId: `${issue}-1`,
  order: { issue },
  routeBy: '2026-12-31T00:00:00.000Z',
  ...(parentBatchId === undefined ? {} : { parentBatchId }),
});

const stuck = (
  issue: number,
  reason: Extract<Event, { type: 'batch.stuck' }>['reason'],
): Event => ({
  type: 'batch.stuck',
  at: '2026-10-15T12:00:00.000Z',
  batchId: `${issue}-1`,
  reason,
  options: ['retry', 'cancel'],
  remindAt: REMIND,
});

const waiting = (issue: number, on: Extract<Event, { type: 'batch.waiting' }>['on']): Event => ({
  type: 'batch.waiting',
  batchId: `${issue}-1`,
  on,
  remindAt: REMIND,
});

// A batch in every lane, with every reason a batch waits or is Stuck. Store ids are positions + 1.
const brewery: Event[] = [
  ordered(11),
  // 12-1: brewing, after a failed and a succeeded plan; ids 2 to 12.
  ordered(12),
  {
    type: 'batch.recipe_chosen',
    batchId: '12-1',
    recipe: 'feature',
    reason: 'label recipe:feature',
    source: 'label',
  },
  { type: 'step.scheduled', batchId: '12-1', stepId: 'plan', attempt: 1, deadlineAt: D1 },
  {
    type: 'step.started',
    at: '2026-10-15T12:00:00.000Z',
    batchId: '12-1',
    stepId: 'plan',
    attempt: 1,
  },
  {
    type: 'step.finished',
    at: '2026-10-15T12:00:00.000Z',
    batchId: '12-1',
    stepId: 'plan',
    attempt: 1,
    outcome: { kind: 'failed', retryable: true, reason: 'the out doc is missing' },
  },
  { type: 'step.scheduled', batchId: '12-1', stepId: 'plan', attempt: 2, deadlineAt: D1 },
  {
    type: 'step.started',
    at: '2026-10-15T12:00:00.000Z',
    batchId: '12-1',
    stepId: 'plan',
    attempt: 2,
  },
  {
    type: 'step.finished',
    at: '2026-10-15T12:00:00.000Z',
    batchId: '12-1',
    stepId: 'plan',
    attempt: 2,
    outcome: { kind: 'succeeded', output: {} },
  },
  { type: 'step.scheduled', batchId: '12-1', stepId: 'implement', attempt: 1, deadlineAt: D2 },
  {
    type: 'step.started',
    at: '2026-10-15T12:00:00.000Z',
    batchId: '12-1',
    stepId: 'implement',
    attempt: 1,
  },
  {
    type: 'effect.applied',
    key: JSON.stringify(['12-1', 'implement', 1, 'push']),
    result: { commit: SHA },
  },
  ordered(13),
  waiting(13, { kind: 'release', repo: 'acme/lib', package: '@acme/lib', minVersion: '2.4.0' }),
  // 14-1: a sub-order batch rewound after its deadline passed; ids 15 to 19.
  ordered(14, '12-1'),
  {
    type: 'batch.recipe_chosen',
    batchId: '14-1',
    recipe: 'bugfix',
    reason: 'a smaller fix will do',
    source: 'human',
    by: 'alice',
    via: 'terminal',
  },
  { type: 'step.scheduled', batchId: '14-1', stepId: 'plan', attempt: 1, deadlineAt: D1 },
  {
    type: 'batch.stuck',
    at: '2026-10-15T12:00:00.000Z',
    batchId: '14-1',
    reason: { kind: 'deadline_passed', stepId: 'plan', deadlineAt: D1 },
    options: ['retry', 'rewind', 'cancel'],
    remindAt: REMIND,
  },
  {
    type: 'batch.rewound',
    batchId: '14-1',
    toStepId: 'plan',
    by: 'alice',
    via: 'plugin',
    shas: { 'acme/app': SHA },
  },
  ordered(15),
  stuck(15, {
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
  }),
  ordered(16),
  { type: 'batch.on_tap', batchId: '16-1', pullRequests: ['https://github.com/acme/app/pull/7'] },
  ordered(17),
  {
    type: 'batch.cancelled',
    at: '2026-10-15T12:00:00.000Z',
    batchId: '17-1',
    by: 'bob',
    via: 'comment',
  },
  ordered(18),
  waiting(18, { kind: 'merge', pullRequest: 'https://github.com/acme/app/pull/8' }),
  ordered(19),
  waiting(19, { kind: 'sibling', batchId: '13-1' }),
  ordered(20),
  stuck(20, {
    kind: 'blocked',
    stepId: 'review',
    blockerKind: 'environment',
    summary: 'denied Bash(curl)',
  }),
  ordered(21),
  stuck(21, { kind: 'attempts_exhausted', stepId: 'test', attempts: 3, lastReason: 'tests fail' }),
  ordered(22),
  stuck(22, { kind: 'waiting_for_session', stepId: 'analyze' }),
  ordered(23),
  stuck(23, {
    kind: 'stalled',
    stepId: 'implement',
    lastProgressAt: '2026-10-15T11:00:00.000Z',
    turnsWithoutProgress: 12,
  }),
  ordered(24),
  stuck(24, { kind: 'deadline_passed', stepId: 'plan', deadlineAt: D1 }),
  ordered(25),
  stuck(25, { kind: 'routing', deadlineAt: D1 }),
];

// The fold refuses it: an attempt that was never scheduled starts.
const invalidLog: Event[] = [
  ordered(11),
  {
    type: 'step.started',
    at: '2026-10-15T12:00:00.000Z',
    batchId: '11-1',
    stepId: 'plan',
    attempt: 1,
  },
];

describe('foedrum: the command line', () => {
  it('lists the commands for --help and -h', async (t) => {
    const help = await run(['--help']);
    assert.equal(help.exitCode, 0);
    assert.equal(help.stderr, '');
    snapshot(t, help.stdout);
    assert.deepEqual(await run(['-h']), help);
    // The option every command of the registry takes (ADR 0125).
    assert.match(help.stdout, /^Every command takes --via <plugin\|terminal>/m);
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
    const openStore = () => storeWith([ordered(12)]);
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
    // --via is the registry's commands' (ADR 0125).
    assertUsageError(
      await run(['serve', '--via', 'plugin']),
      'foedrum serve: unknown option "--via"',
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
    const result = await run(['status'], { openStore: () => storeWith(brewery), config: roomy });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, '');
    snapshot(t, result.stdout);
  });

  it('escapes control characters in what brewers wrote, so they cannot drive the terminal', async () => {
    // An OSC 52 clipboard write and a cursor move, in a model-written summary and reason.
    const events: Event[] = [
      ordered(11),
      { type: 'step.scheduled', batchId: '11-1', stepId: 'plan', attempt: 1, deadlineAt: D1 },
      {
        type: 'step.started',
        at: '2026-10-15T12:00:00.000Z',
        batchId: '11-1',
        stepId: 'plan',
        attempt: 1,
      },
      {
        type: 'step.finished',
        at: '2026-10-15T12:00:00.000Z',
        batchId: '11-1',
        stepId: 'plan',
        attempt: 1,
        outcome: { kind: 'failed', retryable: false, reason: 'red\u001b[1A\u001b[2Kgreen' },
      },
      stuck(11, {
        kind: 'blocked',
        stepId: 'plan',
        blockerKind: 'findings',
        summary: 'copy\u001b]52;c;aGk=\u0007\u009b done',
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
      openStore: () => storeWith([ordered(11)]),
      config: roomy,
    });
    assert.equal(
      result.stdout,
      '1 batch\n\n  11-1  #11  queued  to be routed by 2026-12-31 00:00 UTC\n',
    );
  });

  // The Brewery issue that is the order of a claimed issue (ADR 0144).
  const opened: Event = {
    type: 'effect.applied',
    key: '["app-11","order.issue"]',
    result: 200,
  };

  it('names a claimed target-repository issue by its alias until its Brewery issue is opened (ADR 0144)', async () => {
    const target: Event = {
      type: 'batch.ordered',
      batchId: 'app-11',
      order: { issue: 11, repo: 'acme/app' },
      routeBy: '2026-12-31T00:00:00.000Z',
    };
    const result = await run(['status'], { openStore: () => storeWith([ordered(11), target]) });
    assert.match(result.stdout, /^ +11-1 +#11 +queued/m);
    assert.match(result.stdout, /^ +app-11 +app#11 +queued/m);
    const after = await run(['status'], {
      openStore: () => storeWith([ordered(11), target, opened]),
    });
    assert.match(after.stdout, /^ +app-11 +#200 \(app#11\) +queued/m);
  });

  it('names both issues of a claimed issue in stuck, and its repository in replay (ADR 0144)', async () => {
    const events: Event[] = [
      {
        type: 'batch.ordered',
        batchId: 'app-11',
        order: { issue: 11, repo: 'acme/app' },
        routeBy: '2026-12-31T00:00:00.000Z',
      },
      opened,
      {
        ...stuck(11, { kind: 'routing', deadlineAt: '2026-12-31T00:00:00.000Z' }),
        batchId: 'app-11',
      } as Event,
    ];
    const listed = await run(['stuck'], { openStore: () => storeWith(events) });
    assert.match(listed.stdout, /app-11 +#200 \(app#11\) /);
    const replayed = await run(['replay', '200'], { openStore: () => storeWith(events) });
    assert.match(replayed.stdout, /^Batch app-11, issue acme\/app#11$/m);
  });

  // #238, ADR 0091: the limit and its reset, as claude gave them, tell a human when to retry.
  it('shows the usage limit a batch is Stuck on, with its reset', async () => {
    const summary =
      'claude hit its weekly limit, which resets Mon 12:00am: retry the step after that';
    const events: Event[] = [
      ordered(11),
      stuck(11, { kind: 'blocked', stepId: 'brew', blockerKind: 'environment', summary }),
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
      ordered(11),
      ordered(12),
      { type: 'step.scheduled', batchId: '11-1', stepId: 'brew', attempt: 1, deadlineAt: D1 },
      {
        type: 'step.started',
        at: '2026-10-15T12:00:00.000Z',
        batchId: '11-1',
        stepId: 'brew',
        attempt: 1,
        worktree: {
          repo: 'acme/app',
          path: '/work/acme.app/attempts/11-1/brew/1',
          branch: 'foedrum/11-1/brew/1',
          commit: START,
        },
      },
      {
        type: 'step.finished',
        at: '2026-10-15T12:00:00.000Z',
        batchId: '11-1',
        stepId: 'brew',
        attempt: 1,
        outcome: { kind: 'succeeded', output: {} },
      },
      {
        type: 'batch.cancelled',
        at: '2026-10-15T12:00:00.000Z',
        batchId: '11-1',
        by: 'ann',
        via: 'terminal',
      },
    ];

    it("lists them after the batches, from the claims and git's readings", async () => {
      const asked: [string[], [string, string][]][] = [];
      const result = await run(['status'], {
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
          '  11-1  #11  done    cancelled by ann via terminal',
          '  12-1  #12  queued  to be routed by 2026-12-31 00:00 UTC',
          '',
          '1 kept branch: commits of ended batches that no push recorded (ADR 0084); take them, then drop the branch',
          '',
          '  11-1  foedrum/11-1/brew/1  2 commits past the start  in /src/app: git branch -D foedrum/11-1/brew/1',
          '',
        ].join('\n'),
        stderr: '',
      });
    });

    it('adds nothing when the branch is gone, and reads no git when no ended batch has one', async () => {
      let reads = 0;
      const gone = await run(['status'], {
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
      const none = await run(['status'], { openStore: () => storeWith([ordered(11)]) });
      assert.equal(none.exitCode, 0, none.stderr);
    });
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
    const store = storeWith([ordered(11), ordered(12), ordered(13)]);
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
  // A choice of one of Foedrum's default recipes, with the type it records (ADR 0365).
  const chosen = (batchId: string, recipe: string): Event => ({
    type: 'batch.recipe_chosen',
    batchId,
    recipe,
    recipeType: ['mash', 'mash-in', 'deep-mash'].includes(recipe) ? 'mash' : 'brew',
    reason: `label recipe:${recipe}`,
    source: 'label',
  });
  // One attempt of `stepId`, finished with `usage` (none when it reported none).
  const attempt = (
    batchId: string,
    stepId: string,
    n: number,
    usage?: [number, number, number, number],
  ): Event[] => [
    { type: 'step.scheduled', batchId, stepId, attempt: n, deadlineAt: D1 },
    { type: 'step.started', at: '2026-10-15T12:00:00.000Z', batchId, stepId, attempt: n },
    {
      type: 'step.finished',
      at: '2026-10-15T12:00:00.000Z',
      batchId,
      stepId,
      attempt: n,
      outcome: { kind: 'succeeded', output: {} },
      ...(usage === undefined
        ? {}
        : {
            usage: {
              inputTokens: usage[0],
              outputTokens: usage[1],
              cacheReadTokens: usage[2],
              cacheWriteTokens: usage[3],
            },
          }),
    },
  ];
  const subOrder = (issue: number, plan?: Extract<Event, { type: 'batch.ordered' }>['plan']) =>
    ({ ...ordered(issue, '11-1'), ...(plan === undefined ? {} : { plan }) }) as Event;

  // Order #11 mashed: the Innkeeper's mash-in, then mash's plan and a lens step, its plan applied
  // as sub-orders #21 and #22; #30, another order, brews beside it.
  const mashed: Event[] = [
    ordered(11),
    ordered(30),
    chosen('11-1', 'mash-in'),
    ...attempt('11-1', 'ask', 1, [100, 20, 1000, 0]),
    chosen('30-1', 'nip'),
    ...attempt('30-1', 'build', 1, [9000, 9000, 9000, 9000]),
    chosen('11-1', 'mash'),
    ...attempt('11-1', 'plan', 1, [200, 40, 2000, 300]),
    ...attempt('11-1', 'sizing', 1, [10, 5, 0, 0]),
    {
      type: 'order.decomposed',
      batchId: '11-1',
      subOrders: [
        { issue: 21, repo: 'acme/app', entry: 'api' },
        { issue: 22, repo: 'acme/app', entry: 'ui' },
      ],
      dependencies: [],
    },
    subOrder(22),
    subOrder(21, { batchId: '11-1', stepId: 'plan', attempt: 1, entry: 'api' }),
    chosen('21-1', 'nip'),
    chosen('22-1', 'nip'),
    ...attempt('22-1', 'build', 1, [3000, 600, 10000, 500]),
    ...attempt('21-1', 'build', 1, [1000, 200, 5000, 100]),
    // A retry that reported no usage counts as none.
    ...attempt('21-1', 'build', 2),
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
      ordered(30),
      chosen('30-1', 'nip'),
      ...attempt('30-1', 'build', 1, [1000, 200, 3000, 0]),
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
    // app-11 brews acme/app#11, whose order is the Brewery issue #200 (ADR 0144); 11-1 is the
    // Brewery's own #11, which neither form names.
    const claimed: Event[] = [
      ordered(11),
      ...attempt('11-1', 'build', 1, [7, 7, 7, 7]),
      {
        type: 'batch.ordered',
        batchId: 'app-11',
        order: { issue: 11, repo: 'acme/app' },
        routeBy: '2026-12-31T00:00:00.000Z',
      },
      { type: 'effect.applied', key: '["app-11","order.issue"]', result: 200 },
      ...attempt('app-11', 'build', 1, [50, 5, 0, 0]),
    ];
    const config = () =>
      BreweryConfig.parse({
        repositories: {
          'acme/app': {
            checks: { build: null, typecheck: null, lint: null, format: null, test: null },
            alias: 'app',
          },
        },
      });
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
      ordered(11),
      chosen('11-1', 'mash-in'),
      ...attempt('11-1', 'ask', 1, [100, 20, 1000, 0]),
      chosen('11-1', 'nip'),
      ...attempt('11-1', 'build', 1, [1000, 200, 5000, 100]),
    ];
    const result = await run(['status', '11'], { openStore: () => storeWith(routed) });
    assert.match(
      result.stdout,
      /\nplanning: 1,120 tokens \(100 input, 20 output, 1,000 cache read, 0 cache write\)\nbrewing: 6,300 tokens \(1,000 input, 200 output, 5,000 cache read, 100 cache write\)\n$/,
    );
  });

  // A choice that recorded its recipe's type (ADR 0365).
  const typed = (batchId: string, recipe: string, recipeType: 'mash' | 'brew'): Event => ({
    type: 'batch.recipe_chosen',
    batchId,
    recipe,
    recipeType,
    reason: `label recipe:${recipe}`,
    source: 'label',
  });

  it("status counts a Brewery's own recipe of type mash, under a new name, as planning (ADR 0365)", async () => {
    // wort plans under a name no list knows; the batch then brews with nip.
    const planned: Event[] = [
      ordered(11),
      typed('11-1', 'wort', 'mash'),
      ...attempt('11-1', 'plan', 1, [100, 20, 1000, 0]),
      typed('11-1', 'nip', 'brew'),
      ...attempt('11-1', 'build', 1, [1000, 200, 5000, 100]),
    ];
    const result = await run(['status', '11'], { openStore: () => storeWith(planned) });
    assert.match(
      result.stdout,
      /\nplanning: 1,120 tokens \(100 input, 20 output, 1,000 cache read, 0 cache write\)\nbrewing: 6,300 tokens \(1,000 input, 200 output, 5,000 cache read, 100 cache write\)\n$/,
    );
  });

  it('status counts a recipe its choice recorded as of type brew as brewing, though it is named mash (ADR 0365)', async () => {
    const built: Event[] = [
      ordered(11),
      typed('11-1', 'mash', 'brew'),
      ...attempt('11-1', 'build', 1, [1000, 200, 5000, 100]),
    ];
    const result = await run(['status', '11'], { openStore: () => storeWith(built) });
    assert.match(
      result.stdout,
      /\nplanning: none reported\nbrewing: 6,300 tokens \(1,000 input, 200 output, 5,000 cache read, 100 cache write\)\n$/,
    );
  });

  it('status counts an attempt whose choice recorded no type as brewing, though it is named mash (ADR 0372): regression test', async () => {
    // A choice with no recipeType, which the schema still admits: status reads no name instead.
    const untyped: Event = {
      type: 'batch.recipe_chosen',
      batchId: '11-1',
      recipe: 'mash',
      reason: 'label recipe:mash',
      source: 'label',
    };
    const events: Event[] = [
      ordered(11),
      untyped,
      ...attempt('11-1', 'plan', 1, [1000, 200, 5000, 100]),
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
      ordered(11),
      ...attempt('11-1', 'plan', 1, [100, 20, 1000, 0]),
      typed('11-1', 'wort', 'mash'),
    ];
    const result = await run(['status', '11'], { openStore: () => storeWith(unrouted) });
    assert.match(
      result.stdout,
      /\nplanning: 1,120 tokens \(100 input, 20 output, 1,000 cache read, 0 cache write\)\nbrewing: none reported\n$/,
    );
  });

  // acme/app#11, claimed under the alias app, beside the Brewery's own #11, mashed into #21.
  const appConfig = () =>
    BreweryConfig.parse({
      repositories: {
        'acme/app': {
          checks: { build: null, typecheck: null, lint: null, format: null, test: null },
          alias: 'app',
        },
      },
    });
  const beside: Event[] = [
    ordered(11),
    ...attempt('11-1', 'build', 1, [7, 7, 7, 7]),
    {
      type: 'order.decomposed',
      batchId: '11-1',
      subOrders: [{ issue: 21, repo: 'acme/app' }],
      dependencies: [],
    },
    subOrder(21),
    ...attempt('21-1', 'build', 1, [3, 3, 3, 3]),
    {
      type: 'batch.ordered',
      batchId: 'app-11',
      order: { issue: 11, repo: 'acme/app' },
      routeBy: '2026-12-31T00:00:00.000Z',
    },
    { type: 'effect.applied', key: '["app-11","order.issue"]', result: 200 },
    ...attempt('app-11', 'build', 1, [50, 5, 0, 0]),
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
    // Before its Brewery issue opens, the target issue is all there is (ADR 0329).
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
    // app-11's Brewery issue #200 was found gone at its release, so app-11-2 opened #250 (ADR 0144).
    const twice: Event[] = [
      {
        type: 'batch.ordered',
        batchId: 'app-11',
        order: { issue: 11, repo: 'acme/app' },
        routeBy: '2026-12-31T00:00:00.000Z',
      },
      { type: 'effect.applied', key: '["app-11","order.issue"]', result: 200 },
      ...attempt('app-11', 'build', 1, [50, 5, 0, 0]),
      { type: 'effect.applied', key: '["app-11","release.order"]', result: 'gone' },
      {
        type: 'batch.ordered',
        batchId: 'app-11-2',
        order: { issue: 11, repo: 'acme/app' },
        routeBy: '2026-12-31T00:00:00.000Z',
      },
      { type: 'effect.applied', key: '["app-11-2","order.issue"]', result: 250 },
      ...attempt('app-11-2', 'build', 1, [9000, 0, 0, 0]),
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
      {
        type: 'batch.ordered',
        batchId: 'web-11',
        order: { issue: 11, repo: 'acme/web' },
        routeBy: '2026-12-31T00:00:00.000Z',
      },
      ...attempt('web-11', 'build', 1, [9000, 0, 0, 0]),
      {
        type: 'batch.ordered',
        batchId: 'app-11',
        order: { issue: 11, repo: 'acme/app' },
        routeBy: '2026-12-31T00:00:00.000Z',
      },
      ...attempt('app-11', 'build', 1, [50, 5, 0, 0]),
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

  it('status of an order shows the interactive driver that leases one of its batches', async () => {
    const store = storeWith([ordered(11)]);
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
    // #21 brewed, then a new breakdown of #11 left it out: its tokens were still spent (ADR 0014).
    const replanned: Event[] = [
      ordered(11),
      {
        type: 'order.decomposed',
        batchId: '11-1',
        subOrders: [
          { issue: 21, repo: 'acme/app' },
          { issue: 22, repo: 'acme/app' },
        ],
        dependencies: [],
      },
      subOrder(21),
      ...attempt('21-1', 'build', 1, [20000, 0, 0, 0]),
      {
        type: 'order.decomposed',
        batchId: '11-1',
        subOrders: [{ issue: 22, repo: 'acme/app' }],
        dependencies: [],
      },
      subOrder(22),
      ...attempt('22-1', 'build', 1, [300, 0, 0, 0]),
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

  it('status --watch with an order is refused, since the board shows every batch', async () => {
    assert.deepEqual(await run(['status', '11', '--watch']), {
      exitCode: 1,
      stdout: '',
      stderr: 'foedrum status: --watch shows every batch; give it without an order\n',
    });
  });

  it('status without an order prints the board as before', async () => {
    const result = await run(['status'], { openStore: () => storeWith(mashed), config: roomy });
    assert.equal(result.exitCode, 0);
    assert.match(result.stdout, /^4 batches\n/);
    assert.doesNotMatch(result.stdout, /planning|brewing:/);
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
    // No other command takes --as.
    assertUsageError(
      await run(['retry', '12', '--as', 'ann']),
      'foedrum retry: unknown option "--as"',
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
    const finished = (attempt: number, outcome: StepOutcome): Event[] => [
      { type: 'step.scheduled', ...step, attempt, deadlineAt: D1 },
      { type: 'step.started', at: '2026-10-15T12:00:00.000Z', ...step, attempt },
      { type: 'step.finished', at: '2026-10-15T12:00:00.000Z', ...step, attempt, outcome },
    ];
    const question = {
      q: 'Which?',
      options: ['a', 'b'],
      recommended: 'a',
      whyBlocking: 'It matters',
    };
    const events = [
      ordered(11),
      ...finished(1, { kind: 'needs_input', questions: [question] }),
      ...finished(2, { kind: 'cancelled' }),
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
