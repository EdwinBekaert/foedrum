// The Brewery the tests of the verdict and of the review session share: serve brews batch 12-1 into
// a pull request of acme/web on a fake GitHub, whose head and checks a test moves, `foedrum ready`
// and `foedrum review` run on the same store, and a fake review session answers with a record over
// a stream captured from claude. No process starts.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach } from 'node:test';
import { type CliContext, type CliResult, runCli } from '../../src/cli/run.ts';
import { runServe, type ServeShell } from '../../src/cli/serve.ts';
import { type ServeSetup, serveSetup } from '../../src/cli/serve-config.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type {
  ReviewRecord,
  ReviewRequest,
  ReviewResult,
  ReviewSession,
} from '../../src/engine/review-session.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import { stateWorktreePath } from '../../src/workspace/attempt-worktrees.ts';
import { append, BARKEEPER } from './barkeeper.ts';
import { storeCliContext } from './cli-context.ts';
import { eventBuilders } from './events.ts';
import { fakeBranchPush } from './fake-branch-push.ts';
import { fakeGitHubApi } from './fake-github-api.ts';
import { fakeLock } from './fake-lock.ts';
import { fakeRecipes } from './fake-recipes.ts';
import { config, local, recipe, serveInputs } from './serve-brewery.ts';
import { serveFixture, t0 } from './serve-fixture.ts';

export type Checks = 'passed' | 'pending' | 'failed';

/** A head no push of the batch made, which looks like a commit id and not like a repeated letter. */
export const handHead = Array.from({ length: 40 }, (_, at) => ((at * 7) % 16).toString(16)).join(
  '',
);

/** foedrum.jsonc of the Brewery, its repository known as `web`, with `fields` over it. */
export const webConfig = (fields: Record<string, unknown> = {}): string =>
  config(fields, { alias: 'web' });

/**
 * The setup serve reads from `webConfig(fields)`, with `models` as its models.jsonc when given;
 * fails when it refuses them.
 */
export const webSetup = (
  workRoot: string,
  fields: Record<string, unknown> = {},
  models?: string,
): ServeSetup => {
  const files = serveInputs().files;
  const result = serveSetup(
    serveInputs({
      files: {
        ...files,
        config: webConfig(fields),
        local: local({ workRoot }),
        ...(models === undefined ? {} : { models }),
      },
    }),
  );
  if (result.kind !== 'ready') return assert.fail(`serve refused: ${result.problems.join('; ')}`);
  return { ...result.setup, workRoot, stateWorktree: stateWorktreePath(workRoot) };
};

/** `webSetup` whose stout takes a note or a review back to its brew step. */
export const wayBackSetup = (workRoot: string): ServeSetup => {
  const stout = JSON.parse(recipe) as { steps: Record<string, unknown>[] };
  stout.steps[1] = { action: 'openPullRequest', onPullRequestFail: { goto: 'brew', maxRounds: 2 } };
  const { files } = serveInputs();
  const made = serveSetup(
    serveInputs({
      files: {
        ...files,
        config: webConfig(),
        local: local({ workRoot }),
        brewery: {
          ...files.brewery,
          recipes: [{ path: 'recipes/stout.jsonc', text: JSON.stringify(stout) }],
        },
      },
    }),
  );
  if (made.kind !== 'ready') return assert.fail(made.problems.join('; '));
  return { ...made.setup, workRoot, stateWorktree: stateWorktreePath(workRoot) };
};

/** foedrum.jsonc as the CLI reads it; fails when the schema refuses it. */
export const webCliConfig = (fields: Record<string, unknown> = {}): BreweryConfig => {
  const read = BreweryConfig.safeParse(JSON.parse(webConfig(fields)));
  if (!read.success) return assert.fail(read.error.message);
  return read.data;
};

