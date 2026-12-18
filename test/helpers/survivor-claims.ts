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

/** Where the Gauger's round started: a commit that holds what Brett's commit holds. */
export const ROUND_START = 'd'.repeat(40);
/** The commit a Gauger round that committed tests ended at: its start, plus those tests. */
export const GAUGER_TIP = 'e'.repeat(40);
/** The worktree and the branch of the Gauger's attempt, which hold its commit. */
export const GAUGE_WORKTREE = worktree('gauge', ROUND_START).path;
export const GAUGE_BRANCH = worktree('gauge', ROUND_START).branch;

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

/** The test files a Gauger round changed or added, as its commit holds them. */
export interface RoundTests {
  /** Files Brett's commit holds, with other text in the round's commit. */
  changed?: readonly string[];
  /** Files only the round's commit holds. */
  added?: readonly string[];
}

const failed = (stderr: string): GitResult => ({ code: 128, stdout: '', stderr });

/**
 * A git whose clone holds three commits: Brett's, the start of the Gauger's round, and the round's
 * own tip, which holds `round`'s tests beside them and is the start itself when the round
 * committed none. It answers `cat-file -t`, `rev-parse` of the Gauger's branch (and of `HEAD` in
 * its worktree), of a commit and of a path at a commit as a blob id, and the file lists of `diff`
 * between two commits (`--name-only`, `--name-status`, `-z`, `--quiet`); it reads no blob.
 */
export const claimGitWith = ({ changed = [], added = [] }: RoundTests = {}): Git => {
  const tip = changed.length + added.length > 0 ? GAUGER_TIP : ROUND_START;
  const touched = new Set([...changed, ...added]);
  const kindAt = (commit: string, path: string): GitResult | undefined => {
    if (commit === HEAD || commit === ROUND_START) return kinds[path];
    if (commit !== GAUGER_TIP) return undefined;
    return added.includes(path) ? gitOk('blob\n') : kinds[path];
  };
  // A blob id differs between two commits exactly when the round changed or added the path.
  const blobAt = (commit: string, path: string): string | undefined =>
    kindAt(commit, path) === undefined
      ? undefined
      : `${commit === GAUGER_TIP && touched.has(path) ? 'new' : 'old'}:${path}`;
  const universe = [...new Set([...Object.keys(kinds), ...added])].sort();
  const between = (from: string, to: string): string[] =>
    universe.filter((path) => blobAt(from, path) !== blobAt(to, path));

  const diffOf = (args: readonly string[]): GitResult => {
    const [from, to] = args
      .flatMap((arg) => arg.split(/\.{2,3}/))
      .filter((arg) => /^[0-9a-f]{40}$/.test(arg));
    if (from === undefined || to === undefined) return failed('fatal: bad revision');
    const stop = args.indexOf('--');
    const specs = stop < 0 ? [] : args.slice(stop + 1);
    const paths = between(from, to).filter((path) => specs.length === 0 || specs.includes(path));
    if (args.includes('--quiet') || args.includes('--exit-code')) {
      return { code: paths.length > 0 ? 1 : 0, stdout: '', stderr: '' };
    }
    const end = args.includes('-z') ? '\0' : '\n';
    const status = (path: string) =>
      blobAt(from, path) === undefined ? 'A' : blobAt(to, path) === undefined ? 'D' : 'M';
    const lines = args.includes('--name-status')
      ? paths.map((path) => `${status(path)}${end === '\0' ? '\0' : '\t'}${path}`)
      : paths;
    return gitOk(lines.map((line) => `${line}${end}`).join(''));
  };

  return async (cwd, args) => {
    const place = args.find((arg) => arg.includes(':') && !arg.startsWith('-')) ?? '';
    const [at = '', path = ''] = place.split(/:(.*)/s);
    const missing = failed(`fatal: path '${path}' does not exist in '${at}'`);
    if (args.includes('cat-file')) {
      const found = kindAt(at, path);
      if (found === undefined || args.includes('blob')) return missing;
      return args.includes('-e') ? gitOk('') : found;
    }
    if (args.includes('rev-parse')) {
      const ref = (args.filter((arg) => !arg.startsWith('-')).at(-1) ?? '').replace(
        /\^\{commit\}$/,
        '',
      );
      if (ref.includes(':')) {
        const id = blobAt(at, path);
        return id === undefined ? missing : gitOk(`${id}\n`);
      }
      const branch = [GAUGE_BRANCH, `refs/heads/${GAUGE_BRANCH}`, `heads/${GAUGE_BRANCH}`];
      if (branch.includes(ref) || (ref === 'HEAD' && cwd === GAUGE_WORKTREE)) {
        return gitOk(`${tip}\n`);
      }
      return [HEAD, ROUND_START, GAUGER_TIP].includes(ref)
        ? gitOk(`${ref}\n`)
        : failed(`fatal: ambiguous argument '${ref}': unknown revision`);
    }
    if (args.includes('diff') || args.includes('diff-tree')) return diffOf(args);
    return missing;
  };
};

/** A git whose clone holds the test files of `kinds` at Brett's commit, and a round with no commit. */
export const claimGit: Git = claimGitWith();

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

/** `killsSubtraction` in a tree at `commit` only: a tree at any other commit survives the mutant. */
export const killsSubtractionAt =
  (commit: string) =>
  (edit: Edited | undefined, _scope: TestScope | undefined, at: string): TestRunEnd =>
    at === commit ? killsSubtraction(edit) : ran(baseline);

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
  /** The run of a tree: its edit, the files it is scoped to and the commit the tree was made at. */
  runs?: (edit: Edited | undefined, scope: TestScope | undefined, commit: string) => TestRunEnd;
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
  const commits = new Map<string, string>();
  const opened: { commit: string; edit?: Edited }[] = [];
  const calls: { edit: Edited | undefined; scope: TestScope | undefined; commit: string }[] = [];
  const asked: (readonly string[])[] = [];
  const tree: CommitTree = async (commit, use, options = {}) => {
    const path = join('/scratch', String(edits.size + 1));
    const edit =
      options.edit === undefined
        ? undefined
        : { file: options.edit.file, content: options.edit.rewrite(checkedOut) };
    opened.push({ commit, ...(edit === undefined ? {} : { edit }) });
    edits.set(path, edit);
    commits.set(path, commit);
    return use(path);
  };
  const testRun: TestRun = async (at, _modules, _deadline, _signal, scope) => {
    const edit = edits.get(at.path);
    const commit = commits.get(at.path) ?? '';
    calls.push({ edit, scope, commit });
    const ended = runs(edit, scope, commit);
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
      // The clone, or the Gauger's own worktree, which holds the round's commit.
      if (cwd !== CLONE && cwd !== GAUGE_WORKTREE) throw new Error(`git asked in ${cwd}`);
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
