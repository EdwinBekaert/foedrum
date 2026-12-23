// The red proof of a repository with a test map, through createMappedProof alone on
// fakes: what the factory reads and runs before it judges, and what it ends the step with.
// judgeMapped's own cases are red-proof-mapped.test.ts's.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { RepositoryChecks } from '../../src/checks/gravity.ts';
import { createMappedProof, type MappedProofOptions } from '../../src/checks/mapped-proof.ts';
import { moduleReports, type ReportFiles } from '../../src/checks/module-reports.ts';
import { readingOn } from '../../src/checks/setup.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import { type Batch, fold } from '../../src/engine/fold.ts';
import { survivorText } from '../../src/engine/survivors.ts';
import type { BoundedRead } from '../../src/platform/bounded-read.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { TestMapModule } from '../../src/schemas/test-map.ts';
import type { GitResult } from '../../src/workspace/git.ts';
import { fakeGit, ok } from '../helpers/attempt-worktrees.ts';
import { gitOnHistory, lineOf, type Parents } from '../helpers/commit-history.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { attemptStartedAt, tipOf } from '../helpers/gauge-attempts.ts';

const root = join('/work', 'acme.api', 'attempts', '12-1', 'red', '1');
const clone = join('/work', 'acme.api', 'clone.git');
const deadlineAt = '2026-10-18T12:30:00.000Z';
const ref = { batchId: '12-1', stepId: 'red', attempt: 1 };
/** Where the Gauger's first attempt started, which is the batch's base here. */
const start = 'a'.repeat(40);
/** Where the red step's worktree started, the tip its maps and its deleted files are read at. */
const redStart = 'b'.repeat(40);
const roundStart = 'd'.repeat(40);
const worktree = { repo: 'acme/api', path: root, branch: 'foedrum/12-1/red/1', commit: redStart };
/** The range of the Gauger's first attempt: where it started to the tip it recorded. */
const whole = `${start}..${tipOf(1)}`;

const ordered: Event[] = [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'nip', reason: 'l', source: 'label' }),
];
const gauged = attemptStartedAt('gauge', 1, start);
const redStarted = attemptStartedAt('red', 1, redStart).slice(0, 2);

const repository: RepositoryChecks = {
  build: null,
  typecheck: null,
  lint: null,
  format: null,
  test: 'npm test',
};

const derivedFrom = { globs: ['**/package.json'], paths: ['package.json'] };
const web: TestMapModule = {
  name: 'web',
  code: ['src/**'],
  tests: { paths: ['test/**'] },
  testReport: { format: 'tap', path: 'web.tap' },
  coverage: 'none',
};
const api: TestMapModule = {
  name: 'api',
  code: ['api/src/**'],
  tests: { paths: ['api/test/**'] },
  testReport: { format: 'junit', path: 'api.xml' },
  coverage: { format: 'lcov', path: 'api/lcov.info' },
};
const mapOf = (...modules: TestMapModule[]): MapRead => ({
  kind: 'map',
  map: { derivedFrom, modules },
});

/** A new test file as git diffs it: three added lines from line 1, the second an assertion. */
const changing = (...files: string[]): string =>
  files
    .map((file) =>
      [
        `diff --git a/${file} b/${file}`,
        '--- /dev/null',
        `+++ b/${file}`,
        '@@ -0,0 +1,3 @@',
        "+test('adds two numbers', () => {",
        '+  assert.equal(add(1, 2), 3);',
        '+});',
        '',
      ].join('\n'),
    )
    .join('');

/** A removed test file as git diffs it. */
const removing = (...files: string[]): string =>
  files
    .map((file) =>
      [
        `diff --git a/${file} b/${file}`,
        `--- a/${file}`,
        '+++ /dev/null',
        '@@ -1 +0,0 @@',
        "-test('adds two numbers', () => {});",
        '',
      ].join('\n'),
    )
    .join('');

/** A step attempt that started at `from`, committed up to `tip` and succeeded. */
const committed = (stepId: string, attempt: number, from: string, tip: string): Event[] => {
  const [scheduled, started, finished] = attemptStartedAt(stepId, attempt, from);
  assert.ok(scheduled && started && finished?.type === 'step.finished');
  return [scheduled, started, { ...finished, tip }];
};

/** Node's TAP: a failing test has its error and its location in the file, passing ones neither. */
const failingTap = (file = 'test/add.test.mjs'): string =>
  [
    'TAP version 13',
    'not ok 1 - adds two numbers',
    '  ---',
    `  location: '${join(root, file).replaceAll('\\', '\\\\')}:1:1'`,
    "  error: 'not implemented'",
    '  ...',
    '1..1',
  ].join('\n');
const passingTap = 'TAP version 13\nok 1 - serves\n1..1';
const compileTap = [
  'TAP version 13',
  "# SyntaxError: The requested module '../src/add.mjs' does not provide an export named 'add'",
  'not ok 1 - test/add.test.mjs',
  '  ---',
  "  error: 'test failed'",
  '  ...',
  '1..1',
].join('\n');
/** A load error beside a passing test the report places in an older test file. */
const loadErrorTap = [
  'TAP version 13',
  "# SyntaxError: The requested module '../src/add.mjs' does not provide an export named 'add'",
  'ok 1 - adds two numbers',
  '  ---',
  "  location: 'test/old.test.mjs:1:1'",
  '  ...',
  '1..1',
].join('\n');
const passingXml = '<testsuites><testcase name="serves"/></testsuites>';

/** The reports a run wrote, by the pattern the map names them with: where they are, and their text. */
const wrote = (texts: Record<string, string>) => ({
  found: Object.fromEntries(
    Object.keys(texts).map((pattern) => [pattern, [join(root, ...pattern.split('/'))]]),
  ),
  files: Object.fromEntries(
    Object.entries(texts).map(([pattern, text]) => [
      join(root, ...pattern.split('/')),
      { kind: 'text', text } as BoundedRead,
    ]),
  ),
});
const webWrote = (tap = failingTap()) => wrote({ 'web.tap': tap });
const webTap = join(root, 'web.tap');

const nul = (...paths: string[]): string => paths.map((path) => `${path}\0`).join('');
const gitFailure = (stderr: string): GitResult => ({ code: 128, stdout: '', stderr });
const failedWith = (reason: string) => ({ kind: 'failed', retryable: false, reason });
const blockedOn = (blockerKind: string, summary: string) => ({
  kind: 'blocked',
  blockerKind,
  summary,
});
const refusal = (why: string) => failedWith(`the red proof of step gauge failed: ${why}`);
const loadError = (why: string) =>
  refusal(`the run has a load, compile, import or collection error: ${why}`);
const green = refusal('no test fails, so none shows the behaviour missing');

const batchOf = (events: Event[]): Batch =>
  fold(events).batches.get('12-1') ?? assert.fail('the events start no batch');

const prove = async ({
  events = [...ordered, ...gauged, ...redStarted],
  maps = { [start]: mapOf(web), [redStart]: mapOf(web) } as Record<string, MapRead>,
  /** Whether the runner is given a test map reader at all. */
  hasTestMap = true,
  keptIn = undefined as 'repo' | 'brewery' | undefined,
  /** Where the batch's change starts: what its base read gives. */
  base = start as string | undefined,
  checks = repository,
  /**
   * The diff of each range `from..to` git is asked for. A range it lacks is read from `trees` when
   * they hold both ends, else it adds nothing when it starts at the base, else is a bad revision.
   */
  diffs = { [whole]: changing('test/add.test.mjs') } as Record<string, string | GitResult>,
  deleted = '' as string | GitResult,
  atBase = '' as string | GitResult,
  /** The paths git holds at a commit: a commit it lacks lists as the base does. */
  trees = {} as Record<string, string[] | GitResult>,
  found = {} as Record<string, string[]>,
  files = {} as Record<string, BoundedRead>,
  /** Why a pattern is refused, by pattern: before the run, and only once the run is over. */
  refused = {} as Record<string, string>,
  refusedAfterRun = {} as Record<string, string>,
  folders = [] as string[],
  /** What each command's run answers, by command: exit code 1 with no output unless it says. */
  runs = {} as Record<string, Partial<Awaited<ReturnType<MappedProofOptions['runCheck']>>>>,
  /** The repository's setup, when it has one. */
  setup = undefined as { command: string; exitCode: number } | undefined,
  clearFails = undefined as string | undefined,
  platform = 'linux' as NodeJS.Platform,
  realPathOf = (path: string) => path,
  cellarman = undefined as MappedProofOptions['cellarman'],
  testsTaster = undefined as MappedProofOptions['testsTaster'],
  /** The history git answers `merge-base --is-ancestor` from: a commit it lacks fails git. */
  history = {} as Parents,
  /** The attempt's abort signal. */
  signal = new AbortController().signal,
  /** Commits only the batch's clone holds: git asked in any other folder does not know them. */
  cloneOnly = [] as string[],
  /** The text of a file at a commit, from its `commit:path`: a file it lacks is not in git. */
  textOf = (_spec: string): string | undefined => undefined,
} = {}) => {
  const order: string[] = [];
  let over = false;
  const listing = (answer: string | GitResult): GitResult =>
    typeof answer === 'string' ? ok(answer) : answer;
  const {
    git: reading,
    calls,
    options,
  } = fakeGit((cwd, args) => {
    order.push(`git ${args.join(' ')}`);
    const unknown = cwd === clone ? undefined : cloneOnly.find((commit) => args.includes(commit));
    if (unknown !== undefined) return gitFailure(`fatal: Not a valid object name ${unknown}\n`);
    if (args[0] === 'cat-file') {
      const text = textOf(args.at(-1) ?? '');
      return text === undefined ? gitFailure('fatal: path does not exist\n') : ok(text);
    }
    if (args.includes('--diff-filter=D')) return listing(deleted);
    if (args[0] === 'ls-tree') {
      const held = trees[args.find((arg) => arg in trees) ?? ''];
      if (held === undefined) return listing(atBase);
      return Array.isArray(held) ? ok(nul(...held)) : held;
    }
    // `git diff <from> <to>`: a range the repository does not have is a bad revision.
    const [from = '', to = ''] = args
      .flatMap((arg) => arg.split(/\.{2,3}/))
      .filter((arg) => /^[0-9a-f]{40}$/.test(arg));
    const range = `${from}..${to}`;
    const [before, after] = [trees[from], trees[to]];
    if (Array.isArray(before) && Array.isArray(after)) {
      const named = args.includes('--name-only');
      if (!named && diffs[range] !== undefined) return listing(diffs[range]);
      const added = after.filter((path) => !before.includes(path));
      const removed = before.filter((path) => !after.includes(path));
      const only = args.find((arg) => arg.startsWith('--diff-filter='))?.split('=')[1];
      if (!named) return ok(changing(...added) + removing(...removed));
      return ok(nul(...(only === 'A' ? added : [...added, ...removed])));
    }
    const answer = diffs[range] ?? (from === base ? '' : undefined);
    return listing(answer ?? gitFailure(`fatal: bad revision '${range}'\n`));
  });
  const { git } = gitOnHistory(history, reading);
  const reports: ReportFiles = {
    clear: (file) => {
      order.push(`clear ${file}`);
      if (clearFails !== undefined) throw new Error(clearFails);
    },
    read: (file) => {
      order.push(`read ${file}`);
      return files[file] ?? { kind: 'missing' };
    },
  };
  const find = (pattern: string) => {
    order.push(`find ${pattern}`);
    const why = refused[pattern] ?? (over ? refusedAfterRun[pattern] : undefined);
    return why === undefined ? { paths: found[pattern] ?? [] } : { refused: why };
  };
  const isFolder = (path: string): boolean => folders.includes(path);
  const { proveRed } = createMappedProof({
    git,
    clone: () => clone,
    repositoryChecks: () => checks,
    platform,
    reports,
    testReportsOf: moduleReports({ reports, find, isFolder }),
    readingIn: (check, result) => readingOn(check, result, false),
    runCheck: async (check) => {
      order.push(`run ${check.command}`);
      over = true;
      return {
        exitCode: 1,
        stdout: '',
        stderr: '',
        output: '',
        durationMs: 0,
        ...runs[check.command],
      };
    },
    prepare: () => {
      if (setup === undefined) return undefined;
      order.push(`setup ${setup.command}`);
      const result = {
        exitCode: setup.exitCode,
        stdout: '',
        stderr: '',
        output: '',
        durationMs: 0,
      };
      const check = { kind: 'run', setup: true, command: setup.command } as const;
      return Promise.resolve([readingOn(check, result, false)]);
    },
    ...(hasTestMap
      ? {
          testMap: {
            at: async (_repo: string, commit: string) => maps[commit] ?? { kind: 'none' as const },
            reports: find,
            realPath: realPathOf,
            isFolder,
            ...(keptIn === undefined ? {} : { keptIn: () => keptIn }),
          },
        }
      : {}),
    ...(cellarman === undefined ? {} : { cellarman }),
    ...(testsTaster === undefined ? {} : { testsTaster }),
  });
  const end = await proveRed(
    batchOf(events),
    ref,
    worktree,
    deadlineAt,
    'gauge',
    signal,
    async () => base,
  );
  return { end, order, calls, options };
};

/** The lines of the log that are no git call. */
const apart = (order: readonly string[]): string[] =>
  order.filter((line) => !line.startsWith('git '));
const ran = (order: readonly string[]): string[] => order.filter((line) => line.startsWith('run '));