/** `text` without its code fences and code spans, where GitHub acts on nothing. */
export const outsideCode = (text: string): string =>
  text.replace(/```[\s\S]*?```/g, '').replace(/(`+)[\s\S]*?\1/g, '');

export interface Ready {
  head?: string;
  reviewed?: string;
  leftOut?: string;
  as?: string;
  surface?: CliContext['surface'];
  overrides?: Partial<CliContext>;
}

export const verdictBrewery = () => {
  const f = serveFixture();
  let now = t0.getTime();
  let moved: string | undefined;
  let remote: string | undefined;
  let baseTip = 'b'.repeat(40);
  /** Who can read each repository; the fake GitHub reads it at each request. */
  const visibilities: Record<string, 'private' | 'public'> = {};

  /** What the test changes: the checks GitHub lists, and the foedrum.jsonc fields the CLI reads. */
  const state: { checks: Checks; fields: Record<string, unknown> } = {
    checks: 'passed',
    fields: {},
  };
  const clock = (): Date => new Date(now);
  const numberOf = (at = 0): number =>
    f.api.pulls[at]?.number ?? assert.fail(`no pull request ${at}`);
  const targetOf = (at = 0): string => `web#${numberOf(at)}`;
  const headOf = (at = 0): string =>
    f.api.pulls[at]?.sha ?? assert.fail(`pull request ${at} has no head`);
  const commentsOf = (at = 0): string[] =>
    (f.api.comments.get(`acme/web#${numberOf(at)}`) ?? []).map(({ body }) => body);
  const cli = (argv: string[], overrides: Partial<CliContext> = {}): Promise<CliResult> =>
    runCli(
      argv,
      storeCliContext(f.store, fakeRecipes({}), {
        recipes: () => f.setup.recipes,
        config: () => webCliConfig(state.fields),
        now: clock,
        ...overrides,
      }),
    );

  const conclusionsOf = (checks: Checks) => ({
    runs: [
      checks === 'pending'
        ? { name: 'ci', status: 'in_progress' as const }
        : { name: 'ci', conclusion: checks === 'passed' ? 'success' : 'failure' },
    ],
  });
  // GitHub learns a head from a push; the fake host learns none by itself.
  const sync = (): void => {
    f.api.pulls.forEach((pull, at) => {
      const pushed = f.pushes.find((each) => each.endsWith(` ${pull.head}`))?.split(' ')[1];
      const head = at === 0 && moved !== undefined ? moved : pushed;
      if (head === undefined) return;
      pull.sha = head;
      pull.checks = { [head]: conclusionsOf(state.checks) };
    });
  };

  const w = {
    f,
    /** The checks on the head of every pull request, as GitHub lists them at the next wait. */
    set checks(checks: Checks) {
      state.checks = checks;
    },
    /** The fields of foedrum.jsonc the CLI reads over the Brewery's. */
    set fields(fields: Record<string, unknown>) {
      state.fields = fields;
    },

    number: numberOf,
    target: targetOf,
    head: headOf,
    draft: (at = 0): boolean => f.api.pulls[at]?.draft === true,
    /** The comments on a pull request. */
    comments: commentsOf,
    /** The comments on the order's issue, the status comment among them. */
    status: (): string =>
      (f.api.comments.get('acme/brewery#12') ?? []).map(({ body }) => body).join('\n'),
    labels: (): string[] => f.api.issue('acme/brewery', 12)?.labels ?? [],
    /** The comments of a pull request that say `name` found it ready. */
    verdicts: (name = 'Barkeeper', at = 0): string[] =>
      commentsOf(at).filter((body) => body.includes(`${name}: ready to merge`)),
    events: (): number => f.store.eventsAfter(0).length,

    /** Someone else's commit becomes the head of the pull request on GitHub. */
    pushByHand: (head = handHead): void => {
      moved = head;
      remote = head;
      sync();
    },
    /** main gets a commit, so the next pass checks each open pull request against it. */
    moveBase: (): void => {
      baseTip = 'f'.repeat(40);
    },
    /** Makes the repository `repo` public or private. */
    visibility: (repo: string, visibility: 'private' | 'public'): void => {
      visibilities[repo] = visibility;
    },
    /**
     * The batch pushes a new head, as after a fix round. With `mergingMain`, that head is the merge
     * of main the ledger records for an attempt.
     */
    pushAgain: (head: string, { mergingMain = false } = {}): void => {
      const batchId = '12-1';
      const first = f.store
        .eventsAfter(0)
        .map(({ event }) => event)
        .find(
          (event) =>
            event.type === 'effect.applied' && event.key === JSON.stringify([batchId, 'push']),
        );
      assert.ok(first?.type === 'effect.applied', 'no push to follow');
      if (mergingMain) {
        append(f.store, [
          eventBuilders['effect.applied']({
            key: JSON.stringify([batchId, 'brew', 1, 'merge_base']),
            result: { base: 'f'.repeat(40), merged: head },
          }),
        ]);
      }
      append(f.store, [
        eventBuilders['effect.applied']({
          key: JSON.stringify([batchId, 'push.2']),
          result: { ...(first.result as Record<string, string>), commit: head },
        }),
      ]);
      moved = head;
      remote = head;
      sync();
    },
    now: clock,
    /**
     * Routes another order to stout, which serve then brews into its own pull request: of the
     * Brewery, or with `claimed` an issue of acme/web.
     */
    order: (issue: number, claimed = false): void => {
      const log = createCommandLog({ store: f.store, recipes: f.setup.recipes });
      const batchId = claimed ? `web-${issue}` : `${issue}-1`;
      const order = { issue, ...(claimed ? { repo: 'acme/web' } : {}) };
      log.issue({ kind: 'order', batchId, order }, clock());
      const routed = log.issue(
        { kind: 'route', batchId, recipe: 'stout', reason: 'label', source: 'label' },
        clock(),
      );
      assert.equal(routed.kind, 'accepted', JSON.stringify(routed));
    },

    /**
     * One run of serve for five minutes of its clock. With `base`, it also checks each open pull
     * request against main, as serve does wherever git can merge-tree.
     */
    serve: async (
      overrides: Partial<ServeShell> = {},
      { base = false, each }: { base?: boolean; each?: () => Promise<void> } = {},
    ): Promise<void> => {
      f.controller = new AbortController();
      f.lock = fakeLock('cellar');
      const end = now + 300_000;
      const shell = f.shell({
        clock: () => new Date(now),
        wait: async () => {
          now += 10_000;
          sync();
          await each?.();
          // Lets what runs beside the ticks go on, as the real wait does.
          await new Promise<void>((resolve) => setImmediate(resolve));
          if (now >= end) f.controller.abort();
        },
        ...(base
          ? {
              mergeTree: () => async () => ({ kind: 'clean' as const }),
              push: (repository) =>
                fakeBranchPush({
                  push: async (commit, branch) => {
                    remote = commit;
                    f.pushes.push(`${repository.repo} ${commit} ${branch}`);
                  },
                  remoteTip: async () => remote,
                  baseTip: async () => baseTip,
                }),
            }
          : {}),
        ...overrides,
      });
      assert.equal(await runServe(f.setup, shell), 0, f.lines.join('\n'));
    },

    cli,
    /** `foedrum ready`, by default the Barkeeper's on the present head of the first pull request. */
    ready: ({
      head = headOf(),
      reviewed = 'all of it',
      leftOut,
      as,
      surface = BARKEEPER,
      overrides = {},
    }: Ready = {}): Promise<CliResult> =>
      cli(
        [
          'ready',
          targetOf(),
          '--head',
          head,
          '--reviewed',
          reviewed,
          ...(leftOut === undefined ? [] : ['--left-out', leftOut]),
          ...(as === undefined ? [] : ['--as', as]),
        ],
        { surface, ...overrides },
      ),
    /** `foedrum review` of the pull request `at`, which must be accepted. */
    review: async (files: readonly string[] = [], at = 0): Promise<void> => {
      const named = files.length === 0 ? [] : ['--files', ...files];
      const asked = await cli(['review', targetOf(at), ...named]);
      assert.equal(asked.exitCode, 0, asked.stderr);
    },
    /** What `foedrum review --show` prints of the pull request `at`. */
    show: async (at = 0): Promise<string> => {
      const shown = await cli(['review', targetOf(at), '--show']);
      assert.equal(shown.exitCode, 0, shown.stderr);
      return shown.stdout;
    },
    /** Serve brews the pull request; then each of `results` is asked for and run, in turn. */
    reviewedWith: async (...results: ReviewResult[]): Promise<void> => {
      await w.serve();
      for (const result of results) {
        await w.review();
        await w.serve({ reviewSession: async () => result });
      }
    },
    /** The message of the Barkeeper's verdict on the present head, given now. */
    verdictMessage: async (): Promise<string> => {
      const given = await w.ready();
      assert.equal(given.exitCode, 0, given.stderr);
      await w.serve();
      const posted = w.verdicts().at(-1);
      assert.ok(posted, `${commentsOf().join('\n')}\n${f.lines.join('\n')}`);
      return posted;
    },
  };

  beforeEach(() => {
    now = t0.getTime();
    moved = undefined;
    remote = undefined;
    baseTip = 'b'.repeat(40);
    state.checks = 'passed';
    state.fields = {};
    Object.assign(visibilities, { 'acme/brewery': 'private', 'acme/web': 'public' });
    f.setup = webSetup(f.dir.path);
    f.api = fakeGitHubApi({
      login: 'ann',
      issues: {
        'acme/brewery': [12, 13, 14].map((number) => ({
          number,
          labels: [],
          author: 'ann',
          title: 'Add a --json flag',
          body: 'Add a --json flag.',
        })),
        'acme/web': [],
      },
      visibilities,
    });
  });

  return w;
};

/** The stream of a review session, captured from claude by hand, with placeholders for commits. */
export const reviewStream = readFileSync(
  join(import.meta.dirname, '..', 'fixtures', 'claude-stream', 'review.jsonl'),
  'utf8',
);

export const reviewRecord = (fields: Partial<ReviewRecord> = {}): ReviewRecord => ({
  items: [],
  files: [],
  runs: [],
  problems: [],
  notDone: [],
  rules: [],
  ...fields,
});

/** One problem of a record: a case that was read, not run, with `fields` over it. */
export const reviewProblem = (fields: Record<string, unknown> = {}) => ({
  number: 1,
  path: 'src/price.js',
  line: 8,
  what: 'an order of exactly 100 euro pays full price',
  evidence: 'return sum > 100 ? sum * 0.9 : sum;',
  confidence: 0.9,
  checked: 'read' as const,
  ...fields,
});

/** The lines of what `--show` prints of the problem whose lines hold `evidence`, and its number. */
export const problemShown = (shown: string, evidence: string): { number: number; text: string } => {
  const lines = shown.split('\n');
  const at = lines.findIndex((line) => line.includes(evidence) && /Problem \d+/.test(line));
  const number = Number(/Problem (\d+)/.exec(lines[at] ?? '')?.[1]);
  assert.ok(number > 0, `no problem with ${evidence} in:\n${shown}`);
  const rest = lines.slice(at + 1);
  const end = rest.findIndex((line) => line.trim() === '' || /^- Problem \d+/.test(line));
  return { number, text: [lines[at], ...rest.slice(0, end < 0 ? undefined : end)].join('\n') };
};

/** The tagged blocks of data of a prompt. */
export const BLOCK = /<(untrusted-input-[0-9a-f]{32})\b[^>]*>([\s\S]*?)<\/\1>/g;
/** What the blocks of `prompt` hold. */
export const dataOf = (prompt: string): string =>
  [...prompt.matchAll(BLOCK)].map((found) => found[2]).join('\n');
/** What `prompt` says outside its blocks. */
export const outsideOf = (prompt: string): string => prompt.replace(BLOCK, '');

/** A record that says each of `paths` was read. */
export const readFiles = (...paths: string[]): ReviewRecord =>
  reviewRecord({ files: paths.map((path) => ({ path, read: true })) });

/** A session that ended with `record` over a pull request that changed `changed`. */
export const reviewDone = (
  record: ReviewRecord = readFiles('src/price.js', 'src/receipt.js'),
  changed: readonly string[] = ['src/price.js', 'src/receipt.js'],
  stream: string = reviewStream,
): ReviewResult => ({ kind: 'done', changed, record, stream });

/** A review session that answers each request with `answer`, and keeps what it was asked. */
export const fakeReviews = (
  answer: (request: ReviewRequest) => Promise<ReviewResult> = async () => reviewDone(),
) => {
  const asked: ReviewRequest[] = [];
  const reviewSession: ReviewSession = (request) => {
    asked.push(request);
    return answer(request);
  };
  return { asked, reviewSession };
};

/** A review session that runs until the test ends it with `end`, or serve stops. */
export const heldReviews = () => {
  const asked: ReviewRequest[] = [];
  const running: ((result: ReviewResult) => void)[] = [];
  const reviewSession: ReviewSession = (request, signal) => {
    asked.push(request);
    return new Promise((resolve) => {
      running.push(resolve);
      signal.addEventListener('abort', () => resolve({ kind: 'failed', reason: 'serve stopped' }), {
        once: true,
      });
    });
  };
  return {
    asked,
    reviewSession,
    end: (at: number, result: ReviewResult = reviewDone()): void => {
      const resolve = running[at] ?? assert.fail(`no review ${at} runs`);
      resolve(result);
    },
  };
};
