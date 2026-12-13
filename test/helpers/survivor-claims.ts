// The shapes a test of a survivor claim needs beyond the Gauger's own: a batch where Brett blocked
// on survivors and the Gauger's round was sent back along them, and `claimed` over a fake git,
// fake scratch trees and a fake test run, as `mutated`'s tests have.

import { join } from 'node:path';
import type { TestRun, TestRunEnd, TestScope } from '../../src/checks/check-runner.ts';
import type { MappedReport } from '../../src/checks/red-proof.ts';
import { claimed } from '../../src/checks/survivor-claims.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import type { AttemptRef } from '../../src/engine/attempt-key.ts';
import type { AttemptEnd, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { fold } from '../../src/engine/fold.ts';
import type { TestResult } from '../../src/formats/test-report.ts';
import type { Event, MutantRecord, ScheduleRoute } from '../../src/schemas/events.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';
import type { CommitTree } from '../../src/workspace/merge-tree-git.ts';
import { BRETT, brettMap, CLONE, gitOk, HEAD, T0 } from './brett-mutated.ts';
import { eventBuilders, recipeChosenBy } from './events.ts';

export const deadlineAt = '2026-11-03T12:20:00.000Z';
export const GAUGE: AttemptRef = { batchId: '12-1', stepId: 'gauge', attempt: 1 };
export const TEST = 'test/unit/add.test.ts';

export const code = [
  'export const add = (a, b) => a + b;',
  'export const clamp = (n) => (n > 10 ? 10 : n);',
  '',
].join('\n');

export const survivedAdd: MutantRecord = {
  file: 'src/add.mjs',
  line: 1,
  description: 'add subtracts',
  original: 'export const add = (a, b) => a + b;',
  replacement: 'export const add = (a, b) => a - b;',
  verdict: { kind: 'survived' },
  durationMs: 0,
};

const worktree = (stepId: string, commit: string) => ({
  repo: 'acme/api',
  path: join('/work', 'acme.api', 'attempts', '12-1', stepId, '1'),
  branch: `foedrum/12-1/${stepId}/1`,
  commit,
});

/** How the Brett step the round came back from stands. */
export type BrettState = 'blocked' | 'running' | 'without a worktree';

/**
 * The batch: Brett at `HEAD`, as `brett` says, and the Gauger's round scheduled by `route`, which
 * is a findings route from Brett unless told otherwise, started at its own commit.
 */
export const claimEvents = (
  mutants: readonly MutantRecord[],
  { brett = 'blocked', route }: { brett?: BrettState; route?: ScheduleRoute } = {},
): Event[] => [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'taste', reason: 'l' }),
  eventBuilders['step.scheduled']({ ...BRETT, deadlineAt }),
  eventBuilders['step.started']({
    ...BRETT,
    at: T0,
    ...(brett === 'without a worktree' ? {} : { worktree: worktree('brett', HEAD) }),
  }),
  ...(brett === 'running'
    ? []
    : [
        eventBuilders['step.finished']({
          ...BRETT,
          at: T0,
          outcome: {
            kind: 'failed',
            retryable: false,
            reason: 'blocked (findings): the tests let a mutant survive',
          },
          mutants: [...mutants],
        }),
      ]),
  eventBuilders['step.scheduled']({
    ...GAUGE,
    deadlineAt,
    route: route ?? { from: 'brett', why: 'findings' },
  }),
  eventBuilders['step.started']({ ...GAUGE, at: T0, worktree: worktree('gauge', 'd'.repeat(40)) }),
];

/** What git says `cat-file -t` of a path at Brett's commit; any other path is missing. */
const kinds: Record<string, GitResult> = {
  [TEST]: gitOk('blob\n'),
  'test/unit/other.test.ts': gitOk('blob\n'),
  'test/helpers/x.ts': gitOk('blob\n'),
  'test/unit/folder': gitOk('tree\n'),
  'test/unit/slow.test.ts': {
    code: null,
    stdout: '',
    stderr: 'git timed out after 10000 ms',
    killed: 'timed-out',
  },
};

/** A git whose clone holds the test files of `kinds` at Brett's commit and no other path. */
export const claimGit: Git = async (_cwd, args) => {
  const place = args.find((arg) => arg.includes(':')) ?? '';
  const [at = '', path = ''] = place.split(/:(.*)/s);
  const found = kinds[path];
  return args.includes('cat-file') && at === HEAD && found !== undefined
    ? found
    : { code: 128, stdout: '', stderr: `fatal: path '${path}' does not exist in '${at}'` };
};

