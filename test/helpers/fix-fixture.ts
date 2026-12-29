// The Brewery the tests of `foedrum fix` share: the one of the verdict tests, with a fake fix
// session and a fake push whose answers a test sets. No process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { beforeEach } from 'node:test';
import type { CliContext, CliResult } from '../../src/cli/run.ts';
import { FOEDRUM_DEFAULTS } from '../../src/engine/brewery-files.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { FixRequest, FixResult, FixSession } from '../../src/engine/fix-session.ts';
import type { ScanFinding } from '../../src/schemas/store.ts';
import { fakeBranchPush } from './fake-branch-push.ts';
import { verdictBrewery } from './review-verdict.ts';

export const FIX = '1f'.repeat(20);
export const SECOND_FIX = '2e'.repeat(20);
export const WHAT = 'one sentence in the help text';
export const brewers = ['scrivener-docs', 'nipper', 'gauger', 'finer-fine'];

const PATCH = [
  'diff --git a/README.md b/README.md',
  '--- a/README.md',
  '+++ b/README.md',
  '@@ -1 +1 @@',
  '-Teh flag.',
  '+The flag.',
  '',
].join('\n');
const TEST_MAP = JSON.stringify({
  modules: [
    {
      name: 'app',
      code: ['src/**'],
      tests: { paths: ['test/**'] },
      testReport: { format: 'tap', path: 'report.tap' },
      coverage: 'none',
    },
  ],
});

const done = (commit = FIX): FixResult => ({ kind: 'done', commit, patch: PATCH });

/** Call inside `describe`: it resets what a test set before each test. */
export const fixBrewery = () => {
  const w = verdictBrewery();

  /** What the change touches, the scan's findings, and what the sessions and pushes did. */
  const state = {
    changed: [] as { path: string; lines: number }[],
    findings: [] as ScanFinding[],
    scanned: [] as [string, string][],
    pushed: [] as string[],
    /** What the remote says when it rejects a push; undefined while it takes them. */
    rejected: undefined as string | undefined,
    /** The branch's tip on the remote, when it is not the head GitHub lists. */
    tip: undefined as string | undefined,
    asked: [] as FixRequest[],
    answers: [] as FixResult[],
  };

  beforeEach(() => {
    state.changed = [{ path: 'README.md', lines: 2 }];
    state.findings = [];
    state.scanned = [];
    state.pushed = [];
    state.rejected = undefined;
    state.tip = undefined;
    state.asked = [];
    state.answers = [];
  });

  const fixSession: FixSession = async (request) => {
    state.asked.push(request);
    return state.answers.shift() ?? done(state.asked.length === 1 ? FIX : SECOND_FIX);
  };

  const shell = () => ({
    fixSession,
    push: () =>
      fakeBranchPush({
        push: async (commit: string) => {
          if (state.rejected !== undefined) return { rejected: state.rejected };
          // As the real push: a commit that does not sit on the branch's tip is no fast-forward.
          if ((state.tip ?? w.head()) !== state.asked.at(-1)?.head) {
            return { rejected: 'non-fast-forward' };
          }
          state.pushed.push(commit);
          state.tip = commit;
          return undefined;
        },
        remoteTip: async () => state.tip ?? w.head(),
        secretScan: async (base: string, commit: string) => {
          state.scanned.push([base, commit]);
          return state.findings;
        },
        changedLines: async () => state.changed,
        touchedFiles: async () => state.changed.map(({ path }) => path),
        fileAt: async (_commit: string, path: string) =>
          path === '.foedrum/test-map.jsonc' ? { text: TEST_MAP } : undefined,
      }),
  });
  const serve = (): Promise<void> => w.serve(shell());

  const cli = (argv: string[], overrides: Partial<CliContext> = {}): Promise<CliResult> =>
    w.cli(argv, {
      brewers: () => ({
        brewers: brewers.map((name) => ({
          name,
          path: join(FOEDRUM_DEFAULTS, 'brewers', `${name}.md`),
        })),
        step: () => undefined,
      }),
      ...overrides,
    });
  const ok = (result: CliResult): void => assert.equal(result.exitCode, 0, result.stderr);
  const no = (result: CliResult, why: RegExp): void => {
    assert.notEqual(result.exitCode, 0, result.stdout);
    assert.match(result.stderr, why);
  };

  const order = (brewer = 'scrivener-docs', what = WHAT, overrides: Partial<CliContext> = {}) =>
    cli(['fix', w.target(), brewer, what], overrides);
  const approve = (commit = FIX, overrides: Partial<CliContext> = {}) =>
    cli(['fix', w.target(), '--approve', commit], overrides);
  const refuse = (why: string) => cli(['fix', w.target(), '--refuse', why]);
  const show = async (): Promise<string> => {
    const shown = await cli(['fix', w.target(), '--show']);
    ok(shown);
    return shown.stdout;
  };

  /** Serve has brewed the pull request, and the fix ordered on it has run. */
  const ran = async (brewer = 'scrivener-docs'): Promise<void> => {
    await w.serve();
    ok(await order(brewer));
    await serve();
    assert.equal(state.asked.length, 1, w.f.lines.join('\n'));
  };

  const events = () => w.f.store.eventsAfter(0).map(({ event }) => event);
  const logged = (): string =>
    events()
      .map((event) => JSON.stringify(event))
      .join('\n');
  const folded = () => createCommandLog({ store: w.f.store, recipes: w.f.setup.recipes }).state();

  /** The approval of `commit` is refused, and serve pushes nothing. */
  const staysUnpushed = async (commit = FIX): Promise<void> => {
    const answer = await approve(commit);
    assert.notEqual(answer.exitCode, 0, answer.stdout);
    await serve();
    assert.deepEqual(state.pushed, []);
  };

  return Object.assign(state, {
    w,
    fixSession,
    shell,
    serve,
    cli,
    ok,
    no,
    order,
    approve,
    refuse,
    show,
    ran,
    events,
    logged,
    folded,
    staysUnpushed,
  });
};
