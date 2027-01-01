// What the tests of the Barkeeper's issue commands share: a Brewery with two repositories, a fake
// desk of its issues over the fake GitHub, and the commands as the Barkeeper types them. No process
// starts and nothing reaches the network.

import assert from 'node:assert/strict';
import { type CliContext, type CliResult, runCli } from '../../src/cli/run.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import type { Visibility } from '../../src/engine/sibling-pull-requests.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import type { Event, OrderRef } from '../../src/schemas/events.ts';
import { append, BARKEEPER, eventsOf, grantsOf, type Kind } from './barkeeper.ts';
import { stopRecipes } from './barkeeper-stops.ts';
import { breweryConfig, repositoryConfig } from './brewery-config.ts';
import { storeCliContext } from './cli-context.ts';
import { eventBuilders } from './events.ts';
import { type FakeGitHub, type FakeIssue, fakeGitHub } from './fake-github.ts';
import { fakeRecipe, fakeRecipes } from './fake-recipes.ts';
import { failedCheck, firstHead, fixPullRequest, OPEN, openedOnTap } from './open-pull-request.ts';

export const BREWERY = 'alice/brewery';
export const WEB = 'acme/web';
export const API = 'acme/api';
/** The login gh uses. */
export const LOGIN = 'alice';
/** The reason the Barkeeper gives, which these commands post. */
export const WHY = 'two reports ask for the same dark mode';
/** The label of an original whose work a ticket took over. */
export const GROUPED = 'foedrum:grouped';

export const issuesConfig = BreweryConfig.parse(
  breweryConfig({
    brewery: BREWERY,
    users: [LOGIN],
    repositories: {
      [WEB]: repositoryConfig({ alias: 'web', intake: { labels: ['foedrum:brew'] } }),
      [API]: repositoryConfig({ alias: 'api' }),
    },
  }),
);

/** The issues of the Brewery and its repositories, as gh's login reads and writes them. */
export const issueDesk = (github: FakeGitHub) => {
  const marks = github.marks(LOGIN);
  // As GitHub does: a deleted issue answers 410 Gone.
  const living = (repo: string, number: number): FakeIssue => {
    const found = github.issue(repo, number);
    if (found.state === 'gone') throw new Error(`410 Gone: ${repo}#${number} was deleted`);
    return found;
  };
  return {
    ...marks,
    createLabel: async (_repo: string, _label: string): Promise<void> => {},
    visibility: async (_repo: string): Promise<Visibility> => 'private',
    issueBody: async (repo: string, number: number): Promise<string> =>
      living(repo, number).body ?? '',
    setIssueBody: async (repo: string, number: number, body: string): Promise<void> => {
      living(repo, number).body = body;
    },
    milestone: async (_repo: string, _number: number): Promise<number | undefined> => undefined,
    openIssuesWith: async (repo: string, marker: string) =>
      github
        .opened(repo)
        .filter(({ state, body }) => state === 'open' && body.includes(marker))
        .map(({ number, body }) => ({
          number,
          labels: github.issue(repo, number).labels,
          body,
        })),
  };
};
export type IssueDesk = ReturnType<typeof issueDesk>;

/** A GitHub whose repository `repo` has the open issues `numbers`, each with a text of its own. */
export const githubWith = (repo: string, numbers: readonly number[]): FakeGitHub => {
  const github = fakeGitHub();
  for (const number of numbers) {
    Object.assign(github.issue(repo, number), {
      title: `Report ${number}`,
      body: `Reporter ${number} writes:\n\n> the dark mode of page ${number} is missing`,
      author: 'ann',
    });
  }
  return github;
};

/** A store in memory in which the engineer handed over each of `kinds`. */
export const storeWithRights = (kinds: readonly Kind[]): EventStore => {
  const store = openSqliteEventStore(':memory:');
  append(store, grantsOf(kinds));
  return store;
};

/** A store that holds `events`, by default b1 on tap with acme/api#12, and the rights `kinds`. */
export const onTap = (
  kinds: readonly Kind[] = ['send-back'],
  events: readonly Event[] = openedOnTap(),
): EventStore => {
  const store = storeWithRights(kinds);
  append(store, events);
  return store;
};