describe('createMappedProof: a red proof with a test map (ADR 0274)', () => {
  it('clears the report, runs the test check once, reads the report and proves the step on its failing test', async () => {
    const { end, order, calls } = await prove(webWrote());
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.deepEqual(apart(order), [
      'find web.tap',
      `clear ${webTap}`,
      'run npm test',
      'find web.tap',
      `read ${webTap}`,
    ]);
    // Every git read is in the clone, never the worktree.
    assert.ok(calls.every(([cwd]) => cwd === clone));
    // The reading names the failing test the report names, not only the run's tail.
    assert.deepEqual(end.readings, [
      {
        result: 'exited',
        check: 'test',
        command: 'npm test',
        durationMs: 0,
        exitCode: 1,
        tail: '',
        failing: { tests: ['adds two numbers'], more: 0 },
      },
    ]);
  });

  it('reads the report, never the exit code: a run that exited 0 can prove, one that exited 1 can fail', async () => {
    const passing = await prove({ ...webWrote(), runs: { 'npm test': { exitCode: 0 } } });
    assert.deepEqual(passing.end.ending, { kind: 'succeeded', output: null });
    const failing = await prove(webWrote(passingTap));
    assert.deepEqual(failing.end.ending, green);
    // A run with no failing test names none on its reading.
    assert.deepEqual(
      failing.end.readings?.map((reading) => reading.result === 'exited' && reading.failing),
      [undefined],
    );
  });

  it('refuses a run whose report has a load error and keeps the run as its reading', async () => {
    const { end } = await prove(webWrote(compileTap));
    assert.deepEqual(
      end.ending,
      loadError(
        "SyntaxError: The requested module '../src/add.mjs' does not provide an export named 'add'",
      ),
    );
    assert.deepEqual(
      end.readings?.map((reading) => reading.result === 'exited' && reading.exitCode),
      [1],
    );
  });

  it("ends a run killed at the step's deadline as any check, retryably, and reads no report", async () => {
    const { end, order } = await prove({
      ...webWrote(),
      runs: { 'npm test': { exitCode: null, killed: 'timed-out' } },
    });
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: true,
      reason: 'the check "test" (npm test) did not finish within the step\'s deadline',
      timedOut: true,
    });
    assert.deepEqual(
      end.readings?.map((reading) => reading.result),
      ['killed'],
    );
    assert.deepEqual(
      order.filter((line) => line.startsWith('read ')),
      [],
    );
  });

  it("refuses a step whose changed files lie outside the map's test areas", async () => {
    const { end } = await prove({
      ...webWrote(passingTap),
      diffs: { [whole]: changing('spec/add.test.mjs') },
    });
    assert.deepEqual(
      end.ending,
      refusal(
        'the step changed no file in a test area of the test map, nor in a module whose tests are inline',
      ),
    );
  });

  it('places a failing test by the files the step changed: one in another file refuses the step', async () => {
    const { end } = await prove(webWrote(failingTap('test/other.test.mjs')));
    assert.deepEqual(
      end.ending,
      refusal(
        'no failing test lies in a test file the step changed: test "adds two numbers" fails in test/other.test.mjs',
      ),
    );
  });

  it('refuses a JUnit report that places a skip in a line the step added', async () => {
    const skipped = `<testsuites>
  <testcase name="serves"/>
  <testcase name="later" file="api/test/b.test.mjs" line="2"><skipped/></testcase>
</testsuites>`;
    const { end } = await prove({
      ...wrote({ 'web.tap': failingTap(), 'api.xml': skipped, 'api/lcov.info': '' }),
      maps: { [start]: mapOf(web, api), [redStart]: mapOf(web, api) },
      diffs: { [whole]: changing('test/add.test.mjs', 'api/test/b.test.mjs') },
    });
    assert.deepEqual(
      end.ending,
      refusal(
        'test "later" is skipped at api/test/b.test.mjs:2, a line the step added, so it proves nothing',
      ),
    );
  });

  it("places a test the run writes under the worktree's real path, which the file system tells", async () => {
    const real = join('/private', root);
    const located = failingTap().replace(
      root.replaceAll('\\', '\\\\'),
      real.replaceAll('\\', '\\\\'),
    );
    const linked = await prove({
      ...webWrote(located),
      realPathOf: (path) => (path === root ? real : path),
    });
    assert.deepEqual(linked.end.ending, { kind: 'succeeded', output: null });
    // Without the link the place is outside the worktree.
    const unlinked = await prove(webWrote(located));
    assert.match(
      unlinked.end.ending.kind === 'failed' ? unlinked.end.ending.reason : '',
      /no failing test lies in a test file the step changed/,
    );
  });

  it("folds a report path's case against git's only where the file system folds it", async () => {
    const upper = failingTap('Test/Add.test.mjs');
    const folded = await prove({ ...webWrote(upper), platform: 'darwin' });
    assert.deepEqual(folded.end.ending, { kind: 'succeeded', output: null });
    const exact = await prove(webWrote(upper));
    assert.match(
      exact.end.ending.kind === 'failed' ? exact.end.ending.reason : '',
      /no failing test lies in a test file the step changed/,
    );
  });
});

describe('createMappedProof: what a red proof is refused before its run (ADR 0274, ADR 0297)', () => {
  const needs = (kept: string) =>
    `recipe nip proves its tests red, which needs a test map of acme/api: ${kept}`;

  it('is blocked on the environment, reading no commit and running nothing, for a repository with no test map', async () => {
    const { end, order } = await prove({ maps: {} });
    assert.deepEqual(
      end.ending,
      blockedOn(
        'environment',
        needs('commit .foedrum/test-map.jsonc to acme/api, or add a survey step to the recipe'),
      ),
    );
    assert.deepEqual(order, []);
    // Nor does the runner's lack of a map reader read one.
    const unread = await prove({ hasTestMap: false });
    assert.deepEqual(unread.end.ending, end.ending);
  });

  it('names the file to add to the Brewery when the Brewery keeps the map', async () => {
    const { end } = await prove({ maps: {}, keptIn: 'brewery' });
    assert.deepEqual(
      end.ending,
      blockedOn(
        'environment',
        needs('the Brewery keeps it and has none, so add test-maps/acme/api.jsonc to the Brewery'),
      ),
    );
  });

  it("sticks a proof whose base's map cannot be read, and fails one whose own map cannot be", async () => {
    const bad: MapRead = { kind: 'unreadable', reason: 'it is not JSONC' };
    const baseBad = await prove({ maps: { [start]: bad, [redStart]: mapOf(web) } });
    assert.deepEqual(
      baseBad.end.ending,
      blockedOn(
        'environment',
        `the test map of acme/api at ${start} cannot be read: it is not JSONC`,
      ),
    );
    const tipBad = await prove({ maps: { [start]: mapOf(web), [redStart]: bad } });
    assert.deepEqual(
      tipBad.end.ending,
      failedWith(`the test map of acme/api at ${redStart} cannot be read: it is not JSONC`),
    );
    assert.deepEqual(ran(tipBad.order), []);
  });

  it('reads the map the batch added when the base has none, and lists no deleted files', async () => {
    const { end, order } = await prove({
      ...webWrote(),
      maps: { [redStart]: mapOf(web) },
      base: undefined,
    });
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.deepEqual(
      order.filter((line) => line.includes('--diff-filter=D')),
      [],
    );
  });

  it('is blocked on a divergence when the proven step has no attempt that succeeded', async () => {
    const { end, order } = await prove({ events: [...ordered, ...redStarted] });
    assert.deepEqual(
      end.ending,
      blockedOn(
        'divergence',
        'step red proves the tests of step gauge, which has no attempt that succeeded',
      ),
    );
    assert.deepEqual(order, []);
  });

  it("is blocked on the environment when git cannot read the proven step's commits", async () => {
    const { end, order } = await prove({
      diffs: { [whole]: gitFailure('warning: x\nfatal: bad object\n') },
    });
    assert.deepEqual(
      end.ending,
      blockedOn('environment', 'the commits of step gauge cannot be read: fatal: bad object'),
    );
    assert.deepEqual(ran(order), []);
  });

  it('is blocked on the environment when the repository has no test check', async () => {
    const { end, order } = await prove({ checks: { ...repository, test: null } });
    assert.deepEqual(
      end.ending,
      blockedOn('environment', 'foedrum.jsonc gives acme/api no test check'),
    );
    assert.deepEqual(ran(order), []);
  });

  it('sticks the step on its environment before the run when a module writes a TRX report', async () => {
    const billing: TestMapModule = {
      ...api,
      name: 'billing',
      testReport: { format: 'trx', path: 'svc/test/*/TestResults' },
    };
    const { end, order } = await prove({
      maps: { [start]: mapOf(web), [redStart]: mapOf(web, billing) },
    });
    assert.deepEqual(
      end.ending,
      blockedOn(
        'environment',
        'module "billing" of the test map writes a TRX test report, which Foedrum does not read yet: make its tests write JUnit XML to a file and name that file in the test map',
      ),
    );
    assert.deepEqual(ran(order), []);
  });

  it('is blocked on the environment when git cannot list the deleted files or the files at the base', async () => {
    const cases: [Parameters<typeof prove>[0], string][] = [
      [
        { deleted: gitFailure('warning: x\nfatal: bad object\n') },
        `the files deleted since ${start} cannot be read: fatal: bad object`,
      ],
      [
        { deleted: nul('old/a.ts'), atBase: gitFailure('fatal: not a tree\n') },
        `the files at ${start} cannot be read: fatal: not a tree`,
      ],
      [
        { deleted: gitFailure('') },
        `the files deleted since ${start} cannot be read: git exited with 128`,
      ],
    ];
    for (const [more, summary] of cases) {
      const { end, order } = await prove({ ...webWrote(), ...more });
      assert.deepEqual(end.ending, blockedOn('environment', summary));
      assert.deepEqual(ran(order), []);
    }
  });

  it('drops a base module whose every file the batch deleted, and keeps one it left a file of', async () => {
    const old: TestMapModule = {
      ...web,
      name: 'old',
      code: ['old/src/**'],
      tests: { paths: ['old/test/**'] },
      testReport: { format: 'tap', path: 'old.tap' },
    };
    const maps = { [start]: mapOf(web, old), [redStart]: mapOf(web) };
    const gone = ['old/src/a.ts', 'old/test/a.test.ts'];
    const dropped = await prove({
      ...webWrote(),
      maps,
      deleted: nul(...gone),
      atBase: nul(...gone, 'src/x.ts'),
    });
    assert.deepEqual(dropped.end.ending, { kind: 'succeeded', output: null });
    // Git is asked what was deleted, then for the base's files, in the clone, with -z output.
    assert.deepEqual(
      dropped.order.filter((line) => line.startsWith('git ') && !line.includes('--unified=0')),
      [
        `git diff --name-only -z --no-renames --diff-filter=D ${start} ${redStart}`,
        `git ls-tree -r -z --name-only ${start}`,
      ],
    );
    const kept = await prove({
      ...webWrote(),
      maps,
      deleted: nul(...gone),
      atBase: nul(...gone, 'old/src/b.ts'),
    });
    assert.deepEqual(kept.end.ending, loadError('module "old" wrote no test report at old.tap'));
  });

  it("lists the base's files only when the batch deleted one", async () => {
    const { order } = await prove(webWrote());
    assert.deepEqual(
      order.filter((line) => line.startsWith('git ls-tree')),
      [],
    );
  });
});

describe('createMappedProof: the reports are cleared before the run (ADR 0274)', () => {
  it('is blocked on the environment, running nothing, when a report path is refused or cannot be cleared', async () => {
    const refused = await prove({
      ...webWrote(),
      refused: { 'web.tap': 'web.tap leads out of the worktree' },
    });
    assert.deepEqual(
      refused.end.ending,
      blockedOn(
        'environment',
        'the reports of the test map cannot be cleared: web.tap leads out of the worktree',
      ),
    );
    const held = await prove({ ...webWrote(), clearFails: 'it is held open' });
    assert.deepEqual(
      held.end.ending,
      blockedOn(
        'environment',
        'the reports of the test map cannot be cleared: web.tap cannot be cleared: it is held open',
      ),
    );
    assert.deepEqual(ran(refused.order), []);
    assert.deepEqual(ran(held.order), []);
  });

  it("is blocked on the environment, clearing nothing, when the map names git's own files as a report", async () => {
    const odd: TestMapModule = { ...api, name: 'odd', coverage: { format: 'lcov', path: '.git' } };
    const { end, order } = await prove({
      maps: { [start]: mapOf(web), [redStart]: mapOf(web, odd) },
    });
    assert.deepEqual(
      end.ending,
      blockedOn(
        'environment',
        "the reports of the test map cannot be cleared: .git is git's own, never a report",
      ),
    );
    assert.deepEqual(
      order.filter((line) => line.startsWith('clear ')),
      [],
    );
  });

  it('clears the coverage and the kinds reports too, every path of the effective map once before the run', async () => {
    const kinds = [
      {
        kind: 'slow',
        paths: ['it/**'],
        coverage: { format: 'lcov' as const, path: 'it/lcov.info' },
      },
    ];
    // A module the base lists is the base's as it lists it: its kinds are in the base's map.
    const { order } = await prove({
      ...wrote({ 'web.tap': failingTap(), 'api.xml': passingXml, 'api/lcov.info': '' }),
      checks: { ...repository, kinds: { slow: 'npm run slow -- {files}' } },
      maps: {
        [start]: mapOf({ ...web, kinds }, api),
        [redStart]: mapOf({ ...web, kinds }, api),
      },
    });
    assert.ok(order.includes('run npm test'), order.join('\n'));
    const before = order.slice(0, order.indexOf('run npm test'));
    assert.deepEqual(
      before.filter((line) => line.startsWith('find ')),
      ['find web.tap', 'find it/lcov.info', 'find api.xml', 'find api/lcov.info'],
    );
  });
});

