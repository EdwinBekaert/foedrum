// The red step's test files, for the checks before a brewer's end: the files the proven
// step's commits added or changed in a test area of the test map, read through a fake git and
// injected test maps: no process, no repository.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { redTestFiles } from '../../src/checks/red-tests.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import { baseMergeKey } from '../../src/engine/base-merge.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { TestMapModule } from '../../src/schemas/test-map.ts';
import { failed, fakeGit, ok } from '../helpers/attempt-worktrees.ts';
import { gitOnHistory, lineOf, type Parents } from '../helpers/commit-history.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

const batchId = '12-1';
const at = '2026-10-15T12:00:00.000Z';
const deadlineAt = '2026-10-31T12:30:00.000Z';
const start = 'a'.repeat(40);
const tip = 'c'.repeat(40);
const head = 'd'.repeat(40);
const merged = 'e'.repeat(40);
const merge = 'f'.repeat(40);
const clone = join('/work', 'acme.api', 'clone.git');

const web: TestMapModule = {
  name: 'web',
  code: ['web/src/**'],
  tests: { paths: ['web/test/**'] },
  testReport: { format: 'junit', path: 'web/test-results.xml' },
  coverage: 'none',
};
const py: TestMapModule = {
  name: 'py',
  code: ['py/src/**'],
  tests: { paths: ['py/tests/**'] },
  testReport: { format: 'junit', path: 'py/report.xml' },
  coverage: 'none',
};
const mapOf = (...modules: TestMapModule[]): MapRead => ({
  kind: 'map',
  map: { derivedFrom: { globs: ['**/*.csproj'], paths: [] }, modules },
});

/** The diff git prints for files added with one line each. */
const diffOf = (...paths: string[]): string =>
  paths
    .map((path) =>
      [
        `diff --git a/${path} b/${path}`,
        'new file mode 100644',
        '--- /dev/null',
        `+++ b/${path}`,
        '@@ -0,0 +1 @@',
        '+x',
        '',
      ].join('\n'),
    )
    .join('');

/** The batch: its red step started at `start` and ended at `tip`, unless `tipped` is false. */
const eventsOf = ({ repo = 'acme/api', tipped = true, more = [] as Event[] } = {}): Event[] => [
  eventBuilders['batch.ordered']({ batchId, order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId, recipe: 'pale', reason: 'l' }),
  eventBuilders['step.scheduled']({ batchId, stepId: 'gauge', attempt: 1, deadlineAt }),
  eventBuilders['step.started']({
    at,
    batchId,
    stepId: 'gauge',
    attempt: 1,
    worktree: { repo, path: join('/work', 'g'), branch: 'foedrum/12-1/gauge/1', commit: start },
  }),
  eventBuilders['step.finished']({
    at,
    batchId,
    stepId: 'gauge',
    attempt: 1,
    outcome: { kind: 'succeeded', output: null },
    ...(tipped ? { tip } : {}),
  }),
  ...more,
];

/** The green step, and the merge of the base that made `merge` of `merged` before it. */
const mergeEvents = (): Event[] => [
  eventBuilders['step.scheduled']({ batchId, stepId: 'green', attempt: 1, deadlineAt }),
  eventBuilders['effect.applied']({
    key: effectKey.encode(baseMergeKey({ batchId, stepId: 'green', attempt: 1 })),
    result: { base: merged, merged: merge },
  }),
];