type Outcomes = Readonly<Record<string, TestResult>>;

export const baseline: Outcomes = {
  'adds two numbers': 'passed',
  'adds negatives': 'passed',
};

export const ran = (outcomes: Outcomes): TestRunEnd => ({
  kind: 'ran',
  reading: {
    result: 'exited',
    check: 'test',
    command: 'npm test',
    durationMs: 0,
    exitCode: Object.values(outcomes).includes('failed') ? 1 : 0,
    tail: '',
  },
  reports: [
    {
      module: 'api',
      other: '',
      tests: Object.entries(outcomes).map(([name, result]) => ({
        name,
        result,
        leaf: true,
        detail: '',
      })),
    } satisfies MappedReport,
  ],
});

/** A mutant tree's file as its edit rewrote the commit's text. */
export interface Edited {
  file: string;
  content: string;
}

/** A run of a tree holding `a - b` fails the add test; one holding anything else passes. */
export const killsSubtraction = (edit: Edited | undefined): TestRunEnd =>
  edit?.content.includes('a - b') === true
    ? ran({ ...baseline, 'adds two numbers': 'failed' })
    : ran(baseline);

/** A Gauger attempt that ends `succeeded` with an out doc holding `dispositions`, or as `ending` says. */
export const gaugerAnswering = (
  dispositions: readonly Record<string, string | number>[],
  ending?: AttemptEnd['ending'],
): BrewerRunner => ({
  start: () => ({
    ended: Promise.resolve({
      ending: ending ?? {
        kind: 'succeeded',
        output: { status: 'done', summary: 'Answered', dispositions: [...dispositions] },
      },
    }),
    stop: () => {},
  }),
  progress: () => undefined,
});

/** The claim of a `fixed` disposition at the survivor `file:line` that names `test`. */
export const claim = (test: string, line = 1, file = 'src/add.mjs') => ({
  disposition: 'fixed',
  file,
  line,
  test,
});

export interface ClaimSetup {
  runner: BrewerRunner;
  events?: Event[];
  runs?: (edit: Edited | undefined, scope: TestScope | undefined) => TestRunEnd;
  /** The text of the mutated file at Brett's commit; the edit is applied to it. */
  checkedOut?: string;
  map?: MapRead;
  testMap?: () => Promise<MapRead>;
  git?: Git;
  clock?: () => Date;
}

/**
 * `claimed` around `runner`, over the batch of `events`, and what its runs asked of the fakes: the
 * trees it opened, each run and the git calls.
 */
export const claimsOver = ({
  runner,
  events = claimEvents([survivedAdd]),
  runs = () => ran(baseline),
  checkedOut = code,
  map = brettMap,
  testMap = async () => map,
  git = claimGit,
  clock = () => new Date(T0),
}: ClaimSetup) => {
  const edits = new Map<string, Edited | undefined>();
  const opened: { commit: string; edit?: Edited }[] = [];
  const calls: { edit: Edited | undefined; scope: TestScope | undefined }[] = [];
  const asked: (readonly string[])[] = [];
  const tree: CommitTree = async (commit, use, options = {}) => {
    const path = join('/scratch', String(edits.size + 1));
    const edit =
      options.edit === undefined
        ? undefined
        : { file: options.edit.file, content: options.edit.rewrite(checkedOut) };
    opened.push({ commit, ...(edit === undefined ? {} : { edit }) });
    edits.set(path, edit);
    return use(path);
  };
  const testRun: TestRun = async (at, _modules, _deadline, _signal, scope) => {
    const edit = edits.get(at.path);
    calls.push({ edit, scope });
    const ended = runs(edit, scope);
    // As the real runner's end: a run its `testFiles` command scoped names the files it ran.
    return ended.kind === 'ran' && scope?.files !== undefined
      ? { ...ended, files: scope.files }
      : ended;
  };
  const state = fold(events);
  const wrapped = claimed({
    runner,
    state: () => state,
    git: (cwd, args, options) => {
      if (cwd !== CLONE) throw new Error(`git asked in ${cwd}`);
      asked.push(args);
      return git(cwd, args, options);
    },
    clone: () => CLONE,
    testMap,
    tree: () => tree,
    testRun,
    platform: 'linux',
    clock,
  });
  const limits = { outDoc: { file: 'gauge.md', schema: OutDocFrontmatter }, blocking: false };
  const start = () => wrapped.start({ ref: GAUGE, limits });
  const end = (): Promise<AttemptEnd> => start().ended;
  return { end, start, calls, opened, asked, progress: wrapped.progress };
};