describe('createMappedProof: the setup of the repository (ADR 0140)', () => {
  it('runs the setup after the commits are read and before any report is cleared, and keeps its reading first', async () => {
    const { end, order } = await prove({
      ...webWrote(),
      setup: { command: 'npm ci', exitCode: 0 },
    });
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.ok(order[0]?.startsWith('git '), order[0]);
    assert.deepEqual(apart(order).slice(0, 3), ['setup npm ci', 'find web.tap', `clear ${webTap}`]);
    assert.deepEqual(
      end.readings?.map((reading) => [reading.result, 'setup' in reading && reading.setup]),
      [
        ['exited', true],
        ['exited', false],
      ],
    );
  });

  it('ends on the environment, clearing and running nothing, when the setup fails', async () => {
    const { end, order } = await prove({
      ...webWrote(),
      setup: { command: 'npm ci', exitCode: 1 },
    });
    assert.deepEqual(
      end.ending,
      blockedOn('environment', 'the setup "npm ci" failed with exit code 1'),
    );
    assert.deepEqual(apart(order), ['setup npm ci']);
    assert.equal(end.readings?.length, 1);
  });

  it('runs no setup for a step refused before its run', async () => {
    const { order } = await prove({ maps: {}, setup: { command: 'npm ci', exitCode: 0 } });
    assert.deepEqual(order, []);
  });

  it('keeps the setup reading when a report cannot be cleared after the setup ran', async () => {
    const { end } = await prove({
      ...webWrote(),
      setup: { command: 'npm ci', exitCode: 0 },
      clearFails: 'it is held open',
    });
    assert.equal(end.ending.kind, 'blocked');
    assert.deepEqual(
      end.readings?.map((reading) => ('setup' in reading ? reading.command : undefined)),
      ['npm ci'],
    );
  });
});

describe("createMappedProof: each module's reports after the run (ADR 0274)", () => {
  it("counts a module the base's map lists that wrote no report as a load error", async () => {
    const { end } = await prove({});
    assert.deepEqual(end.ending, loadError('module "web" wrote no test report at web.tap'));
  });

  it('leaves a module only the batch lists that wrote no report to the unreached rule', async () => {
    const { end } = await prove({
      ...webWrote(),
      maps: { [start]: mapOf(web), [redStart]: mapOf(web, api) },
    });
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
  });

  it('counts a module that wrote no coverage report as a load error, unless it has no coverage tool', async () => {
    const some = wrote({ 'web.tap': failingTap(), 'api.xml': passingXml });
    const none = await prove({
      ...some,
      maps: { [start]: mapOf(web, api), [redStart]: mapOf(web, api) },
    });
    assert.deepEqual(
      none.end.ending,
      loadError('module "api" wrote no coverage report at api/lcov.info'),
    );
    // `web` has coverage none and wrote its report: only `api` is asked for one.
    const covered = await prove({
      ...wrote({ 'web.tap': failingTap(), 'api.xml': passingXml, 'api/lcov.info': '' }),
      maps: { [start]: mapOf(web, api), [redStart]: mapOf(web, api) },
    });
    assert.deepEqual(covered.end.ending, { kind: 'succeeded', output: null });
  });

  it('sticks the step on its environment when a report pattern is refused after the run', async () => {
    const { end } = await prove({
      ...webWrote(),
      refusedAfterRun: { 'web.tap': 'web.tap leads out of the worktree' },
    });
    assert.deepEqual(
      end.ending,
      blockedOn(
        'environment',
        'the test report of module "web" cannot be looked for: web.tap leads out of the worktree',
      ),
    );
  });

  it("sticks the step on its environment when a module's coverage pattern is refused after the run", async () => {
    const { end } = await prove({
      ...wrote({ 'web.tap': failingTap(), 'api.xml': passingXml, 'api/lcov.info': '' }),
      maps: { [start]: mapOf(web, api), [redStart]: mapOf(web, api) },
      refusedAfterRun: { 'api/lcov.info': 'api/lcov.info leads out of the worktree' },
    });
    assert.deepEqual(
      end.ending,
      blockedOn(
        'environment',
        'the coverage report of module "api" cannot be looked for: api/lcov.info leads out of the worktree',
      ),
    );
  });

  it('sticks the step on its environment when a test report pattern names a folder', async () => {
    const { end } = await prove({ ...webWrote(), folders: [webTap] });
    assert.deepEqual(
      end.ending,
      blockedOn(
        'environment',
        'the test report pattern web.tap of module "web" names a folder, web.tap: name the report file in the test map, such as web.tap/<file>.tap',
      ),
    );
  });

  it("fails when a module's report cannot be read or is not in its format", async () => {
    const unread = await prove({
      ...webWrote(),
      files: { [webTap]: { kind: 'unread', reason: 'it is a link' } },
    });
    assert.deepEqual(
      unread.end.ending,
      refusal('the test report web.tap of module "web" cannot be read: it is a link'),
    );
    const garbled = await prove(webWrote('not TAP'));
    assert.deepEqual(
      garbled.end.ending,
      refusal('the test report web.tap of module "web" is not TAP: it has no TAP test point'),
    );
  });
});

describe('createMappedProof: the kinds of tests the test check does not run (ADR 0430)', () => {
  const slow = {
    kind: 'slow',
    paths: ['it/**'],
    coverage: { format: 'lcov' as const, path: 'it/lcov.info' },
  };
  const kinded = {
    [start]: mapOf({ ...web, kinds: [slow] }),
    [redStart]: mapOf({ ...web, kinds: [slow] }),
  };
  const checks = { ...repository, kinds: { slow: 'npm run slow -- {files}' } };
  const line = 'npm run slow -- it/a.test.mjs';
  const base = {
    ...wrote({ 'web.tap': passingTap, 'it/lcov.info': '' }),
    maps: kinded,
    checks,
    diffs: { [whole]: changing('it/a.test.mjs') },
    runs: { 'npm test': { exitCode: 0 }, [line]: { exitCode: 1 } },
  };

  it("runs the kind's line on the changed files after the test check and proves the step by the kind failing", async () => {
    const { end, order } = await prove(base);
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.deepEqual(ran(order), ['run npm test', `run ${line}`]);
    assert.deepEqual(
      end.readings?.map((reading) => 'command' in reading && reading.command),
      ['npm test', line],
    );
  });

  it('refuses a step whose kind run exited 0, as it shows no failing test', async () => {
    const { end } = await prove({
      ...base,
      runs: { 'npm test': { exitCode: 0 }, [line]: { exitCode: 0 } },
    });
    assert.deepEqual(end.ending, green);
  });

  it('counts a kind that wrote no coverage report as a load error', async () => {
    const { end } = await prove({ ...base, ...wrote({ 'web.tap': passingTap }) });
    assert.deepEqual(end.ending, loadError(`"${line}" wrote no coverage report at it/lcov.info`));
  });

  it("sticks the step on its environment when the kind's coverage pattern is refused after its run", async () => {
    const { end } = await prove({
      ...base,
      refusedAfterRun: { 'it/lcov.info': 'it/lcov.info leads out of the worktree' },
    });
    assert.deepEqual(
      end.ending,
      blockedOn(
        'environment',
        `the coverage report of "${line}" cannot be looked for: it/lcov.info leads out of the worktree`,
      ),
    );
  });

  it('ends a kind run that did not exit as any check does', async () => {
    const { end } = await prove({
      ...base,
      runs: { 'npm test': { exitCode: 0 }, [line]: { exitCode: null, killed: 'timed-out' } },
    });
    assert.equal(end.ending.kind, 'failed');
    assert.deepEqual(
      end.readings?.map((reading) => reading.result),
      ['exited', 'killed'],
    );
  });

  it('is blocked on the environment when foedrum.jsonc gives a command to a kind no module lists', async () => {
    const { end, order } = await prove({
      ...base,
      checks: { ...repository, kinds: { fast: 'npm run fast -- {files}' } },
    });
    assert.deepEqual(
      end.ending,
      blockedOn(
        'environment',
        'checks.kinds of foedrum.jsonc gives a command to the test kind "fast", which no module of the test map lists',
      ),
    );
    assert.deepEqual(ran(order), []);
  });

  it("fails the step, running nothing, when a kind's test file cannot be listed on one line", async () => {
    const { end, order } = await prove({
      ...base,
      diffs: { [whole]: changing('it/a;b.test.mjs') },
    });
    assert.deepEqual(
      end.ending,
      refusal('the test file name "it/a;b.test.mjs" cannot be listed on one line'),
    );
    assert.deepEqual(ran(order), []);
  });
});

describe('createMappedProof: a repository that runs the test files the step changed (ADR 0512)', () => {
  const named = { ...repository, testFiles: 'npm test -- {files}' };
  const both = {
    maps: { [start]: mapOf(web, api), [redStart]: mapOf(web, api) },
    checks: named,
  };

  it('runs only the changed test file, through testFiles, and names that line in the reading', async () => {
    const { end, order } = await prove({ ...webWrote(), checks: named });
    assert.deepEqual(ran(order), ['run npm test -- test/add.test.mjs']);
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.deepEqual(
      end.readings?.map((reading) => 'command' in reading && reading.command),
      ['npm test -- test/add.test.mjs'],
    );
  });

  it('asks no report and no coverage of a module whose test files the run did not name', async () => {
    const { end, order } = await prove({ ...both, ...webWrote() });
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    // api's reports are cleared before the run, and neither they nor its coverage are looked for after.
    const after = order.slice(order.indexOf('run npm test -- test/add.test.mjs') + 1);
    assert.deepEqual(after, ['find web.tap', `read ${webTap}`]);
  });

  it('refuses the step when a module whose test files the run named wrote no report', async () => {
    const { end } = await prove({
      ...both,
      ...webWrote(),
      diffs: { [whole]: changing('test/add.test.mjs', 'api/test/b.test.mjs') },
    });
    assert.deepEqual(end.ending, loadError('module "api" wrote no test report at api.xml'));
    // The run names both files in one line, whichever order the modules give them.
    const [command] =
      end.readings?.flatMap((reading) => ('command' in reading ? [reading.command] : [])) ?? [];
    assert.deepEqual((command ?? '').slice('npm test -- '.length).split(' ').sort(), [
      'api/test/b.test.mjs',
      'test/add.test.mjs',
    ]);
  });

  it('runs no test line when the step changed no test file whose name marks a test', async () => {
    const { end, order } = await prove({
      ...webWrote(passingTap),
      checks: named,
      diffs: { [whole]: changing('test/helpers/build.mjs') },
    });
    assert.deepEqual(ran(order), []);
    assert.deepEqual(end.ending, green);
    assert.deepEqual(end.readings, []);
  });

  it('refuses a changed test file a command line cannot carry as one word, running no test', async () => {
    const { end, order } = await prove({
      ...webWrote(),
      checks: named,
      diffs: { [whole]: changing('test/a;b.test.mjs') },
    });
    assert.deepEqual(
      end.ending,
      refusal('the test file name "test/a;b.test.mjs" cannot be listed on one line'),
    );
    assert.deepEqual(ran(order), []);
  });
});

describe('createMappedProof: the tests the Gauger named (ADR 0342)', () => {
  const named = (tests: string[]) =>
    attemptStartedAt('gauge', 1, start, { output: { tests, regressionTests: [] } });
  const events = (tests: string[]) => [...ordered, ...named(tests), ...redStarted];

  it('records the names the run reports under none of its tests, with a count, on a proven step', async () => {
    const { end } = await prove({
      ...webWrote(),
      events: events(['adds two numbers', 'subtracts']),
    });
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.deepEqual(end.unreported, { tests: ['subtracts'], more: 0 });
  });

  it('records an empty list when the run reports every name', async () => {
    const { end } = await prove({ ...webWrote(), events: events(['adds two numbers']) });
    assert.deepEqual(end.unreported, { tests: [], more: 0 });
  });

  it('records nothing for a step whose Gauger named no test', async () => {
    const { end } = await prove(webWrote());
    assert.equal(end.unreported, undefined);
  });

  it('says in the refusal how many named tests the run reports under no name', async () => {
    const { end } = await prove({
      ...webWrote(passingTap),
      events: events(['adds two numbers', 'subtracts']),
    });
    assert.deepEqual(
      end.ending,
      refusal(
        'no test fails, so none shows the behaviour missing: the run reports no test named as 2 of the 2 tests step gauge named, so "npm test" may not run them',
      ),
    );
  });

  it('says nothing of the names when a module wrote no report to compare them with', async () => {
    const { end } = await prove({
      ...webWrote(),
      maps: { [start]: mapOf(web), [redStart]: mapOf(web, api) },
      events: events(['subtracts']),
    });
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.equal(end.unreported, undefined);
  });
});

