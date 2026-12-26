// What the tests of serve's own order of a Dependabot bump share: serve's whole loop over
// an in-memory store, fake worktrees and a fake GitHub that lists, reads and labels pull requests,
// and the reads of what a pass did. `dependabotServe` is called in the describe of a test file,
// after `serveFixture`, whose hooks it uses. No process starts and no network is reached.

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runServe } from '../../src/cli/serve.ts';
import { type ServeSetup, serveSetup } from '../../src/cli/serve-config.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import type { Batch } from '../../src/engine/fold.ts';
import { GUEST_BRIEF_QUESTION } from '../../src/engine/guest-brief.ts';
import type { BreweryFile } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import type { Event } from '../../src/schemas/events.ts';
import { DEPENDABOT, WEB_FLOW } from './bump-facts.ts';
import {
  type FakeApiPull,
  type FakeGitHubApi,
  type FakeGitHubApiOptions,
  fakeGitHubApi,
} from './fake-github-api.ts';
import { config, local, serveInputs } from './serve-brewery.ts';
import { type ServeFixture, t0 } from './serve-fixture.ts';

/** The repository the tests order pull requests of. */
export const WEB = 'acme/web';

/** The claim ref of the pull request `number`, as the fake GitHub names it in `refs` and `created`. */
export const CLAIM_REF = (number: number): string => `${WEB} refs/foedrum/claims/issues/${number}`;

/** A head a pull request moves to: a full sha no pull request the fake opens has. */
export const MOVED = 'c3'.repeat(20);

/** The most turns of serve's loop a test lets pass before it gives up on what it waits for. */
const MOST_WAITS = 500;

/** What a test changes of a run of serve. */
export interface Run {
  /** Over the repository's entry in foedrum.jsonc, which has an alias and an intake. */
  web?: Record<string, unknown>;
  /** Over the intake's settings. */
  intake?: Partial<ServeSetup['intake']>;
  /** Runs once the store is made and before serve starts: orders a person made. */
  before?: (store: EventStore) => void;
  /** Runs at every turn of the loop, before `until` is asked. */
  each?: () => void;
  /** Serve stops at the first turn this holds. */
  until: () => boolean;
  /** Archive folders to make in the state worktree, as `<date>/<batch>`. */
  archived?: string[];
  /** How many milliseconds of the clock each turn of the loop lasts; by default five seconds. */
  tickMs?: number;
  /** The guest-tasting recipe's `laterRoundAfter`, set in a recipe of the Brewery's own. */
  laterRoundAfter?: string;
  /** More of foedrum.jsonc's top-level settings. */
  fields?: Record<string, unknown>;
  /** More recipes of the Brewery's own. */
  recipes?: readonly BreweryFile[];
}

