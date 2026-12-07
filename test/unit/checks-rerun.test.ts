// The rerun of failed checks judged not this change's: the effect that asks the
// code host once through the ledger, GitHub's call for it, and what decide refuses. A fake host and a
// fake `fetch`; no test reaches GitHub.

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { checksRerunEffects } from '../../src/engine/checks-rerun.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold } from '../../src/engine/fold.ts';
import { runsOf } from '../../src/engine/pull-request-fix.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { githubChecksRerun } from '../../src/github/checks.ts';
import { createGitHubClient } from '../../src/github/client.ts';
import type { Event } from '../../src/schemas/events.ts';
import { answeredRound, checksRoute, doneWith } from '../helpers/answered-round.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeFetch } from '../helpers/fake-fetch.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import {
  checksFinished,
  checksPending,
  failedCheck,
  firstHead,
  fixPullRequest,
  OPEN,
  openedOnTap,
  passedCheck,
} from '../helpers/open-pull-request.ts';

const rerunEvent: Event = eventBuilders['pull_request.checks_rerun']({
  pullRequest: fixPullRequest,
  head: firstHead,
});
const keyOf = effectKey.encode({ batchId: 'b1', effect: `rerun.${firstHead}` });
const judged = doneWith([{ disposition: 'not-this-changes', why: 'a runner limit' }]);

const asked = (...more: Event[]): Event[] => [
  ...openedOnTap(),
  checksFinished('b1', firstHead),
  ...answeredRound(checksRoute(), judged),
  rerunEvent,
  ...more,
];

const fakeHost = () => {
  const reruns: { repo: string; run: number }[] = [];
  return {
    reruns,
    host: {
      rerunFailedJobs: async (repo: string, run: number) => {
        reruns.push({ repo, run });
      },
    },
  };
};

describe('the effect that runs failed checks again (#1177, ADR 0432)', () => {
  it('is due for the failed runs of the head once the rerun is asked for, and runs each once', async () => {
    const other = {
      ...failedCheck,
      name: 'ci / other',
      url: 'https://github.com/acme/api/actions/runs/9/job/10',
    };
    const twin = {
      ...failedCheck,
      name: 'ci / twin',
      url: 'https://github.com/acme/api/actions/runs/1/job/3',
    };
    const log = [
      ...openedOnTap(),
      checksFinished('b1', firstHead, [failedCheck, other, twin, passedCheck]),
      ...answeredRound(checksRoute(), judged),
      rerunEvent,
    ];
    const { host, reruns } = fakeHost();
    const effects = checksRerunEffects({ host });
    const keys = effects.due(fold(log), 'b1').map((key) => effectKey.encode(key));
    assert.deepStrictEqual(keys, [keyOf]);
    await effects.target.apply(keyOf);
    assert.deepStrictEqual(reruns, [
      { repo: 'acme/api', run: 1 },
      { repo: 'acme/api', run: 9 },
    ]);
    assert.equal(await effects.target.find(keyOf), undefined);
  });

  it('is due for nothing before the rerun is asked for, once the ledger holds it, or once the checks run again', () => {
    const effects = checksRerunEffects({ host: fakeHost().host });
    const before = asked().filter((event) => event !== rerunEvent);
    assert.deepStrictEqual(effects.due(fold(before), 'b1'), []);
    const recorded = eventBuilders['effect.applied']({ key: keyOf, result: [1] });
    assert.deepStrictEqual(effects.due(fold(asked(recorded)), 'b1'), []);
    assert.deepStrictEqual(effects.due(fold(asked(checksPending('b1', firstHead))), 'b1'), []);
  });

  it('is due for nothing when the latest record is no longer the finished one of that head', () => {
    const effects = checksRerunEffects({ host: fakeHost().host });
    const pending = [...asked().slice(0, -1), checksPending('b1', firstHead), rerunEvent];
    assert.deepStrictEqual(effects.due(fold(pending), 'b1'), []);
  });

  it('refuses to apply a key it was not asked about', async () => {
    const effects = checksRerunEffects({ host: fakeHost().host });
    await assert.rejects(effects.target.apply(keyOf), /No rerun/);
  });
});