describe('createMappedProof: a Gauger round the Cellarman sent back (ADR 0474, ADR 0528)', () => {
  const firstRound = attemptStartedAt('gauge', 1, start, {
    output: { tests: ['adds two numbers'], regressionTests: [] },
  });
  const sentBack = (from: string, why: 'findings' | 'failed' = 'findings') =>
    attemptStartedAt('gauge', 2, roundStart, { route: { from, why } });
  const events = [...ordered, ...firstRound, ...sentBack('implement'), ...redStarted];
  const cellarman = (_recipe: string, stepId: string): boolean => stepId === 'implement';

  /** An older test file's line the round changed, and what a test at old.test.mjs:1 reports. */
  const edit = (before: string, after: string, at = 2): string =>
    [
      'diff --git a/test/old.test.mjs b/test/old.test.mjs',
      '--- a/test/old.test.mjs',
      '+++ b/test/old.test.mjs',
      `@@ -${at} +${at} @@`,
      `-${before}`,
      `+${after}`,
      '',
    ].join('\n');
  const roundDiff = edit('  assert.equal(merge(1), 1);', "  assert.equal(merge(1), 1, 'merges');");
  const olderTap = (line: number): string =>
    [
      'TAP version 13',
      'ok 1 - adds two numbers',
      '  ---',
      `  location: 'test/old.test.mjs:${line}:1'`,
      '  ...',
      '1..1',
    ].join('\n');
  const round = {
    events,
    cellarman,
    diffs: {
      [`${start}..${tipOf(2)}`]: changing('test/add.test.mjs') + roundDiff,
      [`${start}..${tipOf(1)}`]: changing('test/add.test.mjs'),
      [`${roundStart}..${tipOf(2)}`]: roundDiff,
    },
    atBase: nul('README.md', 'test/old.test.mjs'),
    runs: { 'npm test': { exitCode: 0 } },
  };

  it("proves a round that only updated an older test by passing, naming the first round's red tests", async () => {
    const { end } = await prove({ ...round, ...wrote({ 'web.tap': olderTap(1) }) });
    assert.deepEqual(end.ending, { kind: 'succeeded', output: { shownBy: ['adds two numbers'] } });
  });

  it("proves the same round when the Cellarman's failed route, its hand-over, sent it back", async () => {
    const { end } = await prove({
      ...round,
      ...wrote({ 'web.tap': olderTap(1) }),
      events: [...ordered, ...firstRound, ...sentBack('implement', 'failed'), ...redStarted],
    });
    assert.deepEqual(end.ending, { kind: 'succeeded', output: { shownBy: ['adds two numbers'] } });
  });

  it("refuses the same round when the failed route of a step that is not the Cellarman's sent it back", async () => {
    const { end } = await prove({
      ...round,
      ...wrote({ 'web.tap': olderTap(1) }),
      events: [...ordered, ...firstRound, ...sentBack('red', 'failed'), ...redStarted],
    });
    assert.deepEqual(end.ending, green);
  });

  it("refuses the round when the runner was not told which steps are the Cellarman's", async () => {
    const { end } = await prove({
      ...round,
      ...wrote({ 'web.tap': olderTap(1) }),
      cellarman: undefined,
    });
    assert.deepEqual(end.ending, green);
  });

  it("proves a round on the Cellarman's code whose run places a test in a line the round added, naming the first round's red tests", async () => {
    const { end } = await prove({ ...round, ...wrote({ 'web.tap': olderTap(2) }) });
    assert.deepEqual(end.ending, { kind: 'succeeded', output: { shownBy: ['adds two numbers'] } });
  });

  it('refuses a round whose run places a test in a line the round added and that started where the round before it ended, with no code between: regression test', async () => {
    const { end } = await prove({
      ...round,
      ...wrote({ 'web.tap': olderTap(2) }),
      events: [
        ...ordered,
        ...firstRound,
        ...attemptStartedAt('gauge', 2, tipOf(1), {
          route: { from: 'implement', why: 'findings' },
        }),
        ...redStarted,
      ],
      diffs: {
        [`${start}..${tipOf(1)}`]: changing('test/add.test.mjs'),
        [`${tipOf(1)}..${tipOf(2)}`]: roundDiff,
      },
    });
    assert.deepEqual(end.ending, green);
  });

  it('reads each round of the Gauger from where it started to its tip, never from where the first round started to the last tip', async () => {
    const { end, order } = await prove({ ...round, ...wrote({ 'web.tap': olderTap(1) }) });
    assert.equal(end.ending.kind, 'succeeded');
    const ranges = order
      .filter((line) => line.startsWith('git ') && line.includes(' diff '))
      .map((line) => line.split(' ').slice(-3, -1).join('..'));
    assert.ok(ranges.includes(`${start}..${tipOf(1)}`));
    assert.ok(ranges.includes(`${roundStart}..${tipOf(2)}`));
    assert.ok(!ranges.includes(`${start}..${tipOf(2)}`));
  });

  it("proves a round that updated a test file only the Cellarman's code between the rounds added by passing, naming the first round's red tests", async () => {
    const { end } = await prove({
      ...round,
      ...wrote({ 'web.tap': olderTap(1) }),
      events: [
        ...ordered,
        ...firstRound,
        ...committed('implement', 1, tipOf(1), roundStart),
        ...sentBack('implement'),
        ...redStarted,
      ],
      trees: {
        [start]: ['README.md'],
        [tipOf(1)]: ['README.md', 'test/add.test.mjs'],
        [roundStart]: ['README.md', 'test/add.test.mjs', 'test/old.test.mjs'],
        [tipOf(2)]: ['README.md', 'test/add.test.mjs', 'test/old.test.mjs'],
      },
      diffs: {
        ...round.diffs,
        // The two rounds and the Cellarman's code, which added the test file the second round updates.
        [`${start}..${tipOf(2)}`]:
          changing('test/add.test.mjs') + changing('test/old.test.mjs') + roundDiff,
      },
      atBase: nul('README.md'),
    });
    assert.deepEqual(end.ending, { kind: 'succeeded', output: { shownBy: ['adds two numbers'] } });
  });

  it('refuses a round that changed a test file the base does not hold', async () => {
    const { end } = await prove({
      ...round,
      ...wrote({ 'web.tap': olderTap(1) }),
      atBase: nul('README.md'),
    });
    assert.deepEqual(end.ending, green);
  });

  it("proves a findings-routed round on the Cellarman's code that corrected a line the first round added by passing, naming the first round's red tests", async () => {
    const added = '  assert.equal(add(1, 2), 3);';
    const first = [
      'diff --git a/test/old.test.mjs b/test/old.test.mjs',
      '--- a/test/old.test.mjs',
      '+++ b/test/old.test.mjs',
      '@@ -3,0 +4,1 @@',
      `+${added}`,
      '',
    ].join('\n');
    const { end } = await prove({
      ...round,
      ...wrote({ 'web.tap': olderTap(1) }),
      diffs: {
        ...round.diffs,
        [`${start}..${tipOf(1)}`]: first,
        [`${roundStart}..${tipOf(2)}`]: edit(added, '  assert.equal(add(1, 2), 4);', 5),
      },
    });
    assert.deepEqual(end.ending, { kind: 'succeeded', output: { shownBy: ['adds two numbers'] } });
  });

  it("proves a round on the Cellarman's code that changed nothing by passing, naming the first round's red tests", async () => {
    const { end } = await prove({
      ...round,
      ...wrote({ 'web.tap': olderTap(1) }),
      diffs: { ...round.diffs, [`${roundStart}..${tipOf(2)}`]: '' },
    });
    assert.deepEqual(end.ending, { kind: 'succeeded', output: { shownBy: ['adds two numbers'] } });
  });

  it('refuses a round on the Cellarman’s code that changed nothing when its run shows a load error: regression test', async () => {
    const { end } = await prove({
      ...round,
      ...wrote({ 'web.tap': loadErrorTap }),
      diffs: { ...round.diffs, [`${roundStart}..${tipOf(2)}`]: '' },
    });
    assert.deepEqual(
      end.ending,
      loadError(
        "SyntaxError: The requested module '../src/add.mjs' does not provide an export named 'add'",
      ),
    );
  });

  it('refuses a round that changed nothing and started where the round before it ended, with no code between: regression test', async () => {
    const { end } = await prove({
      ...round,
      ...wrote({ 'web.tap': olderTap(1) }),
      events: [
        ...ordered,
        ...firstRound,
        ...attemptStartedAt('gauge', 2, tipOf(1), {
          route: { from: 'implement', why: 'findings' },
        }),
        ...redStarted,
      ],
      diffs: {
        [`${start}..${tipOf(1)}`]: changing('test/add.test.mjs'),
        [`${tipOf(1)}..${tipOf(2)}`]: '',
      },
    });
    assert.deepEqual(end.ending, green);
  });

  it('is blocked on the environment when git cannot read the round, the first round or the files at the base', async () => {
    const cases: [Parameters<typeof prove>[0], string][] = [
      [
        {
          diffs: {
            ...round.diffs,
            [`${roundStart}..${tipOf(2)}`]: gitFailure('fatal: bad object\n'),
          },
        },
        'the commits of step gauge cannot be read: fatal: bad object',
      ],
      [
        { diffs: { ...round.diffs, [`${start}..${tipOf(1)}`]: gitFailure('fatal: bad tree\n') } },
        'the commits of step gauge cannot be read: fatal: bad tree',
      ],
      [
        { atBase: gitFailure('fatal: not a tree\n') },
        `the files at ${start} cannot be read: fatal: not a tree`,
      ],
    ];
    for (const [more, summary] of cases) {
      const { end, order } = await prove({ ...round, ...more });
      assert.deepEqual(end.ending, blockedOn('environment', summary));
      assert.deepEqual(ran(order), []);
    }
  });
});