const setup = ({
  diff = diffOf('web/test/a.test.mjs'),
  diffEnd = undefined as ReturnType<typeof failed> | undefined,
  maps = { [start]: mapOf(web), [tip]: mapOf(web) } as Record<string, MapRead>,
  ancestors = [] as string[],
  platform = 'linux' as NodeJS.Platform,
  events = eventsOf(),
  repo = 'acme/api',
  /** The step the recipe's red proof proves; null when the recipe has none. */
  of = 'gauge' as string | null,
  /** The history git answers `merge-base --is-ancestor` from, in place of `ancestors`: a commit it lacks fails git. */
  history = undefined as Parents | undefined,
} = {}) => {
  const {
    git: reading,
    calls,
    options,
  } = fakeGit((_cwd, args) => {
    if (args.includes('merge-base'))
      return args[2] !== undefined && ancestors.includes(args[2]) ? ok() : failed('');
    return args.includes('diff') ? (diffEnd ?? ok(diff)) : undefined;
  });
  const git = history === undefined ? reading : gitOnHistory(history, reading).git;
  const read: string[] = [];
  const state = fold(events);
  const batch = state.batches.get(batchId) ?? assert.fail();
  const files = () =>
    redTestFiles({
      git,
      clone,
      head,
      testMap: async (mapRepo, commit) => {
        read.push(`${mapRepo} at ${commit}`);
        return maps[commit] ?? { kind: 'none' };
      },
      state,
      batch,
      repo,
      of: of ?? undefined,
      platform,
    });
  const diffs = () => calls.filter(([, ...args]) => args.includes('diff'));
  return { files, read, calls, options, diffs };
};

describe('redTestFiles: the files the red step changed in a test area of the map', () => {
  it('names the files of its commits that lie in a test area, and no code or other file', async () => {
    const { files } = setup({
      diff: diffOf('web/test/a.test.mjs', 'web/src/a.mjs', 'docs/notes.md', 'web/test/b.test.mjs'),
    });
    assert.deepEqual(await files(), ['web/test/a.test.mjs', 'web/test/b.test.mjs']);
  });

  it("reads the diff in the clone, from where the step started to its tip, as git's own", async () => {
    const { files, diffs, options } = setup();
    await files();
    const [only, ...rest] = diffs();
    assert.deepEqual(rest, []);
    assert.equal(only?.[0], clone);
    assert.deepEqual(only?.slice(-3), [start, tip, '--']);
    const config = options[0]?.config ?? {};
    assert.equal(config['core.fsmonitor'], 'false');
  });

  it('names a file once however many of its diffs hold it', async () => {
    const { files } = setup({ diff: diffOf('web/test/a.test.mjs', 'web/test/a.test.mjs') });
    assert.deepEqual(await files(), ['web/test/a.test.mjs']);
  });

  it('names none for a batch whose recipe has no red step', async () => {
    const { files, calls, read } = setup({ of: null });
    assert.deepEqual(await files(), []);
    assert.deepEqual(calls, []);
    assert.deepEqual(read, []);
  });

  it('names none for a red step that has no commits: it never succeeded, or recorded no tip', async () => {
    const { files, calls } = setup({ events: eventsOf({ tipped: false }) });
    assert.deepEqual(await files(), []);
    assert.deepEqual(calls, []);
  });

  it('names none when git cannot read the diff, and reads no map', async () => {
    const { files, read } = setup({ diffEnd: failed('fatal: bad object\n') });
    assert.deepEqual(await files(), []);
    assert.deepEqual(read, []);
  });
});

