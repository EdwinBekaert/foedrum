// The intake records how the pull requests of a learning batch's write step end, which the batch's
// lane does not hold. A fake tracker and recorded events; no network.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { createIntake, type IntakeNotice, type TargetTracker } from '../../src/engine/intake.ts';
import type { PullRequestState } from '../../src/engine/issue-claims.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { append, eventsOf } from '../helpers/barkeeper.ts';
import { blockersNotRead } from '../helpers/blockers.ts';
import { fakeGitHub } from '../helpers/fake-github.ts';
import { addedByAuthor } from '../helpers/labels-added.ts';
import { learnedBatch, learningRecipes } from '../helpers/learned-batch.ts';
import { endedAs } from '../helpers/pull-request-ledger.ts';

const brewery = 'alice/brewery';
const now = new Date('2026-10-26T12:00:00.000Z');
const web = 'https://github.com/acme/web/pull/3';
const api = 'https://github.com/acme/api/pull/8';
const own = 'https://github.com/alice/brewery/pull/4';

describe('the intake and the pull requests a learning batch opened', () => {
  it('records each one that merged or closed, once, and nothing of one still open', async (t) => {
    const store = openSqliteEventStore(':memory:');
    t.after(() => store.close());
    append(store, learnedBatch('7-1', 7, [web, own, api]));
    const log = createCommandLog({ store, recipes: learningRecipes });
    const answers: Record<string, PullRequestState> = {
      [web]: 'merged',
      [own]: 'open',
      [api]: 'closed',
    };
    const asked: string[] = [];
    const tracker: TargetTracker = {
      issues: async () => [],
      pullRequest: async (url) => {
        asked.push(url);
        return answers[url] ?? assert.fail(`no pull request ${url}`);
      },
      labelsAdded: addedByAuthor(() => []),
      blockers: blockersNotRead,
    };
    const notices: IntakeNotice[] = [];
    const intake = createIntake({
      log,
      brewery,
      tracker,
      claims: fakeGitHub().host,
      claimant: { brewery, login: 'alice' },
      authors: ['alice'],
      repositories: [],
      capacity: 5,
      clock: () => now,
      report: (notice) => notices.push(notice),
    });

    await intake.poll();
    await intake.poll();

    const ended = eventsOf(store).filter(({ type }) => type === 'pull_request.ended');
    assert.deepEqual(
      ended.toSorted((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
      [
        endedAs('7-1', api, 'closed', now.toISOString()),
        endedAs('7-1', web, 'merged', now.toISOString()),
      ].toSorted((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    );
    assert.deepEqual(asked.toSorted(), [api, web, own, own].toSorted());
    assert.deepEqual(
      notices.filter(({ kind }) => kind === 'failed' || kind === 'refused'),
      [],
    );
  });
});