describe('createMappedProof: a Gauger round a rewind to the gauge step scheduled at the Cellarman’s code', () => {
  /** Where the Cellarman's code ended, which the person rewound the batch to. */
  const codeAt = roundStart;
  /** The Cellarman's attempt `attempt`, which started at `from` and committed up to `tip`. */
  const implemented = (attempt: number, from: string, tip: string): Event[] => {
    const implement = { batchId: '12-1', stepId: 'implement', attempt };
    return [
      eventBuilders['step.scheduled']({ ...implement, deadlineAt }),
      eventBuilders['step.started']({
        ...implement,
        worktree: {
          repo: 'acme/api',
          path: `/work/acme.api/attempts/12-1/implement/${attempt}`,
          branch: `foedrum/12-1/implement/${attempt}`,
          commit: from,
        },
      }),
      eventBuilders['step.finished']({
        ...implement,
        outcome: { kind: 'succeeded', output: null },
        tip,
      }),
    ];
  };
  const rewoundToGauge = (commit: string): Event =>
    eventBuilders['batch.rewound']({
      batchId: '12-1',
      toStepId: 'gauge',
      by: 'maintainer',
      via: 'terminal',
      shas: { 'acme/api': commit },
    });
  const events = [
    ...ordered,
    ...gauged,
    ...implemented(1, tipOf(1), codeAt),
    rewoundToGauge(codeAt),
    ...attemptStartedAt('gauge', 2, codeAt),
    ...redStarted,
  ];
  /** The history: the first round, the Cellarman's code up to `codeAt`, the second round. */
  const history = lineOf(start, tipOf(1), codeAt, tipOf(2));
  const named = { ...repository, testFiles: 'npm test -- {files}' };
  const diffs = {
    [`${start}..${tipOf(1)}`]: changing('test/add.test.mjs'),
    [`${codeAt}..${tipOf(2)}`]: changing('test/more.test.mjs'),
    // The old single range, which holds the test file the Cellarman's code added between the rounds.
    [`${start}..${tipOf(2)}`]: changing(
      'test/add.test.mjs',
      'test/code.test.mjs',
      'test/more.test.mjs',
    ),
  };

  it('runs the test files of the Gauger’s rounds, never the one the Cellarman’s code between them added', async () => {
    const { end, order } = await prove({ ...webWrote(), events, diffs, checks: named, history });
    assert.deepEqual(ran(order), ['run npm test -- test/add.test.mjs test/more.test.mjs']);
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
  });

  it('reads each round from where it started to its tip, never across the code between them', async () => {
    const { order } = await prove({ ...webWrote(), events, diffs, checks: named, history });
    const ranges = order
      .filter((line) => line.startsWith('git ') && line.includes(' diff '))
      .map((line) => line.split(' ').slice(-3, -1).join('..'));
    assert.ok(ranges.includes(`${start}..${tipOf(1)}`));
    assert.ok(ranges.includes(`${codeAt}..${tipOf(2)}`));
    assert.ok(!ranges.includes(`${start}..${tipOf(2)}`));
  });

  it('reads the second round whole when the rewind to the gauge step put the batch in the Cellarman’s code after it', async () => {
    // The Cellarman wrote code after the second round, up to `after`; the person rewound to `inside`
    // it, a commit no attempt started at or recorded as its tip.
    const inside = 'f'.repeat(40);
    const after = 'e'.repeat(40);
    const more = [
      ...ordered,
      ...gauged,
      ...implemented(1, tipOf(1), codeAt),
      ...attemptStartedAt('gauge', 2, codeAt, { route: { from: 'implement', why: 'findings' } }),
      ...implemented(2, tipOf(2), after),
      rewoundToGauge(inside),
      ...attemptStartedAt('gauge', 3, inside),
      ...redStarted,
    ];
    const ranges = {
      [`${start}..${tipOf(1)}`]: changing('test/add.test.mjs'),
      [`${codeAt}..${tipOf(2)}`]: changing('test/more.test.mjs'),
      [`${inside}..${tipOf(3)}`]: changing('test/third.test.mjs'),
    };
    const { end, order } = await prove({
      ...webWrote(),
      events: more,
      diffs: ranges,
      checks: named,
      history: { ...lineOf(start, tipOf(1), codeAt, tipOf(2), inside, after), [tipOf(3)]: inside },
    });
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.deepEqual(ran(order), [
      'run npm test -- test/add.test.mjs test/more.test.mjs test/third.test.mjs',
    ]);
  });

  it('is blocked on the environment when git cannot tell where the rewind put the batch among the rounds', async () => {
    // The history lacks the start of the first round: `merge-base` fails for it.
    const { end, order } = await prove({
      ...webWrote(),
      events,
      diffs,
      checks: named,
      history: lineOf(tipOf(1), codeAt, tipOf(2)),
    });
    const { ending } = end;
    assert.ok(ending.kind === 'blocked');
    assert.equal(ending.blockerKind, 'environment');
    assert.match(
      ending.summary,
      /^the commits of step gauge cannot be read: .*fatal: Not a valid commit name/,
    );
    assert.deepEqual(ran(order), []);
  });

  // A rewind with no note scheduled the round: it has no test to prove by passing, but the round
  // started on code, so its tests that only update older tests, or nothing, have none to make fail.
  describe('with no note, on code', () => {
    const firstNamed = attemptStartedAt('gauge', 1, start, {
      output: { tests: ['adds two numbers'], regressionTests: [] },
    });
    const rewound = [
      ...ordered,
      ...firstNamed,
      ...implemented(1, tipOf(1), codeAt),
      rewoundToGauge(codeAt),
      ...attemptStartedAt('gauge', 2, codeAt),
      ...redStarted,
    ];
    const edit = (file: string, before: string, after: string): string =>
      [
        `diff --git a/${file} b/${file}`,
        `--- a/${file}`,
        `+++ b/${file}`,
        '@@ -2 +2 @@',
        `-${before}`,
        `+${after}`,
        '',
      ].join('\n');
    const twoOlder =
      edit(
        'test/old.test.mjs',
        '  assert.equal(merge(1), 1);',
        "  assert.equal(merge(1), 1, 'm');",
      ) +
      edit(
        'test/older.test.mjs',
        '  assert.equal(sub(2, 1), 1);',
        "  assert.equal(sub(2, 1), 1, 's');",
      );
    /** A passing run that reports a test at `file` line `line`, for each file. */
    const passingAt = (...places: [file: string, line: number][]): string =>
      [
        'TAP version 13',
        ...places.flatMap(([file, line], index) => [
          `ok ${index + 1} - ${index === 0 ? 'adds two numbers' : 'subtracts'}`,
          '  ---',
          `  location: '${file}:${line}:1'`,
          '  ...',
        ]),
        `1..${places.length}`,
      ].join('\n');
    const older = passingAt(['test/old.test.mjs', 1], ['test/older.test.mjs', 1]);
    const around = {
      ...webWrote(older),
      events: rewound,
      history,
      cellarman: (_recipe: string, stepId: string): boolean => stepId === 'implement',
      atBase: nul('README.md', 'test/old.test.mjs', 'test/older.test.mjs'),
      runs: { 'npm test': { exitCode: 0 } },
      diffs: {
        [`${start}..${tipOf(1)}`]: changing('test/add.test.mjs'),
        [`${codeAt}..${tipOf(2)}`]: twoOlder,
      },
    };
    const shownBy = { kind: 'succeeded', output: { shownBy: ['adds two numbers'] } };

    it("proves a round that only updated two older test files by passing, naming the run before's red tests", async () => {
      const { end } = await prove(around);
      assert.deepEqual(end.ending, shownBy);
    });

    it("proves a round that changed nothing by passing, naming the run before's red tests", async () => {
      const { end } = await prove({
        ...around,
        diffs: { ...around.diffs, [`${codeAt}..${tipOf(2)}`]: '' },
      });
      assert.deepEqual(end.ending, shownBy);
    });

    it('refuses a round that also changed code: regression test', async () => {
      const { end } = await prove({
        ...around,
        diffs: { ...around.diffs, [`${codeAt}..${tipOf(2)}`]: twoOlder + changing('src/add.mjs') },
      });
      assert.deepEqual(end.ending, green);
    });

    it('refuses a round that rewrote a line the first round added, as nothing asked it to', async () => {
      const weakened = edit(
        'test/add.test.mjs',
        '  assert.equal(add(1, 2), 3);',
        '  assert.ok(true);',
      );
      const { end } = await prove({
        ...around,
        ...webWrote(passingAt(['test/add.test.mjs', 1])),
        diffs: { ...around.diffs, [`${codeAt}..${tipOf(2)}`]: weakened },
      });
      assert.deepEqual(end.ending, green);
    });

    it("proves a round whose run places a test in a line the round added, naming the run before's red tests", async () => {
      const { end } = await prove({
        ...around,
        ...webWrote(passingAt(['test/old.test.mjs', 2], ['test/older.test.mjs', 1])),
      });
      assert.deepEqual(end.ending, shownBy);
    });

    it('refuses a round that changed nothing when its run shows a load error: regression test', async () => {
      const { end } = await prove({
        ...around,
        ...webWrote(loadErrorTap),
        diffs: { ...around.diffs, [`${codeAt}..${tipOf(2)}`]: '' },
      });
      assert.deepEqual(
        end.ending,
        loadError(
          "SyntaxError: The requested module '../src/add.mjs' does not provide an export named 'add'",
        ),
      );
    });

    it('refuses a round that changed nothing when the rewind put the batch where the first round ended, with no code: regression test', async () => {
      const { end } = await prove({
        ...around,
        events: [
          ...ordered,
          ...firstNamed,
          rewoundToGauge(tipOf(1)),
          ...attemptStartedAt('gauge', 2, tipOf(1)),
          ...redStarted,
        ],
        history: lineOf(start, tipOf(1), tipOf(2)),
        diffs: {
          [`${start}..${tipOf(1)}`]: changing('test/add.test.mjs'),
          [`${tipOf(1)}..${tipOf(2)}`]: '',
        },
      });
      assert.deepEqual(end.ending, green);
    });

    it('refuses a round that only updated two older test files when the rewind put the batch where the first round ended, with no code: regression test', async () => {
      const { end } = await prove({
        ...around,
        events: [
          ...ordered,
          ...firstNamed,
          rewoundToGauge(tipOf(1)),
          ...attemptStartedAt('gauge', 2, tipOf(1)),
          ...redStarted,
        ],
        history: lineOf(start, tipOf(1), tipOf(2)),
        diffs: {
          [`${start}..${tipOf(1)}`]: changing('test/add.test.mjs'),
          [`${tipOf(1)}..${tipOf(2)}`]: twoOlder,
        },
      });
      assert.deepEqual(end.ending, green);
    });
  });
});

// A findings route sends the Gauger back to a round that starts on the code. The tests it adds pass
// there, as a survivor's test does on correct code, so the proof asks for no failing test of them.
describe('createMappedProof: a Gauger round on code that added a test (ADR 1798b)', () => {
  const firstRound = attemptStartedAt('gauge', 1, start, {
    output: { tests: ['adds two numbers'], regressionTests: [] },
  });
  const sentBackBy = (from: string) => [
    ...ordered,
    ...firstRound,
    ...attemptStartedAt('gauge', 2, roundStart, { route: { from, why: 'findings' } }),
    ...redStarted,
  ];
  const survivorTest = 'test/survivor.test.mjs';
  /** A passing run: the first round's test in its file, and the survivor's test in the round's. */
  const passingRun = (...more: string[]): string =>
    [
      'TAP version 13',
      ...more,
      'ok 1 - adds two numbers',
      '  ---',
      "  location: 'test/add.test.mjs:1:1'",
      '  ...',
      'ok 2 - kills the mutant',
      '  ---',
      `  location: '${survivorTest}:1:1'`,
      '  ...',
      '1..2',
    ].join('\n');
  const around = (roundChange: string) => ({
    cellarman: (_recipe: string, stepId: string): boolean => stepId === 'implement',
    diffs: {
      [`${start}..${tipOf(1)}`]: changing('test/add.test.mjs'),
      [`${roundStart}..${tipOf(2)}`]: roundChange,
      [`${start}..${tipOf(2)}`]: changing('test/add.test.mjs') + roundChange,
    },
    atBase: nul('README.md'),
    runs: { 'npm test': { exitCode: 0 } },
  });
  const shownBy = { kind: 'succeeded', output: { shownBy: ['adds two numbers'] } };

  for (const from of ['mutants', 'implement']) {
    it(`proves a round the findings route of ${from} sent back that added a test file, by passing, naming the first round's red tests`, async () => {
      const { end } = await prove({
        ...around(changing(survivorTest)),
        ...wrote({ 'web.tap': passingRun() }),
        events: sentBackBy(from),
      });
      assert.deepEqual(end.ending, shownBy);
    });
  }

  it('refuses such a round that also changed code: regression test', async () => {
    const { end } = await prove({
      ...around(changing(survivorTest) + changing('src/add.mjs')),
      ...wrote({ 'web.tap': passingRun() }),
      events: sentBackBy('mutants'),
    });
    assert.deepEqual(end.ending, green);
  });

  it('refuses such a round whose added test is skipped', async () => {
    const skipped = passingRun().replace(
      'ok 2 - kills the mutant',
      'ok 2 - kills the mutant # SKIP',
    );
    const { end } = await prove({
      ...around(changing(survivorTest)),
      ...wrote({ 'web.tap': skipped }),
      events: sentBackBy('mutants'),
    });
    assert.deepEqual(
      end.ending,
      refusal(
        `test "kills the mutant" is skipped at ${survivorTest}:1, a line the step added, so it proves nothing`,
      ),
    );
  });

  it('refuses such a round whose run shows a load error: regression test', async () => {
    const { end } = await prove({
      ...around(changing(survivorTest)),
      ...wrote({
        'web.tap': passingRun(
          "# SyntaxError: The requested module '../src/add.mjs' does not provide an export named 'add'",
        ),
      }),
      events: sentBackBy('mutants'),
    });
    assert.deepEqual(
      end.ending,
      loadError(
        "SyntaxError: The requested module '../src/add.mjs' does not provide an export named 'add'",
      ),
    );
  });

  it('refuses such a round that changed a test file of a kind whose run passed: regression test', async () => {
    const slow = {
      kind: 'slow',
      paths: ['it/**'],
      coverage: { format: 'lcov' as const, path: 'it/lcov.info' },
    };
    const kindTest = 'it/a.test.mjs';
    const line = `npm run slow -- ${kindTest}`;
    const firstTestOnly = [
      'TAP version 13',
      'ok 1 - adds two numbers',
      '  ---',
      "  location: 'test/add.test.mjs:1:1'",
      '  ...',
      '1..1',
    ].join('\n');
    const { end } = await prove({
      ...around(changing(kindTest)),
      ...wrote({ 'web.tap': firstTestOnly, 'it/lcov.info': '' }),
      maps: {
        [start]: mapOf({ ...web, kinds: [slow] }),
        [redStart]: mapOf({ ...web, kinds: [slow] }),
      },
      checks: { ...repository, kinds: { slow: 'npm run slow -- {files}' } },
      runs: { 'npm test': { exitCode: 0 }, [line]: { exitCode: 0 } },
      events: sentBackBy('mutants'),
    });
    assert.deepEqual(end.ending, green);
  });

  it('refuses a round that added a test and started where the round before it ended, with no code between: regression test', async () => {
    const { end } = await prove({
      ...around(changing(survivorTest)),
      ...wrote({ 'web.tap': passingRun() }),
      events: [
        ...ordered,
        ...firstRound,
        ...attemptStartedAt('gauge', 2, tipOf(1), { route: { from: 'mutants', why: 'findings' } }),
        ...redStarted,
      ],
      diffs: {
        [`${start}..${tipOf(1)}`]: changing('test/add.test.mjs'),
        [`${tipOf(1)}..${tipOf(2)}`]: changing(survivorTest),
      },
    });
    assert.deepEqual(end.ending, green);
  });
});