describe('redTestFiles: a red step of several rounds with the Cellarman between them', () => {
  const second = '7'.repeat(40);
  const codeAt = '9'.repeat(40);
  const ref = { batchId, stepId: 'gauge' };
  /** Round 1 ran from `start` to `tip`; the Cellarman's code lies between it and round 2, from `codeAt`. */
  const rounds: Event[] = [
    ...eventsOf(),
    eventBuilders['step.scheduled']({
      ...ref,
      attempt: 2,
      deadlineAt,
      route: { from: 'implement', why: 'findings' },
    }),
    eventBuilders['step.started']({
      at,
      ...ref,
      attempt: 2,
      worktree: {
        repo: 'acme/api',
        path: join('/work', 'g2'),
        branch: 'foedrum/12-1/gauge/2',
        commit: codeAt,
      },
    }),
    eventBuilders['step.finished']({
      at,
      ...ref,
      attempt: 2,
      outcome: { kind: 'succeeded', output: null },
      tip: second,
    }),
  ];
  const answered = (
    range: Record<string, string>,
    { events = rounds, lines = {} }: { events?: Event[]; lines?: Record<string, string> } = {},
  ) => {
    const { git, calls } = fakeGit((_cwd, args) => {
      if (args.includes('rev-list')) return ok(lines[args.at(-2) ?? ''] ?? '');
      if (!args.includes('diff')) return undefined;
      const asked = `${args.at(-3)}..${args.at(-2)}`;
      return range[asked] === undefined ? failed('fatal: bad revision\n') : ok(range[asked]);
    });
    const state = fold(events);
    const read: string[] = [];
    const files = () =>
      redTestFiles({
        git,
        clone,
        head,
        testMap: async (repo, commit) => {
          read.push(`${repo} at ${commit}`);
          return mapOf(web);
        },
        state,
        batch: state.batches.get(batchId) ?? assert.fail(),
        repo: 'acme/api',
        of: 'gauge',
        platform: 'linux',
      });
    const asked = () =>
      calls
        .filter(([, ...args]) => args.includes('diff'))
        .map((call) => call.slice(-3, -1).join('..'));
    return { files, read, asked };
  };
  const diffs = {
    [`${start}..${tip}`]: diffOf('web/test/a.test.mjs'),
    [`${codeAt}..${second}`]: diffOf('web/test/b.test.mjs'),
    // The two rounds and the Cellarman's code between them, which a Cellarman's test file is part of.
    [`${start}..${second}`]: diffOf(
      'web/test/a.test.mjs',
      'web/test/cellarman.test.mjs',
      'web/test/b.test.mjs',
    ),
  };

  it("names the test files of each round, and none the Cellarman's code between them changed", async () => {
    const { files } = answered(diffs);
    assert.deepEqual(await files(), ['web/test/a.test.mjs', 'web/test/b.test.mjs']);
  });

  it('reads each round from where it started to its tip, never from where the first round started to the last tip', async () => {
    const { files, asked } = answered(diffs);
    await files();
    assert.deepEqual(asked(), [`${start}..${tip}`, `${codeAt}..${second}`]);
  });

  it("reads the map the red step committed at the last round's tip: regression test", async () => {
    const { files, read } = answered(diffs);
    await files();
    assert.deepEqual(read, [`acme/api at ${start}`, `acme/api at ${second}`]);
  });

  it('names none when git cannot read one of the rounds', async () => {
    const { files } = answered({
      [`${start}..${tip}`]: diffs[`${start}..${tip}`] ?? '',
      [`${start}..${second}`]: diffs[`${start}..${second}`] ?? '',
    });
    assert.deepEqual(await files(), []);
  });

  // Round 2 started with a merge of main, `merge`, whose second parent is main's tip.
  const mainTip = 'b'.repeat(40);
  const lines = {
    [`${start}..${tip}`]: `${tip} ${start}\n`,
    [`${codeAt}..${second}`]: `${second} ${merge}\n${merge} ${codeAt} ${mainTip}\n`,
  };
  for (const [how, result] of [
    ['a clean merge of main', { base: mainTip, merged: merge }],
    ['a merge of main the Gauger concluded', { base: mainTip, kept: { files: [], more: 0 } }],
  ] as const) {
    it(`names no test file that ${how} brought into a round`, async () => {
      const events: Event[] = [
        ...rounds,
        eventBuilders['effect.applied']({
          key: effectKey.encode(baseMergeKey({ ...ref, attempt: 2 })),
          result,
        }),
      ];
      const { files } = answered(
        {
          [`${start}..${tip}`]: diffOf('web/test/a.test.mjs'),
          [`${codeAt}..${second}`]: diffOf('web/test/b.test.mjs', 'web/test/main.test.mjs'),
          [`${merge}..${second}`]: diffOf('web/test/b.test.mjs'),
        },
        { events, lines },
      );
      assert.deepEqual(await files(), ['web/test/a.test.mjs', 'web/test/b.test.mjs']);
    });
  }
});

