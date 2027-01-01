// The setup `foedrum serve`'s tests share: an in-memory store with an order routed to
// the one-step recipe, a fake GitHub, and serve's shell over fake worktrees, with a runner that asks
// for the plan and ends each attempt itself. `serveFixture` registers the hooks in the describe that
// calls it, and its fields hold the current test's state, so a test reads them through the object.
// No process starts.

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach } from 'node:test';
import type { AttemptPlan } from '../../src/brewers/agent.ts';
import type { ServeShell } from '../../src/cli/serve.ts';
import type { ServeSetup } from '../../src/cli/serve-config.ts';
import {
  type AttemptEnd,
  type AttemptStart,
  type BrewerRunner,
  settleAttempt,
} from '../../src/engine/brewer-runner.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { fakeBranchPush } from './fake-branch-push.ts';
import { ghOver } from './fake-gh.ts';
import { type FakeGitHubApi, fakeGitHubApi } from './fake-github-api.ts';
import { fakeLock } from './fake-lock.ts';
import { fakeWorktreeMerge, fakeWorktrees } from './fake-worktrees.ts';
import { unchangedSanitizer } from './order-secrets.ts';
import { workRootSetup } from './serve-brewery.ts';
import { makeTempDir, type TempDir } from './temp-dir.ts';
import { withWorktreeRecords } from './worktree-records.ts';

export const t0 = new Date('2026-10-17T12:00:00.000Z');

export interface ServeFixture {
  dir: TempDir;
  setup: ServeSetup;
  store: EventStore;
  closed: number;
  calls: string[];
  lines: string[];
  /** What the serve log keeps of each of `lines`. */
  logged: string[];
  controller: AbortController;
  lock: ReturnType<typeof fakeLock>;
  plans: AttemptPlan[];
  /** The Brewery's issue 12 with its text, where the status comment goes too. */
  api: FakeGitHubApi;
  // What the shell's pushes pushed, as `<repo> <commit> <branch>`.
  pushes: string[];
  /**
   * Gives the first pull request the commit of the first push as its head, as GitHub does: the fake
   * host learns no head from a push by itself.
   */
  headPushed: () => void;
  // The waits that saw the batch on tap.
  onTapWaits: number;
  shell: (overrides?: Partial<ServeShell> & { fetch?: typeof globalThis.fetch }) => ServeShell;
  /**
   * The shell's runner: each attempt asks for its plan, as the claude runner does before claude
   * starts, then ends as `play` says, or succeeds.
   */
  planningRunner: (
    plan: (start: AttemptStart) => Promise<AttemptPlan>,
    play?: (start: AttemptStart) => Promise<AttemptEnd>,
  ) => BrewerRunner;
  /** The types of the events so far, without effect.applied. */
  types: () => string[];
}