// A round the Cellarman's findings sent back on code, whose job is to update older tests to new
// texts, may edit a held test of a kind and a held helper outside every test area: a kind's run names
// no test, so only a round that adds a test of a kind is proven by the kind failing. Batch #396's
// gauge rounds 2 and 4 were refused for these two edits.
describe('createMappedProof: a Gauger round on code that updated older tests, a kind and a helper (ADR 1968)', () => {
  const integration = {
    kind: 'integration',
    paths: ['test/integration/**'],
    coverage: { format: 'lcov' as const, path: 'it/lcov.info' },
  };
  const unit: TestMapModule = { ...web, tests: { paths: ['test/unit/**'] }, kinds: [integration] };
  const kindTest = 'test/integration/demo.test.mjs';
  const helper = 'test/helpers/stuck.mjs';
  const line = `npm run integration -- ${kindTest}`;
  const firstRound = attemptStartedAt('gauge', 1, start, {
    output: { tests: ['adds two numbers'], regressionTests: [] },
  });
  const sentBackBy = (from: string, at = roundStart) => [
    ...ordered,
    ...firstRound,
    ...attemptStartedAt('gauge', 2, at, { route: { from, why: 'findings' } }),
    ...redStarted,
  ];
  const edit = (file: string, before: string, after: string): string =>
    [
      `diff --git a/${file} b/${file}`,
      `--- a/${file}`,
      `+++ b/${file}`,
      '@@ -2 +2 @@',
      `-${before}`,
      `+${after}`,
      '',
    ].join('\n');
  const unitEdit = edit(
    'test/unit/old.test.mjs',
    '  assert.equal(merge(1), 1);',
    "  assert.equal(merge(1), 1, 'm');",
  );
  const kindEdit = edit(
    kindTest,
    '  assert.equal(ladder(1), 1);',
    "  assert.equal(ladder(1), 1, 'l');",
  );
  const helperEdit = edit(helper, 'export const reason = 1;', 'export const reason = 2;');
  const readmeEdit = edit('README.md', 'Old text.', 'New text.');
  /** A line added to a held file of the kind that declares a new test. */
  const kindWithNewTest = [
    `diff --git a/${kindTest} b/${kindTest}`,
    `--- a/${kindTest}`,
    `+++ b/${kindTest}`,
    '@@ -3,0 +4,3 @@',
    "+test('climbs a second rung', () => {",
    '+  assert.equal(ladder(2), 2);',
    '+});',
    '',
  ].join('\n');
  /** A passing run: the first round's test and the older test of the test check, each in its file. */
  const passing = [
    'TAP version 13',
    'ok 1 - adds two numbers',
    '  ---',
    "  location: 'test/unit/add.test.mjs:1:1'",
    '  ...',
    'ok 2 - subtracts',
    '  ---',
    "  location: 'test/unit/old.test.mjs:1:1'",
    '  ...',
    '1..2',
  ].join('\n');
  const codeHelper = 'src/helpers/format.mjs';
  const testAreaHelper = 'test/unit/helpers/stuck.mjs';
  const heldBy = nul(
    'README.md',
    'test/unit/old.test.mjs',
    kindTest,
    helper,
    codeHelper,
    testAreaHelper,
  );
  const around = (roundChange: string, from = 'implement', kindRuns = { exitCode: 0 }) => ({
    ...wrote({ 'web.tap': passing, 'it/lcov.info': '' }),
    maps: { [start]: mapOf(unit), [redStart]: mapOf(unit) },
    checks: { ...repository, kinds: { integration: 'npm run integration -- {files}' } },
    cellarman: (_recipe: string, stepId: string): boolean => stepId === 'implement',
    atBase: heldBy,
    diffs: {
      [`${start}..${tipOf(1)}`]: changing('test/unit/add.test.mjs'),
      [`${roundStart}..${tipOf(2)}`]: roundChange,
      [`${start}..${tipOf(2)}`]: changing('test/unit/add.test.mjs') + roundChange,
    },
    runs: { 'npm test': { exitCode: 0 }, [line]: kindRuns },
    events: sentBackBy(from),
  });
  const shownBy = { kind: 'succeeded', output: { shownBy: ['adds two numbers'] } };

  it("proves a round that updated an older test and a held test of a kind whose run passes, by passing, naming the first round's red tests", async () => {
    const { end, order } = await prove(around(unitEdit + kindEdit));
    assert.deepEqual(ran(order), ['run npm test', `run ${line}`]);
    assert.deepEqual(end.ending, shownBy);
  });

  it('proves such a round that also updated a held helper outside every test area', async () => {
    const { end } = await prove(around(unitEdit + kindEdit + helperEdit));
    assert.deepEqual(end.ending, shownBy);
  });

  it('proves a round that updated an older test and a held helper outside every test area', async () => {
    const { end } = await prove(around(unitEdit + helperEdit));
    assert.deepEqual(end.ending, shownBy);
  });

  it('proves a round that only updated a held helper outside every test area', async () => {
    const { end } = await prove(around(helperEdit));
    assert.deepEqual(end.ending, shownBy);
  });

  it('refuses such a round that added a test file of the kind: regression test', async () => {
    const added = 'test/integration/new.test.mjs';
    const { end } = await prove({
      ...around(unitEdit + changing(added)),
      runs: { 'npm test': { exitCode: 0 }, [`npm run integration -- ${added}`]: { exitCode: 0 } },
    });
    assert.deepEqual(end.ending, green);
  });

  it('refuses such a round that declared a new test in a held test of the kind: regression test', async () => {
    const { end } = await prove(around(unitEdit + kindWithNewTest));
    assert.deepEqual(end.ending, green);
  });

  it('refuses such a round that also changed code: regression test', async () => {
    const { end } = await prove(around(unitEdit + kindEdit + changing('src/add.mjs')));
    assert.deepEqual(end.ending, green);
  });

  it('refuses such a round that also changed a held file of no test area and no code area, as a README: regression test', async () => {
    const { end } = await prove(around(unitEdit + readmeEdit));
    assert.deepEqual(end.ending, green);
  });

  it('refuses a round the findings route of the mutants sent back that edited a held test of a kind: regression test', async () => {
    const { end } = await prove(around(unitEdit + kindEdit, 'mutants'));
    assert.deepEqual(end.ending, green);
  });

  it('refuses a round the findings route of the mutants sent back that edited a held helper: regression test', async () => {
    const { end } = await prove(around(unitEdit + helperEdit, 'mutants'));
    assert.deepEqual(end.ending, green);
  });

  it('proves a round the failed route of the implement step sent back, the tests guard hand-over, that edited a held test of a kind and a held helper', async () => {
    const { end } = await prove({
      ...around(unitEdit + kindEdit + helperEdit),
      events: [
        ...ordered,
        ...firstRound,
        ...attemptStartedAt('gauge', 2, roundStart, {
          route: { from: 'implement', why: 'failed' },
        }),
        ...redStarted,
      ],
    });
    assert.deepEqual(end.ending, shownBy);
  });

  describe('a held test of the kind edited where it declares tests', () => {
    /** A held test of the kind where one line of its test calls changed to another. */
    const renamed = edit(
      kindTest,
      "test('climbs a rung', () => {",
      "test('climbs the first rung', () => {",
    );
    /** The same rename that also declares one more test: the file holds a test it did not. */
    const renamedAndAdded = [
      `diff --git a/${kindTest} b/${kindTest}`,
      `--- a/${kindTest}`,
      `+++ b/${kindTest}`,
      '@@ -2 +2,2 @@',
      "-test('climbs a rung', () => {",
      "+test('climbs the first rung', () => {",
      "+test('climbs a second rung', () => {",
      '',
    ].join('\n');
    /** A new test declared in a held file of the kind, by the line that opens its call. */
    const declaring = (opening: string): string =>
      [
        `diff --git a/${kindTest} b/${kindTest}`,
        `--- a/${kindTest}`,
        `+++ b/${kindTest}`,
        '@@ -3,0 +4,3 @@',
        `+${opening}`,
        '+  assert.equal(ladder(2), 2);',
        '+});',
        '',
      ].join('\n');

    it('proves a round that renamed a test of a held test of the kind, since it declares as many tests as before', async () => {
      const { end } = await prove(around(unitEdit + renamed));
      assert.deepEqual(end.ending, shownBy);
    });

    it('proves a round that added a line to a held test of the kind that only quotes a test call in a string', async () => {
      const quoting = edit(
        kindTest,
        "  const sample = 'old';",
        '  const sample = "test(\'x\', () => {})";',
      );
      const { end } = await prove(around(unitEdit + quoting));
      assert.deepEqual(end.ending, shownBy);
    });

    it('refuses a round that renamed a test of a held test of the kind and declared one more: regression test', async () => {
      const { end } = await prove(around(unitEdit + renamedAndAdded));
      assert.deepEqual(end.ending, green);
    });

    for (const opening of [
      "  it('climbs a second rung', () => {",
      "test.only('climbs a second rung', () => {",
      "  it.skip('climbs a second rung', () => {",
    ]) {
      it(`refuses a round that declared a new test in a held test of the kind with the line ${opening}: regression test`, async () => {
        const { end } = await prove(around(unitEdit + declaring(opening)));
        assert.deepEqual(end.ending, green);
      });
    }

    // The kind's run passes when the test is skipped, or when `.only` leaves the others out, and it
    // names no test: the diff is the only place the skip shows, so an edit that adds one is no
    // update of an older test to new texts.
    for (const [before, after] of [
      ["test('climbs a rung', () => {", "test.skip('climbs a rung', () => {"],
      ["  it('climbs a rung', () => {", "  it.skip('climbs a rung', () => {"],
      ["test('climbs a rung', () => {", "test.only('climbs a rung', () => {"],
      ["it('climbs a rung', () => {", "it.todo('climbs a rung', () => {"],
      ["test('climbs a rung', () => {", "test('climbs a rung', { skip: true }, () => {"],
      ["test('climbs a rung', () => {", "test('climbs a rung', { todo: 'later' }, () => {"],
    ] as const) {
      it(`refuses a round that skipped or narrowed a test of a held test of the kind without declaring one more, from ${before.trim()} to ${after.trim()}`, async () => {
        const { end } = await prove(around(unitEdit + edit(kindTest, before, after)));
        assert.deepEqual(end.ending, green);
      });
    }

    it('proves a round that renamed a test of a held test of the kind that was skipped before and stays skipped: regression test', async () => {
      const stillSkipped = edit(
        kindTest,
        "test.skip('climbs a rung', () => {",
        "test.skip('climbs the first rung', () => {",
      );
      const { end } = await prove(around(unitEdit + stillSkipped));
      assert.deepEqual(end.ending, shownBy);
    });
  });

  describe('a held helper', () => {
    it('refuses a round that edited a held helper of a code area: regression test', async () => {
      const codeEdit = edit(codeHelper, 'export const pad = 1;', 'export const pad = 2;');
      const { end } = await prove(around(unitEdit + codeEdit));
      assert.deepEqual(end.ending, green);
    });

    it('proves a round that edited a held helper of a test area: regression test', async () => {
      const areaEdit = edit(testAreaHelper, 'export const gap = 1;', 'export const gap = 2;');
      const { end } = await prove(around(areaEdit));
      assert.deepEqual(end.ending, shownBy);
    });
  });

  describe('a new helper file, and a round the Taster of the tests sent', () => {
    /** A new file as git diffs it, holding the builder an older test held. */
    const newFile = (path: string): string =>
      [
        `diff --git a/${path} b/${path}`,
        '--- /dev/null',
        `+++ b/${path}`,
        '@@ -0,0 +1,3 @@',
        '+export const order = () => ({',
        '+  issue: 12,',
        '+});',
        '',
      ].join('\n');
    /** The builder leaves the older test, which imports it from then on. */
    const movedOut = [
      'diff --git a/test/unit/old.test.mjs b/test/unit/old.test.mjs',
      '--- a/test/unit/old.test.mjs',
      '+++ b/test/unit/old.test.mjs',
      '@@ -2,3 +2 @@',
      '-const order = () => ({',
      '-  issue: 12,',
      '-});',
      "+import { order } from '../helpers/builders.mjs';",
      '',
    ].join('\n');
    const testsTaster = (_recipe: string, stepId: string): boolean => stepId === 'taste-tests';
    const sent = (roundChange: string, from = 'implement') => ({
      ...around(roundChange, from),
      testsTaster,
    });

    it('a round the cellarman sent on code may move a builder into a new helper file', async () => {
      const { end } = await prove(sent(movedOut + newFile('test/helpers/builders.mjs')));
      assert.deepEqual(end.ending, shownBy);
    });

    it("proves such a round with a new fixture file when the tests guard's hand-over sent it", async () => {
      const { end } = await prove({
        ...sent(movedOut + newFile('test/fixtures/order.mjs')),
        events: [
          ...ordered,
          ...firstRound,
          ...attemptStartedAt('gauge', 2, roundStart, {
            route: { from: 'implement', why: 'failed' },
          }),
          ...redStarted,
        ],
      });
      assert.deepEqual(end.ending, shownBy);
    });

    it('proves such a round with a new mock file when the Taster of the tests sent it', async () => {
      const { end } = await prove(
        sent(movedOut + newFile('test/__mocks__/order.mjs'), 'taste-tests'),
      );
      assert.deepEqual(end.ending, shownBy);
    });

    it('proves a round the Taster of the tests sent that edited a held helper', async () => {
      const { end } = await prove(sent(unitEdit + helperEdit, 'taste-tests'));
      assert.deepEqual(end.ending, shownBy);
    });

    it("proves a round the Taster of the tests sent that rewrote a line the first round added to a kind's test", async () => {
      const sentRound = sent(kindEdit, 'taste-tests');
      const firstKindLine = [
        `diff --git a/${kindTest} b/${kindTest}`,
        `--- a/${kindTest}`,
        `+++ b/${kindTest}`,
        '@@ -1,0 +2 @@',
        '+  assert.equal(ladder(1), 1);',
        '',
      ].join('\n');
      const { end } = await prove({
        ...sentRound,
        diffs: { ...sentRound.diffs, [`${start}..${tipOf(1)}`]: firstKindLine },
      });
      assert.deepEqual(end.ending, shownBy);
    });

    it('asks which step is the Taster of the tests by the recipe the round was scheduled under', async () => {
      const sentRound = sent(unitEdit + helperEdit, 'taste-tests');
      const [scheduled, ...started] = attemptStartedAt('gauge', 2, roundStart, {
        route: { from: 'taste-tests', why: 'findings' },
      });
      assert.ok(scheduled);
      const { end } = await prove({
        ...sentRound,
        events: [
          ...ordered,
          ...firstRound,
          scheduled,
          // A choice after the round finished would start a new run, which holds no round.
          recipeChosenBy.human({ batchId: '12-1', recipe: 'pint' }),
          ...started,
          ...redStarted,
        ],
        testsTaster: (recipe: string, stepId: string) =>
          recipe === 'nip' && stepId === 'taste-tests',
      });
      assert.deepEqual(end.ending, shownBy);
    });

    it('refuses a round another Taster sent that added a helper file: regression test', async () => {
      const { end } = await prove(sent(movedOut + newFile('test/helpers/builders.mjs'), 'taste'));
      assert.deepEqual(end.ending, green);
    });

    it('a round on code that adds a helper in a code area is refused', async () => {
      const { end } = await prove(sent(movedOut + newFile('src/helpers/builders.mjs')));
      assert.deepEqual(end.ending, green);
    });

    it('refuses a round that added a helper file where no code lay before it: regression test', async () => {
      const change = movedOut + newFile('test/helpers/builders.mjs');
      const { end } = await prove({
        ...sent(change),
        events: sentBackBy('implement', tipOf(1)),
        diffs: {
          [`${start}..${tipOf(1)}`]: changing('test/unit/add.test.mjs'),
          [`${tipOf(1)}..${tipOf(2)}`]: change,
        },
      });
      assert.deepEqual(end.ending, green);
    });
  });

  describe('where no code lay between it and the round before it', () => {
    const where = (roundChange: string) => {
      return {
        ...around(roundChange),
        events: sentBackBy('implement', tipOf(1)),
        diffs: {
          [`${start}..${tipOf(1)}`]: changing('test/unit/add.test.mjs'),
          [`${tipOf(1)}..${tipOf(2)}`]: roundChange,
        },
      };
    };

    it('refuses a round that edited a held test of a kind: regression test', async () => {
      const { end } = await prove(where(unitEdit + kindEdit));
      assert.deepEqual(end.ending, green);
    });

    it('refuses a round that edited a held helper: regression test', async () => {
      const { end } = await prove(where(unitEdit + helperEdit));
      assert.deepEqual(end.ending, green);
    });
  });
});