export const dependabotServe = (f: ServeFixture) => {
  const { shell } = f;

  // The recipe, brewers and lenses Foedrum ships, which the serve helpers' own Brewery lacks.
  const { defaults } = readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));

  /** The guest-tasting recipe the Brewery ships, with `laterRoundAfter` set to `after`. */
  const guestRecipeAfter = (after: string) => {
    const shipped = defaults?.recipes?.find(({ path }) => path.endsWith('/guest-tasting.jsonc'));
    const text = shipped !== undefined && 'text' in shipped ? shipped.text : undefined;
    if (text === undefined || !text.includes('"guest": true,')) {
      return assert.fail('the shipped guest-tasting recipe is not readable');
    }
    return {
      path: 'recipes/guest-tasting.jsonc',
      text: text.replace('"guest": true,', `"guest": true,\n  "laterRoundAfter": "${after}",`),
    };
  };

  const webSetup = ({ web, intake, laterRoundAfter, fields, recipes = [] }: Run): ServeSetup => {
    const files = serveInputs().files;
    const result = serveSetup(
      serveInputs({
        files: {
          ...files,
          config: config(fields, { alias: 'web', intake: { labels: ['foedrum'] }, ...web }),
          local: local({ workRoot: f.dir.path }),
          brewery: {
            ...files.brewery,
            ...(defaults === undefined ? {} : { defaults }),
            recipes: [
              ...files.brewery.recipes,
              ...recipes,
              ...(laterRoundAfter === undefined ? [] : [guestRecipeAfter(laterRoundAfter)]),
            ],
          },
        },
      }),
    );
    if (result.kind !== 'ready') return assert.fail(result.problems.join('\n'));
    // A pass at every turn of the loop.
    return {
      ...result.setup,
      sandbox: true,
      intake: { ...result.setup.intake, pollEveryMs: 0, ...intake },
    };
  };

  // The clock of the run in flight, in milliseconds: serve's turns move it.
  let now = t0.getTime();
  /** The clock of the run in flight, as serve reads it. */
  const clock = (): Date => new Date(now);

  const state = () => createCommandLog({ store: f.store, recipes: f.setup.recipes }).state();
  /** The batches of the pull request `number` of acme/web, in the order they were ordered. */
  const batchesOf = (number: number): Batch[] =>
    [...state().batches.values()].filter(({ repo, issue }) => repo === WEB && issue === number);
  /** The ids of those batches. */
  const idsOf = (number: number): string[] => batchesOf(number).map(({ id }) => id);
  const batchOf = (id: string): Batch | undefined => state().batches.get(id);
  const events = () => f.store.eventsAfter(0).map(({ event }) => event);
  const stuckAt = (id: string, reason: string): boolean => {
    const lane = batchOf(id)?.lane;
    return lane?.kind === 'stuck' && lane.reason.kind === reason;
  };
  /** Whether the batch `id` is stopped at its brief, which a person answers `post` or `stop`. */
  const atBrief = (id: string): boolean => stuckAt(id, 'guest_brief');
  /** Who cancelled the batch `id`, or undefined when no cancel of it is recorded. */
  const cancelledBy = (id: string): string | undefined => {
    const cancelled = events().find(
      (event) => event.type === 'batch.cancelled' && event.batchId === id,
    );
    return cancelled?.type === 'batch.cancelled' ? cancelled.by : undefined;
  };

  /** One commit of a pull request as GitHub lists it: Dependabot's, committed by `committer`. */
  const commit = (committer: string, more: Record<string, unknown> = {}) => ({
    sha: 'a'.repeat(40),
    author: { login: DEPENDABOT },
    committer: { login: committer },
    commit: { verification: { verified: true } },
    ...more,
  });
  const bumpCommits = (): unknown[] => [commit(WEB_FLOW)];
  const bumpFiles = (): unknown[] => [
    { filename: 'package.json', additions: 3, deletions: 1 },
    { filename: 'package-lock.json', additions: 40, deletions: 30 },
  ];

  /** The fake GitHub with no issue and no pull request of acme/web yet. */
  const fresh = (instead?: FakeGitHubApiOptions['instead']) =>
    fakeGitHubApi({
      login: 'ann',
      issues: { 'acme/brewery': [], [WEB]: [] },
      ...(instead === undefined ? {} : { instead }),
    });
  /**
   * Opens the pull request `number` of acme/web: by default a bump Dependabot made, which GitHub
   * proves. `more` changes what GitHub says of it.
   */
  const open = (
    github: FakeGitHubApi,
    number: number,
    more: Partial<FakeApiPull> = {},
  ): FakeApiPull => {
    const pull: FakeApiPull = {
      repo: WEB,
      number,
      author: DEPENDABOT,
      head: `dependabot/npm_and_yarn/left-pad-${number}`,
      base: 'main',
      title: 'Bump left-pad',
      body: 'Bumps left-pad.',
      commits: bumpCommits(),
      files: bumpFiles(),
      ...more,
    };
    github.pulls.push(pull);
    return pull;
  };
  /** The head the fake gives the pull request `number` unless a test moved it. */
  const headOfPull = (github: FakeGitHubApi, number: number): string => {
    const found = github.pulls.find((pull) => pull.number === number);
    return found?.sha ?? `e${number.toString(16).padStart(39, '0')}`;
  };
  /** How many passes the intake began: each lists the issues of acme/web once. */
  const passes = (github: FakeGitHubApi): number =>
    github.requests.filter((request) => request.startsWith(`GET /repos/${WEB}/issues?`)).length;

  /**
   * Serves acme/web over `github` with checks that all pass, until `run.until` holds, and returns
   * what the checks ran. A turn of the loop lasts a few milliseconds and five seconds of the clock.
   */
  const serve = async (github: FakeGitHubApi, run: Run) => {
    const empty = openSqliteEventStore(':memory:');
    const store: EventStore = { ...empty, close: () => {} };
    f.store = store;
    f.setup = webSetup(run);
    for (const folder of run.archived ?? []) {
      mkdirSync(join(f.setup.stateWorktree, 'archive', folder), { recursive: true });
    }
    run.before?.(store);
    const ran: string[] = [];
    const exec: ExecProcess = async (file) => {
      ran.push(file);
      return { exitCode: 0, stdout: 'ok 1\n', stderr: '', output: 'ok 1\n' };
    };
    let waits = 0;
    now = t0.getTime();
    const code = await runServe(
      f.setup,
      shell({
        fetch: github.fetch,
        exec,
        clock: () => new Date(now),
        wait: async () => {
          waits++;
          f.calls.push('wait');
          run.each?.();
          now += run.tickMs ?? 5000;
          await new Promise((resolve) => setTimeout(resolve, 1));
          if (run.until() || waits > MOST_WAITS) f.controller.abort();
        },
      }),
    );
    assert.equal(code, 0);
    assert.ok(run.until(), `what the test waited for did not come:\n${f.lines.join('\n')}`);
    return { ran };
  };

  /** Holds once `count` passes of the intake began after `condition` first held. */
  const settledAfter = (
    github: FakeGitHubApi,
    condition: () => boolean,
    count = 3,
  ): (() => boolean) => {
    let from: number | undefined;
    return () => {
      if (from === undefined && condition()) from = passes(github);
      return from !== undefined && passes(github) >= from + count;
    };
  };
  /** Holds once `count` passes of the intake began after it was first asked. */
  const morePasses = (github: FakeGitHubApi, count: number): (() => boolean) =>
    settledAfter(github, () => true, count);

  /** A person's answer to the brief of the batch `id`: `post` or `stop`. */
  const answer = (id: string, text: string): void => {
    const decision = createCommandLog({ store: f.store, recipes: f.setup.recipes }).issue(
      {
        kind: 'answer',
        batchId: id,
        by: 'ann',
        via: 'terminal',
        answers: [{ q: GUEST_BRIEF_QUESTION, answer: text }],
      },
      t0,
    );
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  /** A person cancels the batch `id`, as `foedrum cancel` does. */
  const cancel = (id: string): void => {
    const decision = createCommandLog({ store: f.store, recipes: f.setup.recipes }).issue(
      { kind: 'cancel', batchId: id, by: 'ann', via: 'terminal' },
      t0,
    );
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  /** Appends `events` to `store` as they stand: what a Brewery's earlier runs left in it. */
  const seed = (store: EventStore, events: readonly Event[]): void => {
    store.withTransaction((tx) => {
      for (const event of events) tx.append(event);
    });
  };
  /** The comments on the pull request `number` of acme/web. */
  const commentsOn = (github: FakeGitHubApi, number: number) =>
    github.comments.get(`${WEB}#${number}`) ?? [];

  // The check runner reads the real platform, and on native Windows nothing sandboxes the head.
  const sandboxed =
    process.platform === 'win32' && 'the head runs only where an OS sandbox holds it';

  return {
    answer,
    atBrief,
    batchesOf,
    batchOf,
    cancel,
    cancelledBy,
    clock,
    commentsOn,
    commit,
    events,
    fresh,
    headOfPull,
    idsOf,
    morePasses,
    open,
    passes,
    sandboxed,
    seed,
    serve,
    settledAfter,
    stuckAt,
  };
};