export const serveFixture = (): ServeFixture => {
  const f = {} as ServeFixture;

  beforeEach(() => {
    f.pushes = [];
    f.onTapWaits = 0;
    f.dir = makeTempDir('serve');
    f.setup = workRootSetup(f.dir.path);
    const inner = openSqliteEventStore(':memory:');
    f.closed = 0;
    f.store = {
      ...inner,
      close: () => {
        f.closed++;
      },
    };
    f.calls = [];
    f.lines = [];
    f.logged = [];
    f.controller = new AbortController();
    f.lock = fakeLock('cellar');
    f.plans = [];
    f.api = fakeGitHubApi({
      login: 'ann',
      issues: {
        // Each batch opens its pull request with its order's title.
        'acme/brewery': [12, 13, 14].map((number) => ({
          number,
          labels: [],
          author: 'ann',
          title: 'Add a --json flag',
          body: 'Add a --json flag.',
        })),
      },
    });
    // An order routed to the one-step recipe, as the state branch would have it.
    const log = createCommandLog({ store: f.store, recipes: f.setup.recipes });
    log.issue({ kind: 'order', batchId: '12-1', order: { issue: 12 } }, t0);
    log.issue(
      { kind: 'route', batchId: '12-1', recipe: 'stout', reason: 'label', source: 'label' },
      t0,
    );
  });
  afterEach(() => f.dir.remove());

  f.headPushed = () => {
    const pushed = f.pushes[0]?.split(' ')[1];
    const [pull] = f.api.pulls;
    if (pull !== undefined && pushed !== undefined) pull.sha = pushed;
  };

  /**
   * A runner whose attempts ask for their plan, then end as `play` says or succeed, or fail when
   * it cannot be made.
   */
  f.planningRunner = (plan, play) => {
    const runner: BrewerRunner = {
      start: (start) => ({
        ended: plan(start).then(
          (made): AttemptEnd | Promise<AttemptEnd> => {
            f.plans.push(made);
            // As the claude runner does, before claude starts.
            writeFileSync(made.settingsFile, '{}');
            if (play !== undefined) return play(start);
            const output = { status: 'done', summary: 'Brewed', assumptions: [] };
            return { ending: { kind: 'succeeded', output } };
          },
          // As the real runner ends it: a brief GitHub error ends as one a retry can pass.
          ({ message }: Error) => ({
            ending: settleAttempt(
              {
                exit: { kind: 'unstartable', reason: message },
                outDoc: undefined,
                denials: 0,
                deniedTools: [],
                turns: 0,
              },
              start.limits,
            ),
          }),
        ),
        stop: () => {},
      }),
      progress: () => undefined,
    };
    return runner;
  };

  // GitHub through a fake gh over a fake fetch.
  f.shell = ({
    fetch = f.api.fetch,
    ...overrides
  }: Partial<ServeShell> & { fetch?: typeof globalThis.fetch } = {}): ServeShell => {
    const shell: ServeShell = {
      out: (line, logged = line) => {
        f.lines.push(line);
        f.logged.push(logged);
      },
      signal: f.controller.signal,
      clock: () => t0,
      // Stops serve one tick after the batch went on tap, or after 20 ticks: the openPullRequest
      // action ends it after the drive, and the next tick's drive cleans it.
      wait: async (ms) => {
        f.calls.push(`wait ${ms}`);
        const lane = createCommandLog({ store: f.store, recipes: f.setup.recipes })
          .state()
          .batches.get('12-1')?.lane.kind;
        if (lane === 'on_tap') f.onTapWaits++;
        if (f.onTapWaits > 1 || f.calls.length > 40) f.controller.abort();
      },
      lock: (workRoot, options) => {
        f.calls.push(`lock ${options.owner} ${options.brewery} ${workRoot === f.dir.path}`);
        return f.lock;
      },
      openStore: (path) => {
        f.calls.push(`store ${path === f.setup.store}`);
        return f.store;
      },
      stateBranch: () => ({
        start: async () => {
          f.calls.push('state branch');
          return { decision: 'ready' };
        },
        flush: async () => ({ kind: 'unchanged' }),
      }),
      worktrees: async (repository) => {
        f.calls.push(`worktrees ${repository.repo} ${repository.base}`);
        return fakeWorktrees({ root: join(f.dir.path, 'acme.web', 'attempts') });
      },
      merge: () => fakeWorktreeMerge(),
      push: (repository) =>
        fakeBranchPush({
          push: async (commit, branch) => {
            f.pushes.push(`${repository.repo} ${commit} ${branch}`);
          },
        }),
      runner: (claude, plan) => {
        f.calls.push(`runner ${claude}`);
        return f.planningRunner(plan);
      },
      // No brewer runs to sanitize a claimed issue: the sanitizer finds nothing in any part.
      sanitize: unchangedSanitizer,
      // The stout recipe has no check step.
      exec: () => Promise.reject(new Error('no check step runs here')),
      setup: () => Promise.reject(new Error('no repository setup runs here')),
      gh: ghOver(fetch).exec,
      // A check step looks for the test map: the clone has none. It asks whether a recorded merge
      // is on the line to its tip: it is. A claimed pull request's change starts at the commit its head
      // branched from its base, which is a commit of its own here.
      git: (_cwd, args) =>
        args[0] === 'merge-base' && args[1] !== '--is-ancestor'
          ? Promise.resolve({ code: 0, stdout: `${'b'.repeat(40)}\n`, stderr: '' })
          : args[0] === 'ls-tree' || args[0] === 'merge-base'
            ? Promise.resolve({ code: 0, stdout: '', stderr: '' })
            : Promise.reject(new Error('no red proof or guarded step runs here')),
      ...overrides,
    };
    return withWorktreeRecords(shell, join(f.dir.path, 'clone-git'));
  };

  f.types = () =>
    f.store
      .eventsAfter(0)
      .map(({ event }) => event.type)
      .filter((type) => type !== 'effect.applied');

  return f;
};