// A Gauger round that committed nothing: its tip is the commit its worktree started at, so its range
// is empty. The proof reads it so that a round the end of which settles done with no
// commit reaches a proof that holds: on code it is proven by passing; where no code lay between it
// and the round before, it is proven red as any round that changed nothing.
describe('createMappedProof: a Gauger round that committed nothing', () => {
  const firstRound = attemptStartedAt('gauge', 1, start, {
    output: { tests: ['adds two numbers'], regressionTests: [] },
  });
  /** The second round of the Gauger as `attemptStartedAt` plays it, ended at the commit it started at. */
  const committedNothing = (at: string, from: string): Event[] =>
    attemptStartedAt('gauge', 2, at, { route: { from, why: 'findings' } }).map((event) =>
      event.type === 'step.finished' ? { ...event, tip: at } : event,
    );
  const eventsAt = (at: string, from = 'mutants'): Event[] => [
    ...ordered,
    ...firstRound,
    ...committedNothing(at, from),
    ...redStarted,
  ];
  const passingRun = [
    'TAP version 13',
    'ok 1 - adds two numbers',
    '  ---',
    "  location: 'test/add.test.mjs:1:1'",
    '  ...',
    '1..1',
  ].join('\n');
  const around = (at: string) => ({
    cellarman: (_recipe: string, stepId: string): boolean => stepId === 'implement',
    diffs: {
      [`${start}..${tipOf(1)}`]: changing('test/add.test.mjs'),
      [`${at}..${at}`]: '',
    },
    atBase: nul('README.md'),
    ...wrote({ 'web.tap': passingRun }),
    runs: { 'npm test': { exitCode: 0 } },
  });
  const shownBy = { kind: 'succeeded', output: { shownBy: ['adds two numbers'] } };

  for (const from of ['mutants', 'taste', 'implement']) {
    it(`regression test: is proven by passing when it started on the code the findings route of ${from} sent it back to, naming the first round's red tests`, async () => {
      const { end } = await prove({ ...around(roundStart), events: eventsAt(roundStart, from) });
      assert.deepEqual(end.ending, shownBy);
    });
  }

  it('regression test: is proven red when it started where the round before it ended, with no code between', async () => {
    const { end } = await prove({
      ...around(tipOf(1)),
      events: eventsAt(tipOf(1)),
      history: lineOf(start, tipOf(1)),
    });
    assert.deepEqual(end.ending, green);
  });

  it('regression test: is refused on code when its run shows a load error', async () => {
    const loadErrorRun = [
      'TAP version 13',
      "# SyntaxError: The requested module '../src/add.mjs' does not provide an export named 'add'",
      'ok 1 - adds two numbers',
      '  ---',
      "  location: 'test/add.test.mjs:1:1'",
      '  ...',
      '1..1',
    ].join('\n');
    const { end } = await prove({
      ...around(roundStart),
      ...wrote({ 'web.tap': loadErrorRun }),
      events: eventsAt(roundStart),
    });
    assert.deepEqual(
      end.ending,
      loadError(
        "SyntaxError: The requested module '../src/add.mjs' does not provide an export named 'add'",
      ),
    );
  });
});

