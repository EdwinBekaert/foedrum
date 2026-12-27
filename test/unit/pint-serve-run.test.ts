// Pint from `defaults/` through `foedrum serve`'s runServe on the fakes (docs/design/testing/unit.md).
// It holds what only a run of Pint itself shows and the demo, whose recipe is its own, does not: the
// route input of the Cellarman's second attempt with the failed check's own TAP line, the acceptance
// Taster's checklist and lens, the bottle branch's commits, and the pull request's one-line body.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { runServe, type ServeShell } from '../../src/cli/serve.ts';
import { serveSetup } from '../../src/cli/serve-config.ts';
import { attemptKey } from '../../src/engine/attempt-key.ts';
import { readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { removeTree } from '../../src/platform/remove.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { Git } from '../../src/workspace/git.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';
import {
  NIP_ORDER,
  NIP_SCRIPT,
  NIP_TARGET_FILES,
  NIP_TEST_REPORT,
  nipBreweryFiles,
  nipTargetConfig,
  scriptedNip,
} from '../helpers/nip-fixture.ts';
import { recordedTap, tapRanIn } from '../helpers/node-test-tap.ts';
import { serveInputs } from '../helpers/serve-brewery.ts';
import { snapshotGit } from '../helpers/snapshot-git.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';
import { withWorktreeRecords } from '../helpers/worktree-records.ts';

const BREWERY = 'acme/brewery';
const TARGET = 'acme/web';
const USER = 'ann';
const BATCH = `${NIP_ORDER.number}-1`;
const t0 = new Date('2026-12-04T12:00:00.000Z');

/** The route input of the Cellarman's second attempt. */
const ROUTE = /why step implement runs again: the failed checks of step green/;
/** The failed check's own TAP line for the Gauger's test, which no order or file holds. */
const FAILED_READING = /not ok 2 - greets a stranger when no name is given/;

const greet = (files: Readonly<Record<string, string>>) => ({
  'greet.mjs': files['greet.mjs'] ?? NIP_TARGET_FILES['greet.mjs'],
  'greet.test.mjs': files['greet.test.mjs'] ?? NIP_TARGET_FILES['greet.test.mjs'],
});
const gauged = greet(NIP_SCRIPT.gauge?.[0]?.files ?? {});
/** What the test line wrote, recorded once from a real run of these files, and its exit code. */
const runs = [
  { files: greet({}), tap: recordedTap('greet-one'), exitCode: 0 },
  { files: gauged, tap: recordedTap('greet-red'), exitCode: 1 },
  {
    files: { ...gauged, ...NIP_SCRIPT.implement?.[0]?.files },
    tap: recordedTap('greet-forgets'),
    exitCode: 1,
  },
  {
    files: { ...gauged, ...NIP_SCRIPT.implement?.[1]?.files },
    tap: recordedTap('greet-green'),
    exitCode: 0,
  },
];

interface Run {
  /** serve's lines. */
  output: string;
  events: Event[];
  prompts: ReadonlyMap<string, string>;
  api: ReturnType<typeof fakeGitHubApi>;
  /** The subjects of the commit each push pushed, newest first. */
  pushed: string[][];
}

/** serve's runServe on Pint's order until its batch is on tap, or Stuck, and one tick more. */
const brewPint = async (workRoot: string): Promise<Run> => {
  const files = nipBreweryFiles({ brewery: BREWERY, target: TARGET, user: USER });
  const clone = join(workRoot, 'web');
  const inputs = serveInputs();
  const ready = serveSetup(
    serveInputs({
      files: {
        ...inputs.files,
        config: files['foedrum.jsonc'] ?? '',
        local: JSON.stringify({ workRoot, clones: { [TARGET]: clone } }),
        models: files['models.jsonc'] ?? '',
        // No recipe or brewer of the Brewery's own: Pint and its brewers come from `defaults/`.
        brewery: readBreweryFiles(join(workRoot, 'no-brewery')),
      },
    }),
  );
  assert.equal(ready.kind, 'ready', ready.kind === 'refused' ? ready.problems.join('\n') : '');
  if (ready.kind !== 'ready') throw new Error('serve refused the Brewery');
  const { setup } = ready;

  // The target's main, and each attempt branch where its worktree starts and its brewer commits.
  const branchOf = new Map<string, string>();
  const repo = snapshotGit({
    worktreeAt: (cwd) => repo.resolve(`refs/heads/${branchOf.get(cwd) ?? ''}`),
  });
  const main = repo.commit(undefined, NIP_TARGET_FILES, 'Start web');
  repo.setBranch('main', main);
  const tips: Record<string, string> = {};
  const fake = fakeWorktrees({ root: join(workRoot, 'acme.web', 'attempts'), commit: main, tips });
  const openedAt = ({ path, branch }: { path: string; branch: string }, commit: string): void => {
    repo.setBranch(branch, commit);
    tips[branch] = commit;
    branchOf.set(path, branch);
  };
  const worktrees: Awaited<ReturnType<ServeShell['worktrees']>> = {
    ...fake,
    create: async (ref, base) => {
      const made = await fake.create(ref, base);
      const commit = repo.resolve(base) ?? made.commit;
      openedAt(made, commit);
      return { ...made, commit };
    },
    fromCommit: async (ref, sha) => {
      const start = await fake.fromCommit(ref, sha);
      if (start.kind === 'made') openedAt(start.worktree, sha);
      return start;
    },
  };

  // The scripted brewers write into their worktree and commit with git add and git commit, which
  // land here as a commit on the attempt's branch.
  const written = new Map<string, string>();
  const staged = new Map<string, Record<string, string>>();
  const brewerGit: Git = async (cwd, args) => {
    const [command, ...rest] = args;
    if (command === 'add') {
      const paths = rest.filter((arg) => arg !== '--');
      staged.set(
        cwd,
        Object.fromEntries(paths.map((path) => [path, written.get(join(cwd, path)) ?? ''])),
      );
      return { code: 0, stdout: '', stderr: '' };
    }
    if (command === 'commit') {
      const branch = branchOf.get(cwd) ?? '';
      const sha = repo.commit(
        repo.resolve(`refs/heads/${branch}`),
        staged.get(cwd) ?? {},
        String(rest.at(-1)),
      );
      repo.setBranch(branch, sha);
      tips[branch] = sha;
      return { code: 0, stdout: '', stderr: '' };
    }
    throw new Error(`the scripted brewer runs no git ${command}`);
  };
  let brewers: ReturnType<typeof scriptedNip> | undefined;

  // The test line: what node --test wrote for the files at the worktree's branch, to stdout and to
  // the report the test map names.
  const testLine = nipTargetConfig().checks.test;
  const exec: ExecProcess = async (file, args, { cwd }) => {
    assert.deepEqual([file, args], [testLine, []]);
    const at = repo.get(repo.resolve(`refs/heads/${branchOf.get(cwd) ?? ''}`) ?? '')?.files;
    const run = runs.find(({ files }) =>
      Object.entries(files).every(([path, text]) => at?.[path] === text),
    );
    assert.ok(run !== undefined, `no recorded run for the files at ${cwd}`);
    const tap = tapRanIn(run.tap, cwd);
    mkdirSync(cwd, { recursive: true });
    writeFileSync(join(cwd, NIP_TEST_REPORT), tap);
    return { exitCode: run.exitCode, stdout: tap, stderr: '', output: tap };
  };

  const pushed: string[][] = [];
  const api = fakeGitHubApi({
    login: USER,
    issues: { [BREWERY]: [{ ...NIP_ORDER, labels: [...NIP_ORDER.labels], author: USER }] },
  });
  const store = openSqliteEventStore(':memory:');
  const lines: string[] = [];
  const controller = new AbortController();
  let ticks = 0;
  let ended = 0;
  const shell: ServeShell = {
    out: (line) => lines.push(line),
    signal: controller.signal,
    clock: () => t0,
    // Between ticks: stops one tick after the batch is on tap or Stuck, so its cleanup runs, or
    // after 200 ticks.
    wait: async () => {
      ticks++;
      const lane = fold(store.eventsAfter(0).map(({ event }) => event)).batches.get(BATCH)?.lane;
      if (lane?.kind === 'on_tap' || lane?.kind === 'stuck') ended++;
      if (ended > 1 || ticks > 200) controller.abort();
    },
    lock: () => fakeLock('cellar'),
    openStore: () => ({ ...store, close: () => {} }),
    stateBranch: () => ({
      start: async () => ({ decision: 'ready' }),
      flush: async () => ({ kind: 'unchanged' }),
    }),
    worktrees: async () => worktrees,
    // main never moves, so a check's round has nothing to merge.
    merge: () => ({
      head: async (path) => repo.resolve(`refs/heads/${branchOf.get(path) ?? ''}`) ?? '',
      parents: async (_path, commit) => [...(repo.get(commit)?.parents ?? [])],
      abort: async () => {},
      pending: async () => undefined,
      dirty: async () => false,
      merge: () => Promise.reject(new Error('main never moves, so nothing is merged')),
    }),
    push: () =>
      fakeBranchPush({
        commit: async (revision) => {
          const sha = repo.resolve(revision) ?? repo.resolve(`refs/heads/${revision}`);
          if (sha === undefined) throw new Error(`no commit ${revision}`);
          return sha;
        },
        baseTip: async () => main,
        isAncestor: async (commit, of) =>
          (await repo.git(clone, ['merge-base', '--is-ancestor', commit, of])).code === 0,
        push: async (commit) => {
          pushed.push(repo.subjects(commit));
        },
      }),
    runner: (_claude, plan) => {
      brewers = scriptedNip({
        plan,
        git: brewerGit,
        config: {},
        // On disk too: the next step's plan reads this attempt's out doc from its worktree.
        write: (path, text) => {
          written.set(path, text);
          mkdirSync(dirname(path), { recursive: true });
          writeFileSync(path, text);
        },
      });
      return brewers;
    },
    exec,
    setup: () => Promise.reject(new Error('the target has no setup line')),
    gh: ghOver(api.fetch).exec,
    git: repo.git,
  };
  try {
    const recorded = withWorktreeRecords(shell, join(workRoot, 'clone-git'));
    assert.equal(await runServe(setup, recorded), 0, lines.join('\n'));
    return {
      output: lines.join('\n'),
      events: store.eventsAfter(0).map(({ event }) => event),
      prompts: brewers?.prompts ?? new Map(),
      api,
      pushed,
    };
  } finally {
    store.close();
  }
};

describe('Pint through runServe on the fakes', () => {
  let dir: TempDir;
  /** The one run every test reads. */
  let run: Run;
  before(async () => {
    dir = makeTempDir('pint-serve-run');
    run = await brewPint(dir.path);
  });
  after(() => removeTree(dir.path));

  const promptOf = (stepId: string, attempt: number) =>
    run.prompts.get(attemptKey.encode({ batchId: BATCH, stepId, attempt })) ?? '';

  it("brews the labelled issue into one pull request through Pint's steps, a red proof and a failed check", () => {
    const dump = `${run.output}\n${JSON.stringify(run.events, null, 1)}`;
    const lane = fold(run.events).batches.get(BATCH)?.lane;
    const [pull] = run.api.pulls;
    assert.deepEqual(
      lane,
      {
        kind: 'on_tap',
        pullRequests: [`https://github.com/${TARGET}/pull/${pull?.number}`],
      },
      dump,
    );
    // Pint's four Tasters run side by side, so any may finish first: compared in the recipe's order.
    const tasters = ['correctness', 'acceptance', 'security', 'design-conformance'];
    const outcomes = run.events.flatMap((event) =>
      event.type === 'step.finished' && event.batchId === BATCH
        ? [`${event.stepId}#${event.attempt} ${event.outcome.kind}`]
        : [],
    );
    const first = outcomes.findIndex((line) => tasters.some((id) => line.startsWith(`${id}#`)));
    const group = outcomes.slice(first, first + tasters.length);
    const tasted = tasters.map((id) => group.find((line) => line.startsWith(`${id}#`)));
    assert.deepEqual(
      [...outcomes.slice(0, first), ...tasted, ...outcomes.slice(first + tasters.length)],
      [
        'survey#1 succeeded',
        'survey-check#1 succeeded',
        'map#1 succeeded',
        'gauge#1 succeeded',
        'red#1 succeeded',
        'taste-tests#1 succeeded',
        'implement#1 succeeded',
        'fine#1 succeeded',
        'green#1 failed',
        'implement#2 succeeded',
        'fine#2 succeeded',
        'green#2 succeeded',
        'docs#1 succeeded',
        'correctness#1 succeeded',
        'acceptance#1 succeeded',
        'security#1 succeeded',
        'design-conformance#1 succeeded',
        'open-pull-request#1 succeeded',
      ],
      dump,
    );
    const routes = run.events.flatMap((event) =>
      event.type === 'step.scheduled' && event.route !== undefined
        ? [[event.stepId, event.route.from]]
        : [],
    );
    assert.deepEqual(routes, [['implement', 'green']], dump);
    const effects = run.events.flatMap((event) =>
      event.type === 'effect.applied' ? [effectKey.decode(event.key)] : [],
    );
    assert.deepEqual(
      effects.filter(({ effect }) => effect === 'pull_request'),
      [{ batchId: BATCH, effect: 'pull_request' }],
    );
  });

  it("pushes the bottle branch with the Maltster's test map, the Gauger's test and the Cellarman's two fixes", () => {
    assert.deepEqual(run.pushed, [
      [
        NIP_SCRIPT.implement?.[1]?.message,
        NIP_SCRIPT.implement?.[0]?.message,
        NIP_SCRIPT.gauge?.[0]?.message,
        NIP_SCRIPT.survey?.[0]?.message,
        'Start web',
      ],
    ]);
  });

  it("tells the Cellarman's second attempt why it runs again, with the failed check's TAP line, and not its first", () => {
    assert.ok(promptOf('implement', 1) !== '', [...run.prompts.keys()].join(', '));
    assert.doesNotMatch(promptOf('implement', 1), ROUTE);
    assert.doesNotMatch(promptOf('implement', 1), FAILED_READING);
    assert.match(promptOf('implement', 2), ROUTE);
    assert.match(promptOf('implement', 2), FAILED_READING);
  });

  it("gives the acceptance Taster the order's checklist, which only the issue holds, and its lens", () => {
    const acceptance = promptOf('acceptance', 1);
    assert.match(acceptance, /- \[ \] a test pins it down/);
    assert.match(acceptance, /# Lens: acceptance/);
    // The other Tasters get their own lens, not acceptance's.
    assert.doesNotMatch(promptOf('correctness', 1), /# Lens: acceptance/);
  });

  it("lists the bottle branch's commits, each by its short id and subject, in a Taster's change input", () => {
    const subjects = [
      NIP_SCRIPT.implement?.[1]?.message,
      NIP_SCRIPT.implement?.[0]?.message,
      NIP_SCRIPT.gauge?.[0]?.message,
    ];
    const listed = [...promptOf('correctness', 1).matchAll(/^[0-9a-f]{7} (.+)$/gm)].map(
      ([, subject]) => subject,
    );
    assert.deepEqual(
      listed.filter((subject) => subjects.includes(subject)),
      subjects,
      promptOf('correctness', 1),
    );
  });

  it('opens the pull request on main with the order title and a one-line body that reports no approvals', () => {
    const [pull] = run.api.pulls;
    assert.equal(run.api.pulls.length, 1, JSON.stringify(run.api.pulls));
    assert.equal(pull?.base, 'main');
    assert.equal(pull?.title, NIP_ORDER.title);
    assert.match(pull?.body ?? '', /^Brewed by Foedrum with the recipe pint: \d+ attempts\b.*\.$/m);
    assert.doesNotMatch(pull?.body ?? '', /verdict:|\| Attempt/);
  });
});