describe('redTestFiles: the effective map the files are judged by (ADR 0274)', () => {
  it("reads the base's map where the batch started and the map the red step committed", async () => {
    const { files, read } = setup();
    await files();
    assert.deepEqual(read, [`acme/api at ${start}`, `acme/api at ${tip}`]);
  });

  it('finds the start of a repository the step recorded in another case', async () => {
    const { files, read } = setup({
      repo: 'Acme/API',
      events: eventsOf({ repo: 'acme/api' }),
    });
    assert.deepEqual(await files(), ['web/test/a.test.mjs']);
    assert.deepEqual(read, [`Acme/API at ${start}`, `Acme/API at ${tip}`]);
  });

  it("reads the base the batch merged when its merge is on the line to the brewer's head", async () => {
    const { files, read, calls } = setup({
      events: eventsOf({ more: mergeEvents() }),
      maps: { [merged]: mapOf(web), [tip]: mapOf(web) },
      ancestors: [merge],
    });
    assert.deepEqual(await files(), ['web/test/a.test.mjs']);
    assert.deepEqual(read, [`acme/api at ${merged}`, `acme/api at ${tip}`]);
    const asked = calls.find(([, ...args]) => args.includes('merge-base'));
    assert.deepEqual(asked, [clone, 'merge-base', '--is-ancestor', merge, head]);
  });

  it('reads where the batch started when its merge is not on the line to the head', async () => {
    const { files, read } = setup({
      events: eventsOf({ more: mergeEvents() }),
      ancestors: [],
    });
    await files();
    assert.deepEqual(read, [`acme/api at ${start}`, `acme/api at ${tip}`]);
  });

  it("judges a file by the modules of both maps: the base's, and those only the red step's map adds", async () => {
    const { files } = setup({
      diff: diffOf('web/test/a.test.mjs', 'py/tests/test_a.py'),
      maps: { [start]: mapOf(web), [tip]: mapOf(py) },
    });
    // The base lists web, so it stays; the red step's map has py, which the base does not list.
    assert.deepEqual(await files(), ['web/test/a.test.mjs', 'py/tests/test_a.py']);
  });

  it("judges a file by the red step's map alone when the base has none", async () => {
    const { files } = setup({ maps: { [tip]: mapOf(web) } });
    assert.deepEqual(await files(), ['web/test/a.test.mjs']);
  });

  it("judges a file by the base's map alone when the red step's cannot be read", async () => {
    const unreadable: MapRead = { kind: 'unreadable', reason: 'it is not JSONC' };
    const { files } = setup({ maps: { [start]: mapOf(web), [tip]: unreadable } });
    assert.deepEqual(await files(), ['web/test/a.test.mjs']);
  });

  it('names none when neither map can say where the tests are', async () => {
    const { files } = setup({ maps: {} });
    assert.deepEqual(await files(), []);
  });

  it("reads no map of the base when the batch has no start in the repository and no merge, and judges by the red step's", async () => {
    const { files, read } = setup({ repo: 'other/repo', maps: { [tip]: mapOf(web) } });
    assert.deepEqual(await files(), ['web/test/a.test.mjs']);
    assert.deepEqual(read, [`other/repo at ${tip}`]);
  });

  it('judges the paths by case only where the file system folds it', async () => {
    const diff = diffOf('Web/Test/A.test.mjs');
    assert.deepEqual(await setup({ diff, platform: 'linux' }).files(), []);
    assert.deepEqual(await setup({ diff, platform: 'win32' }).files(), ['Web/Test/A.test.mjs']);
  });
});

describe('redTestFiles: a batch rewound to the step after the red step', () => {
  /** The step after the red step, scheduled, and a person's rewind of the batch to it at `tip`. */
  const rewound = (): Event[] => [
    eventBuilders['step.scheduled']({ batchId, stepId: 'implement', attempt: 1, deadlineAt }),
    eventBuilders['batch.rewound']({
      batchId,
      toStepId: 'implement',
      by: 'maintainer',
      via: 'terminal',
      shas: { 'acme/api': tip },
    }),
  ];

  it('names the files of the round the rewind left whole, once git places it: regression test', async () => {
    const { files } = setup({ events: eventsOf({ more: rewound() }), history: lineOf(start, tip) });
    assert.deepEqual(await files(), ['web/test/a.test.mjs']);
  });

  it('names none when git cannot tell where the rewind put the batch among the rounds', async () => {
    // The history lacks the start of the round, so `merge-base` fails for it.
    const { files, read } = setup({ events: eventsOf({ more: rewound() }), history: lineOf(tip) });
    assert.deepEqual(await files(), []);
    assert.deepEqual(read, []);
  });
});
