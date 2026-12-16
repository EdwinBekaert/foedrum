// The intake and the evaluation issue of a mixed change (ADR 1896): once `evaluateText` has ranked
// the issue it opened, the intake's own queue claims it before any older waiting issue, and an
// original that GitHub lists as blocked by it is held by the intake until it is closed. The real
// command log and intake over a fake tracker and a fake GitHub, no network.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import { evaluateText } from '../../src/engine/evaluate-text.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { createIntake, type IntakeOptions, type TargetTracker } from '../../src/engine/intake.ts';
import type { Blocker, Claimant, TargetIssue } from '../../src/engine/issue-claims.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { fakeIssues } from '../helpers/fake-evaluation-issues.ts';
import { type FakeGitHub, fakeGitHub } from '../helpers/fake-github.ts';
import { createdOf } from '../helpers/fake-github-api.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { addedByAuthor } from '../helpers/labels-added.ts';
import { ACCEPTANCE, CORRECTNESS } from '../helpers/text-comparison.ts';

const brewery = 'alice/brewery';
const web = 'acme/web';
const now = new Date('2026-12-15T09:00:00.000Z');
const alice: Claimant = { brewery, login: 'alice' };
const recipes = fakeRecipes({
  half: fakeRecipe({ steps: ['plan'] }),
  'split-batch': fakeRecipe({ steps: ['plan'] }),
});

/** An open issue of a repository, labelled as the intake's filter asks; older the lower its number. */
const issue = (number: number, fields: Partial<TargetIssue> = {}): TargetIssue => ({
  number,
  state: 'open',
  pullRequest: false,
  labels: ['foedrum'],
  milestone: undefined,
  assignees: [],
  author: 'alice',
  created: createdOf(number),
  blockedBy: 0,
  ...fields,
});
/** A Brewery issue with the label of the recipe `recipe`, which the intake orders. */
const labelled = (number: number, recipe: string, fields: Partial<TargetIssue> = {}): TargetIssue =>
  issue(number, { labels: [`recipe:${recipe}`], ...fields });

describe('the intake and the evaluation issue of a mixed change', () => {
  let store: EventStore;
  let log: CommandLog;
  let github: FakeGitHub;
  let listed: Record<string, TargetIssue[]>;
  let links: Record<string, Blocker[]>;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
    github = fakeGitHub();
    listed = { [brewery]: [], [web]: [] };
    links = {};
  });
  afterEach(() => store.close());

  const tracker = (): TargetTracker => ({
    issues: async (repo) => listed[repo] ?? [],
    pullRequest: async () => 'open',
    labelsAdded: addedByAuthor((repo) => listed[repo]),
    blockers: async (repo, number) => links[`${repo}#${number}`] ?? [],
  });
  const intake = (options: Partial<IntakeOptions> = {}) =>
    createIntake({
      log,
      brewery,
      tracker: tracker(),
      claims: github.host,
      claimant: alice,
      authors: ['alice'],
      repositories: [{ repo: web, alias: 'web', filter: { labels: ['foedrum'] } }],
      capacity: 1,
      clock: () => now,
      report: () => {},
      ...options,
    });
  const lanes = () => [...log.state().batches.values()].map(({ id, lane }) => `${id} ${lane.kind}`);

  /** What Foedrum does for `evaluate`: opens issue 31, ranks it, and with `wait` blocks the original. */
  const evaluate = async (wait: boolean) => {
    const fake = fakeIssues();
    await evaluateText(
      { issues: fake.issues, restore: async () => {}, log, now: () => now },
      {
        original: 12,
        marker: '<!-- foedrum:effect evaluate-12-1 -->',
        changes: [
          { path: CORRECTNESS, old: 'a', new: 'b' },
          { path: ACCEPTANCE, old: 'c', new: 'd' },
        ],
        wait,
      },
    );
  };

  it('orders the older waiting issue first when nothing was ranked (regression test)', async () => {
    listed[brewery] = [labelled(30, 'half'), labelled(31, 'split-batch')];
    await intake().poll();
    assert.deepStrictEqual(lanes(), ['30-1 brewing']);
  });

  it('orders the evaluation issue before an older waiting Brewery issue', async () => {
    listed[brewery] = [labelled(30, 'half'), labelled(31, 'split-batch')];
    await evaluate(false);
    await intake().poll();
    assert.deepStrictEqual(lanes(), ['31-1 brewing']);
  });

  it('claims the evaluation issue before an older waiting issue of a target repository', async () => {
    listed[web] = [issue(7)];
    listed[brewery] = [labelled(31, 'split-batch', { created: createdOf(40) })];
    await evaluate(false);
    await intake().poll();
    assert.deepStrictEqual(lanes(), ['31-1 brewing']);
  });

  it('holds the original while GitHub lists it as blocked by the open evaluation issue, and orders it once that closed', async () => {
    listed[brewery] = [
      labelled(12, 'half', { blockedBy: 1 }),
      labelled(31, 'split-batch', { created: createdOf(40) }),
    ];
    links[`${brewery}#12`] = [{ repo: brewery, number: 31, state: 'open' }];
    const pass = intake({ capacity: 2 });
    await pass.poll();
    // The evaluation issue goes on; the original it blocks stays in the queue, unordered.
    assert.deepStrictEqual(lanes(), ['31-1 brewing']);
    // The split-batch pull request merged and its issue closed: GitHub counts the block no more.
    listed[brewery] = [labelled(12, 'half')];
    links[`${brewery}#12`] = [{ repo: brewery, number: 31, state: 'closed' }];
    await pass.poll();
    assert.deepStrictEqual(lanes(), ['31-1 brewing', '12-1 brewing']);
  });
});