describe('runsOf (#1177)', () => {
  it('names each Actions run once, and no run for a check with another link or none', () => {
    const at = (url?: string) => ({
      ...failedCheck,
      ...(url === undefined ? { url: undefined } : { url }),
    });
    const checks = [
      at('https://github.com/acme/api/actions/runs/5/job/1'),
      at('https://github.com/acme/api/actions/runs/5/job/2'),
      at('https://github.com/acme/api/actions/runs/6/job/3'),
      at('https://ci.example.com/build/7'),
      at(),
    ];
    assert.deepStrictEqual(runsOf(checks), [5, 6]);
  });
});

describe('githubChecksRerun (#1177)', () => {
  const clientWith = (status: number) => {
    const fake = fakeFetch([{ status, body: status === 201 ? {} : { message: 'Nope' } }]);
    return {
      host: githubChecksRerun(createGitHubClient({ exec: ghOver(fake.fetch).exec })),
      requests: fake.requests,
    };
  };

  it('asks GitHub to run the failed jobs of the run again', async () => {
    const { host, requests } = clientWith(201);
    await host.rerunFailedJobs('acme/api', 5);
    assert.deepStrictEqual(
      requests.map(({ method, url }) => `${method} ${url}`),
      ['POST https://api.github.com/repos/acme/api/actions/runs/5/rerun-failed-jobs'],
    );
  });

  it('throws what GitHub refused, and a run that is no id', async () => {
    await assert.rejects(clientWith(403).host.rerunFailedJobs('acme/api', 5), /403/);
    await assert.rejects(clientWith(201).host.rerunFailedJobs('acme/api', 0), /no run id/);
  });
});

describe('decide on a rerun of checks (#1177)', () => {
  let store: EventStore | undefined;
  afterEach(() => store?.close());
  const recipes = fakeRecipes({
    ale: fakeRecipe({
      steps: ['plan', OPEN],
      actions: { [OPEN]: 'openPullRequest' },
      routes: { [OPEN]: { pull_request: 'plan' } },
      maxRounds: 2,
      pullRequests: [],
    }),
  });
  const logOf = (events: readonly Event[]) => {
    store = openSqliteEventStore(':memory:');
    const opened = store;
    opened.withTransaction((tx) => {
      for (const event of events) tx.append(event);
    });
    return createCommandLog({ store, recipes });
  };
  const command = {
    kind: 'rerun_checks',
    batchId: 'b1',
    pullRequest: fixPullRequest,
    head: firstHead,
  } as const;
  const now = new Date('2026-10-15T12:00:00.000Z');

  it('refuses a rerun of checks no round judged not this change’s, and one already asked for', () => {
    const unjudged = logOf([...openedOnTap(), checksFinished('b1', firstHead)]);
    const refused = unjudged.issue(command, now);
    assert.equal(refused.kind, 'refused');
    assert.match(refused.kind === 'refused' ? refused.reason : '', /judged not this change/);
    store?.close();
    const again = logOf(asked());
    assert.equal(again.issue(command, now).kind, 'refused');
  });

  it('refuses a rerun of a paused batch, and accepts it once it is continued', () => {
    const log = logOf([
      ...openedOnTap(),
      checksFinished('b1', firstHead),
      ...answeredRound(checksRoute(), judged),
      eventBuilders['order.paused']({ by: 'ann' }),
    ]);
    const held = log.issue(command, now);
    assert.equal(held.kind, 'refused');
    assert.match(held.kind === 'refused' ? held.reason : '', /paused/);
    assert.equal(log.issue({ kind: 'continue', by: 'ann', via: 'terminal' }, now).kind, 'accepted');
    assert.equal(log.issue(command, now).kind, 'accepted');
  });
});