// A test file a code step added is neither one the base holds nor one an earlier Gauger round
// added. It was there when a later round started all the same, so a round that only edits or
// removes its tests has no new test to make fail.
describe('createMappedProof: a sent-back Gauger round on a test file a step of the batch added', () => {
  /** Where the code step that added the file ended, and where the Finer's ended. */
  const coded = 'c'.repeat(40);
  const fined = 'f'.repeat(40);
  const file = 'test/unmeasured.test.mjs';
  const atStartOfBatch = ['README.md', 'src/add.mjs'];
  const gaugedPaths = [...atStartOfBatch, 'test/add.test.mjs'];
  const codedPaths = [...gaugedPaths, file];
  const firstRound = attemptStartedAt('gauge', 1, start, {
    output: { tests: ['adds two numbers'], regressionTests: [] },
  });
  const cellarman = (_recipe: string, stepId: string): boolean =>
    stepId === 'implement' || stepId === 'fine';

  const survivor = {
    file: 'src/add.mjs',
    line: 1,
    description: 'add subtracts',
    original: 'export const add = (a, b) => a + b;',
    replacement: 'export const add = (a, b) => a - b;',
    verdict: { kind: 'survived' as const },
    durationMs: 0,
  };
  /** The mutant step's findings on the code at `at`: one mutant survived. */
  const mutated = (at: string): Event[] => {
    const attempt = { batchId: '12-1', stepId: 'mutants', attempt: 1 };
    const [scheduled, started] = attemptStartedAt('mutants', 1, at);
    assert.ok(scheduled && started);
    return [
      scheduled,
      started,
      eventBuilders['step.finished']({
        ...attempt,
        outcome: {
          kind: 'failed',
          retryable: false,
          reason: 'blocked (findings): a mutant survived',
        },
        mutants: [survivor],
      }),
    ];
  };
  /** The Finer's attempt the tests guard failed: its commits are not on the batch's branch. */
  const guarded = (attempt: number, at: string): Event[] => {
    const [scheduled, started] = attemptStartedAt('fine', attempt, at);
    assert.ok(scheduled && started);
    return [
      scheduled,
      started,
      eventBuilders['step.finished']({
        batchId: '12-1',
        stepId: 'fine',
        attempt,
        outcome: { kind: 'failed', retryable: true, reason: 'testsUnchanged: tests were changed' },
      }),
    ];
  };
  const sentBack = (
    attempt: number,
    at: string,
    from: string,
    why: 'findings' | 'failed' = 'findings',
  ): Event[] => attemptStartedAt('gauge', attempt, at, { route: { from, why } });

  const patch = (path: string, ...hunks: string[]): string =>
    [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, ...hunks, ''].join('\n');
  /** A round that removes a test the newer ones made redundant and a parameter of the helper. */
  const removal = patch(
    file,
    '@@ -3 +3 @@',
    '-const open = (url, late) => actions(url, { late });',
    '+const open = (url) => actions(url);',
    '@@ -8,3 +7,0 @@',
    "-test('opens late', async () => {",
    '-  await open(url, true);',
    '-});',
  );
  const added = patch(
    file,
    '@@ -12,0 +10,3 @@',
    "+test('kills the mutant', () => {",
    '+  assert.equal(add(1, 2), 3);',
    '+});',
  );
  /**
   * `removal`'s change and two added tests in one change of the file, as git writes it: the file's
   * change drops one line that opens a test call and opens two, so it adds a test.
   */
  const removalAndTwoAdded = patch(
    file,
    '@@ -3 +3 @@',
    '-const open = (url, late) => actions(url, { late });',
    '+const open = (url) => actions(url);',
    '@@ -8,3 +7,0 @@',
    "-test('opens late', async () => {",
    '-  await open(url, true);',
    '-});',
    '@@ -12,0 +10,6 @@',
    "+test('kills the mutant', () => {",
    '+  assert.equal(add(1, 2), 3);',
    '+});',
    "+test('kills it again', () => {",
    '+  assert.equal(add(2, 2), 4);',
    '+});',
  );
  /** A test of the file renamed: the line that opens it goes and one that opens it under a new name comes. */
  const renamed = patch(
    file,
    '@@ -8 +8 @@',
    "-test('opens late', async () => {",
    "+test('opens at night', async () => {",
  );
  const passingAt = (...places: [name: string, path: string, line: number][]): string =>
    [
      'TAP version 13',
      ...places.flatMap(([name, path, line], index) => [
        `ok ${index + 1} - ${name}`,
        '  ---',
        `  location: '${path}:${line}:1'`,
        '  ...',
      ]),
      `1..${places.length}`,
    ].join('\n');
  const passing = passingAt(
    ['adds two numbers', 'test/add.test.mjs', 1],
    ['reads no measure', file, 5],
  );

  const world = {
    cellarman,
    ...wrote({ 'web.tap': passing }),
    runs: { 'npm test': { exitCode: 0 } },
    atBase: nul(...atStartOfBatch),
  };
  const shownBy = { kind: 'succeeded', output: { shownBy: ['adds two numbers'] } };
  /** A round for survivors that changed test files and killed none: here no tree runs one. */
  const noKill = refusal(`no new test fails on a surviving mutant: ${survivorText(survivor)}`);

  /**
   * The implement step adds the test file, a mutants round adds tests to it and is proven by a
   * kill, the Finer fails on the guard and hands over, and the round after removes from the file.
   */
  const handedOver = (roundChange = removal, roundPaths = codedPaths) => ({
    ...world,
    events: [
      ...ordered,
      ...firstRound,
      ...committed('implement', 1, tipOf(1), coded),
      ...mutated(coded),
      ...sentBack(2, coded, 'mutants'),
      ...attemptStartedAt('red', 1, redStart, { output: { shownBy: ['kills the mutant'] } }),
      ...committed('implement', 2, tipOf(2), tipOf(2)),
      ...guarded(1, tipOf(2)),
      ...sentBack(3, tipOf(2), 'fine', 'failed'),
      ...attemptStartedAt('red', 2, redStart).slice(0, 2),
    ],
    history: lineOf(start, tipOf(1), coded, tipOf(2), tipOf(3)),
    trees: {
      [start]: atStartOfBatch,
      [tipOf(1)]: gaugedPaths,
      [coded]: codedPaths,
      [tipOf(2)]: codedPaths,
      [tipOf(3)]: roundPaths,
    } as Record<string, string[] | GitResult>,
    diffs: {
      [`${start}..${tipOf(1)}`]: changing('test/add.test.mjs'),
      [`${coded}..${tipOf(2)}`]: added,
      [`${tipOf(2)}..${tipOf(3)}`]: roundChange,
    } as Record<string, string | GitResult>,
  });

  /** The same when the Finer's earlier attempt added the file, not the implement step. */
  const addedByFine = () => ({
    ...handedOver(),
    events: [
      ...ordered,
      ...firstRound,
      ...committed('implement', 1, tipOf(1), coded),
      ...committed('fine', 1, coded, fined),
      ...sentBack(2, fined, 'mutants'),
      ...guarded(2, tipOf(2)),
      ...sentBack(3, tipOf(2), 'fine', 'failed'),
      ...redStarted,
    ],
    history: lineOf(start, tipOf(1), coded, fined, tipOf(2), tipOf(3)),
    trees: {
      [start]: atStartOfBatch,
      [tipOf(1)]: gaugedPaths,
      [coded]: gaugedPaths,
      [fined]: codedPaths,
      [tipOf(2)]: codedPaths,
      [tipOf(3)]: codedPaths,
    },
    diffs: {
      [`${start}..${tipOf(1)}`]: changing('test/add.test.mjs'),
      [`${fined}..${tipOf(2)}`]: added,
      [`${tipOf(2)}..${tipOf(3)}`]: removal,
    },
  });

  /** Step `stepId` adds the test file and the findings route of `from` sends a round back to it. */
  const sentToCode = (roundChange: string, { stepId = 'implement', from = 'mutants' } = {}) => ({
    ...world,
    events: [
      ...ordered,
      ...firstRound,
      ...committed(stepId, 1, tipOf(1), coded),
      ...mutated(coded),
      ...sentBack(2, coded, from),
      ...redStarted,
    ],
    history: lineOf(start, tipOf(1), coded, tipOf(2)),
    trees: {
      [start]: atStartOfBatch,
      [tipOf(1)]: gaugedPaths,
      [coded]: codedPaths,
      [tipOf(2)]: codedPaths,
    },
    diffs: {
      [`${start}..${tipOf(1)}`]: changing('test/add.test.mjs'),
      [`${coded}..${tipOf(2)}`]: roundChange,
    },
  });

  it("proves the guard's hand-over from fine that only removed a redundant test and a helper parameter from the test file implement added, by passing, naming the first round's red tests", async () => {
    const { end } = await prove(handedOver());
    assert.deepEqual(end.ending, shownBy);
  });

  it('proves such a hand-over round when fine added the test file, by passing', async () => {
    const { end } = await prove(addedByFine());
    assert.deepEqual(end.ending, shownBy);
  });

  it('asks a kill of a mutants findings round that only removed a test from a test file the Cellarman added', async () => {
    const { end } = await prove(sentToCode(removal));
    assert.deepEqual(end.ending, noKill);
  });

  it('proves a Taster findings round that only removed a test from a test file a Blender added, by passing', async () => {
    const { end } = await prove(sentToCode(removal, { stepId: 'blend', from: 'taste-tests' }));
    assert.deepEqual(end.ending, shownBy);
  });

  it("proves the round red's own failed route sent back after such a hand-over, that only removed from the file", async () => {
    const again = handedOver();
    const { end } = await prove({
      ...again,
      events: [
        ...again.events,
        eventBuilders['step.finished']({
          batchId: '12-1',
          stepId: 'red',
          attempt: 2,
          outcome: { kind: 'failed', retryable: false, reason: 'no test fails' },
        }),
        ...sentBack(4, tipOf(3), 'red', 'failed'),
        ...attemptStartedAt('red', 3, redStart).slice(0, 2),
      ],
      history: lineOf(start, tipOf(1), coded, tipOf(2), tipOf(3), tipOf(4)),
      trees: { ...again.trees, [tipOf(4)]: codedPaths },
      diffs: { ...again.diffs, [`${tipOf(3)}..${tipOf(4)}`]: removal },
    });
    assert.deepEqual(end.ending, shownBy);
  });

  it("keeps a mutants findings round that removed a test from the Cellarman's file and added two on the proof by kills: regression test", async () => {
    const { end } = await prove({
      ...sentToCode(removalAndTwoAdded),
      ...wrote({
        'web.tap': passingAt(
          ['adds two numbers', 'test/add.test.mjs', 1],
          ['kills the mutant', file, 10],
        ),
      }),
    });
    assert.deepEqual(
      end.ending,
      refusal(`no new test fails on a surviving mutant: ${survivorText(survivor)}`),
    );
  });

  it("proves a hand-over round that removed a test from the Cellarman's file and added two, right after a round on code, by passing", async () => {
    const { end } = await prove({
      ...handedOver(removalAndTwoAdded),
      ...wrote({
        'web.tap': passingAt(
          ['adds two numbers', 'test/add.test.mjs', 1],
          ['kills the mutant', file, 10],
        ),
      }),
    });
    assert.deepEqual(end.ending, shownBy);
  });

  it("asks a kill of a mutants findings round that renamed a test of the Cellarman's file", async () => {
    const { end } = await prove({
      ...sentToCode(renamed),
      ...wrote({
        'web.tap': passingAt(
          ['adds two numbers', 'test/add.test.mjs', 1],
          ['opens at night', file, 8],
        ),
      }),
    });
    assert.deepEqual(end.ending, noKill);
  });

  it('refuses such a round that also wrote a file in a test area that the batch never held: regression test', async () => {
    const extra = 'test/helpers/extra.mjs';
    const { end } = await prove(handedOver(removal + changing(extra), [...codedPaths, extra]));
    assert.deepEqual(end.ending, green);
  });

  it('refuses such a hand-over round that also changed code: regression test', async () => {
    const code = patch(
      'src/add.mjs',
      '@@ -1 +1 @@',
      '-export const a = 1;',
      '+export const a = 2;',
    );
    const { end } = await prove(handedOver(removal + code));
    assert.deepEqual(end.ending, green);
  });

  it('refuses a round that wrote again a test file the Finer had removed before it started: regression test', async () => {
    const removed = sentToCode(changing(file));
    const { end } = await prove({
      ...removed,
      ...wrote({ 'web.tap': passingAt(['adds two numbers', 'test/add.test.mjs', 1]) }),
      events: [
        ...ordered,
        ...firstRound,
        ...committed('implement', 1, tipOf(1), coded),
        ...committed('fine', 1, coded, fined),
        ...sentBack(2, fined, 'mutants'),
        ...redStarted,
      ],
      history: lineOf(start, tipOf(1), coded, fined, tipOf(2)),
      trees: { ...removed.trees, [fined]: gaugedPaths },
      diffs: {
        [`${start}..${tipOf(1)}`]: changing('test/add.test.mjs'),
        [`${fined}..${tipOf(2)}`]: changing(file),
      },
    });
    assert.deepEqual(end.ending, green);
  });

  it('proves a round that wrote again a test file the base holds, removed before it started, by passing', async () => {
    const rewritten = sentToCode(changing(file), { from: 'taste-tests' });
    const { end } = await prove({
      ...rewritten,
      ...wrote({ 'web.tap': passingAt(['adds two numbers', 'test/add.test.mjs', 1]) }),
      trees: {
        [start]: [...atStartOfBatch, file],
        [tipOf(1)]: codedPaths,
        [coded]: gaugedPaths,
        [tipOf(2)]: codedPaths,
      },
    });
    assert.deepEqual(end.ending, shownBy);
  });

  it('proves a round that wrote again a test file an earlier Gauger round added, removed before it started, by passing', async () => {
    const { end } = await prove({
      ...world,
      events: [
        ...ordered,
        ...firstRound,
        ...committed('implement', 1, tipOf(1), coded),
        ...mutated(coded),
        ...sentBack(2, coded, 'mutants'),
        ...attemptStartedAt('red', 1, redStart, { output: { shownBy: ['kills the mutant'] } }),
        ...committed('blend', 1, tipOf(2), fined),
        ...sentBack(3, fined, 'taste-tests'),
        ...attemptStartedAt('red', 2, redStart).slice(0, 2),
      ],
      history: lineOf(start, tipOf(1), coded, tipOf(2), fined, tipOf(3)),
      trees: {
        [start]: atStartOfBatch,
        [tipOf(1)]: gaugedPaths,
        [coded]: gaugedPaths,
        [tipOf(2)]: codedPaths,
        [fined]: gaugedPaths,
        [tipOf(3)]: codedPaths,
      },
      diffs: {
        [`${start}..${tipOf(1)}`]: changing('test/add.test.mjs'),
        [`${coded}..${tipOf(2)}`]: changing(file),
        [`${fined}..${tipOf(3)}`]: changing(file),
      },
      ...wrote({ 'web.tap': passingAt(['adds two numbers', 'test/add.test.mjs', 1]) }),
    });
    assert.deepEqual(end.ending, shownBy);
  });

  it('names the commit git could not list when it cannot read what the round started with', async () => {
    const base = handedOver();
    const { end } = await prove({
      ...base,
      trees: { ...base.trees, [tipOf(2)]: gitFailure('fatal: bad tree\n') },
    });
    assert.deepEqual(
      end.ending,
      blockedOn('environment', `the files at ${tipOf(2)} cannot be read: fatal: bad tree`),
    );
  });

  it("reads what the round started with in the batch's clone, which alone holds the commit the round started at", async () => {
    const { end } = await prove({ ...handedOver(), cloneOnly: [tipOf(2)] });
    assert.deepEqual(end.ending, shownBy);
  });

  it("reads what the round started with under the attempt's abort signal", async () => {
    const { signal } = new AbortController();
    const { end, calls, options } = await prove({ ...handedOver(), signal });
    assert.deepEqual(end.ending, shownBy);
    const reads = options.filter(
      (_given, index) => calls[index]?.includes('ls-tree') && calls[index]?.includes(tipOf(2)),
    );
    assert.ok(reads.length > 0);
    assert.ok(reads.every((given) => given?.signal === signal));
  });

  it('is blocked on the environment, running nothing, when git cannot read what the round started with', async () => {
    const base = handedOver();
    const unreadable = gitFailure('fatal: bad tree\n');
    const { end, order } = await prove({
      ...base,
      trees: { ...base.trees, [tipOf(2)]: unreadable },
      diffs: { ...base.diffs, [`${start}..${tipOf(2)}`]: unreadable },
    });
    const { ending } = end;
    assert.ok(ending.kind === 'blocked', JSON.stringify(ending));
    assert.equal(ending.blockerKind, 'environment');
    assert.match(ending.summary, /cannot be read: fatal: bad tree$/);
    assert.deepEqual(ran(order), []);
  });

  // The round turns one of the file's tests into a skipped one. node's TAP gives a skipped test no
  // line, so the run shows the file's own tests as before and only the round's change shows it.
  describe('a round that skips a test of that file', () => {
    const skipping = patch(
      file,
      '@@ -5 +5 @@',
      "-test('reads no measure', () => {",
      "+test.skip('reads no measure', () => {",
    );
    const skippedRun = [
      'TAP version 13',
      'ok 1 - adds two numbers',
      '  ---',
      "  location: 'test/add.test.mjs:1:1'",
      '  ...',
      'ok 2 - reads no measure # SKIP',
      '1..2',
    ].join('\n');
    /** The files as the round started: each declares its test once, so the skipped one is an older one. */
    const textOf = (spec: string): string | undefined => {
      if (spec.endsWith(`:${file}`)) return "test('reads no measure', () => {\n});\n";
      if (spec.endsWith(':test/add.test.mjs')) return "test('adds two numbers', () => {\n});\n";
      return undefined;
    };
    const skippedAtFive =
      /skipped at test\/unmeasured\.test\.mjs:5, a line the step added, so it proves nothing$/;

    it("refuses the guard's hand-over round that only skipped a test of the file implement added", async () => {
      const { end } = await prove({
        ...handedOver(skipping),
        ...wrote({ 'web.tap': skippedRun }),
        textOf,
      });
      const { ending } = end;
      assert.ok(ending.kind === 'failed', JSON.stringify(ending));
      assert.match(ending.reason, skippedAtFive);
    });

    it('refuses a mutants findings round that only skipped a test of the file the Cellarman added', async () => {
      const { end } = await prove({
        ...sentToCode(skipping),
        ...wrote({ 'web.tap': skippedRun }),
        textOf,
      });
      const { ending } = end;
      assert.ok(ending.kind === 'failed', JSON.stringify(ending));
      assert.match(ending.reason, skippedAtFive);
    });
  });
});

// A skip that only the round's change shows, in a file the base holds: node's TAP gives the skipped
// test no line, so check 5 cannot place it, and the round would be proven by passing.
describe('createMappedProof: a sent-back Gauger round that skips a test of an older file', () => {
  const firstRound = attemptStartedAt('gauge', 1, start, {
    output: { tests: ['adds two numbers'], regressionTests: [] },
  });
  const sentBack = attemptStartedAt('gauge', 2, roundStart, {
    route: { from: 'implement', why: 'findings' },
  });
  const old = 'test/old.test.mjs';
  const edit = (before: string, after: string): string =>
    [
      `diff --git a/${old} b/${old}`,
      `--- a/${old}`,
      `+++ b/${old}`,
      '@@ -2 +2 @@',
      `-${before}`,
      `+${after}`,
      '',
    ].join('\n');
  const merges = "it('merges', () => {";
  /** A run in which `merges` of the older file is reported with `mark`, at no line. */
  const runWith = (mark: string): string =>
    [
      'TAP version 13',
      'ok 1 - adds two numbers',
      '  ---',
      "  location: 'test/add.test.mjs:1:1'",
      '  ...',
      `ok 2 - merges${mark}`,
      '1..2',
    ].join('\n');
  const around = (roundChange: string, mark: string) => ({
    events: [...ordered, ...firstRound, ...sentBack, ...redStarted],
    cellarman: (_recipe: string, stepId: string): boolean => stepId === 'implement',
    diffs: {
      [`${start}..${tipOf(1)}`]: changing('test/add.test.mjs'),
      [`${roundStart}..${tipOf(2)}`]: roundChange,
      [`${start}..${tipOf(2)}`]: changing('test/add.test.mjs') + roundChange,
    },
    atBase: nul('README.md', old),
    runs: { 'npm test': { exitCode: 0 } },
    ...wrote({ 'web.tap': runWith(mark) }),
    textOf: (spec: string): string | undefined => {
      if (spec.endsWith(`:${old}`)) return `${merges}\n});\n`;
      if (spec.endsWith(':test/add.test.mjs')) return "test('adds two numbers', () => {\n});\n";
      return undefined;
    },
  });
  const shownBy = { kind: 'succeeded', output: { shownBy: ['adds two numbers'] } };
  const skippedAtTwo =
    /skipped at test\/old\.test\.mjs:2, a line the step added, so it proves nothing$/;

  it('refuses a round that only turned a test into it.skip, naming the file and the line', async () => {
    const { end } = await prove(around(edit(merges, "it.skip('merges', () => {"), ' # SKIP'));
    const { ending } = end;
    assert.ok(ending.kind === 'failed', JSON.stringify(ending));
    assert.match(ending.reason, skippedAtTwo);
  });

  it('refuses a round that only turned a test into it.only', async () => {
    const { end } = await prove(around(edit(merges, "it.only('merges', () => {"), ''));
    const { ending } = end;
    assert.ok(ending.kind === 'failed', JSON.stringify(ending));
    assert.match(ending.reason, skippedAtTwo);
  });

  it('refuses a round that only turned a test into it.todo', async () => {
    const { end } = await prove(around(edit(merges, "it.todo('merges', () => {"), ' # TODO'));
    const { ending } = end;
    assert.ok(ending.kind === 'failed', JSON.stringify(ending));
    assert.match(ending.reason, skippedAtTwo);
  });

  it('refuses a round that only gave a test a skip option', async () => {
    const { end } = await prove(
      around(edit(merges, "it('merges', { skip: true }, () => {"), ' # SKIP'),
    );
    const { ending } = end;
    assert.ok(ending.kind === 'failed', JSON.stringify(ending));
    assert.match(ending.reason, skippedAtTwo);
  });

  it("proves a round that only removed a skip, by passing, naming the first round's red tests: regression test", async () => {
    const { end } = await prove(around(edit("it.skip('merges', () => {", merges), ''));
    assert.deepEqual(end.ending, shownBy);
  });
});