/** The stop of `batchId` once a failed check of its pull request is past its rounds. */
export const stuckOnChecks = (
  batchId = 'b1',
  options: Extract<Event, { type: 'batch.stuck' }>['options'] = [
    'retry',
    'skip',
    'recipe',
    'rewind',
    'cancel',
  ],
): Event =>
  eventBuilders['batch.stuck']({
    batchId,
    reason: {
      kind: 'pull_request_failed',
      stepId: OPEN,
      pullRequest: fixPullRequest,
      head: firstHead,
      rounds: 1,
      failed: [{ name: failedCheck.name, conclusion: failedCheck.conclusion }],
      more: 0,
    },
    options,
    at: '2026-10-15T12:00:00.000Z',
  });

/** The latest record of a pull request's requests for changes. */
export const recordedReviews = (store: EventStore) =>
  eventsOf(store)
    .flatMap((event) => (event.type === 'pull_request.reviews_read' ? [event] : []))
    .at(-1);

/** `foedrum <argv> --reason <WHY>` from the Barkeeper. */
export const typed = (
  store: EventStore,
  github: FakeGitHub,
  argv: readonly string[],
  overrides: Partial<CliContext> = {},
): Promise<CliResult> =>
  runCli(
    [...argv, '--reason', WHY],
    storeCliContext(store, stopRecipes, {
      surface: BARKEEPER,
      config: () => issuesConfig,
      claims: () => github.host,
      issueMarks: () => issueDesk(github),
      ...overrides,
    }),
  );

export const succeeds = (result: CliResult): void =>
  assert.equal(result.exitCode, 0, result.stderr);

/** Refused as a command that was read and decided, not as a command line that is wrong. */
export const refused = (result: CliResult, saying: RegExp): void => {
  assert.equal(result.exitCode, 1, `${result.stdout}${result.stderr}`);
  assert.match(result.stderr, saying);
};

/** The comments on `repo#number`, as their texts. */
export const commentsOn = (github: FakeGitHub, repo: string, number: number): string[] =>
  github.issue(repo, number).comments.map(({ body }) => body);

/** Every text posted: each issue opened, with its title, and each comment on `numbers`. */
export const posted = (github: FakeGitHub, repo: string, numbers: readonly number[]): string =>
  [
    ...github
      .opened(repo)
      .flatMap(({ number, title, body }) => [title, body, ...commentsOn(github, repo, number)]),
    ...numbers.flatMap((number) => commentsOn(github, repo, number)),
  ].join('\n');

export const PULL_REQUEST = 'https://github.com/acme/web/pull/31';

/**
 * Takes the batch `batchId` of `order` to on tap with `pullRequest`, and with `alsoOpen` when it is
 * given, and records how `pullRequest` ended; `alsoOpen` stays open.
 */
export const brewed = (
  store: EventStore,
  batchId: string,
  order: OrderRef,
  ended: 'merged' | 'closed',
  { pullRequest = PULL_REQUEST, alsoOpen }: { pullRequest?: string; alsoOpen?: string } = {},
): void => {
  const pullRequests = alsoOpen === undefined ? [pullRequest] : [pullRequest, alsoOpen];
  const recipes = fakeRecipes({ one: fakeRecipe({ steps: ['plan'], pullRequests }) });
  const log = createCommandLog({ store, recipes });
  const issue = (command: Parameters<typeof log.issue>[0]): void => {
    const decision = log.issue(command, new Date('2026-10-16T12:00:00.000Z'));
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  const ref = { batchId, stepId: 'plan', attempt: 1 };
  issue({ kind: 'order', batchId, order });
  issue({ kind: 'route', batchId, recipe: 'one', reason: 'label', source: 'label' });
  issue({ kind: 'record', event: eventBuilders['step.started'](ref) });
  const output = { status: 'done', summary: 'Done', assumptions: [] };
  issue({ kind: 'finish', ...ref, ending: { kind: 'succeeded', output } });
  issue({
    kind: 'record',
    event: eventBuilders['pull_request.ended']({ batchId, pullRequest, state: ended }),
  });
};

/**
 * The recipe `ale` of a batch that `openedOnTap` takes on tap, with `routes` back from its pull
 * request, for at most `maxRounds` rounds.
 */
export const sendBackRecipes = (
  routes: Record<string, Record<string, string>> = { [OPEN]: { pull_request: 'plan' } },
  maxRounds = 3,
) =>
  fakeRecipes({
    ale: fakeRecipe({
      steps: ['plan', OPEN],
      actions: { [OPEN]: 'openPullRequest' },
      routes,
      maxRounds,
      pullRequests: [],
    }),
  });
