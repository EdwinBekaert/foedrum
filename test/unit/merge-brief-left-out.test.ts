// The merge brief names the test files Brett named that no run used (ADR 0489): the engine says so
// at the end of the step's summary, and the brief's Risk left repeats it for a step with mutants.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { type MergeBriefHost, mergeBriefEffects } from '../../src/engine/merge-brief-post.ts';
import { pullRequestKey, pushKey } from '../../src/engine/pull-request.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { leftOutOf } from '../../src/engine/survivors.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { notCovered } from '../helpers/not-covered.ts';

const url = 'https://github.com/acme/web/pull/12';
const now = new Date('2026-10-26T09:00:00.000Z');
const head = 'a'.repeat(40);
const recipes = fakeRecipes({
  mutated: fakeRecipe({
    steps: ['implement', 'mutants', 'open'],
    actions: { open: 'openPullRequest' },
    pullRequests: [],
  }),
});
const saying = (summary: string): Ending => ({
  kind: 'succeeded',
  output: { status: 'done', summary, assumptions: [] },
});
const left =
  "Test files Brett named that no run used: `test/gone.test.ts` (not in the attempt's commit).";

describe('the test files Brett named that no run used, in the merge brief (ADR 0489)', () => {
  let store: EventStore;
  let log: CommandLog;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
  });
  afterEach(() => store.close());

  const accept = (command: Parameters<CommandLog['issue']>[0]): void => {
    const decision = log.issue(command, now);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  /** The scheduled attempt of `stepId`, started and ended with `ending` and the one mutant not covered. */
  const run = (stepId: string, ending: Ending, withMutant: boolean): void => {
    const attempts = log.state().batches.get('web-7')?.steps.get(stepId)?.attempts;
    const attempt = Math.max(...(attempts?.keys() ?? []));
    const ref = { batchId: 'web-7', stepId, attempt };
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref }),
    });
    const mutants = withMutant
      ? [
          {
            file: 'src/clamp.ts',
            line: 2,
            description: 'drop the check',
            verdict: notCovered,
            durationMs: 0,
          },
        ]
      : [];
    accept({ kind: 'finish', ...ref, ending, mutants });
  };
  /** The brief of a batch whose mutants step ended with `summary`, with or without a mutant. */
  const briefOf = async (summary: string, withMutant: boolean): Promise<string> => {
    accept({ kind: 'order', batchId: 'web-7', order: { issue: 7 } });
    accept({
      kind: 'route',
      batchId: 'web-7',
      recipe: 'mutated',
      reason: 'label',
      source: 'label',
    });
    run('implement', saying('Done'), false);
    run('mutants', saying(summary), withMutant);
    const attempt = 1;
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: 'web-7',
        stepId: 'open',
        attempt,
      }),
    });
    const pushed = { branch: 'foedrum/web-7/acme.web', commit: head, from: 'start' };
    accept({
      kind: 'record',
      event: eventBuilders['effect.applied']({
        key: effectKey.encode(pushKey('web-7', 1)),
        result: pushed,
      }),
    });
    accept({
      kind: 'record',
      event: eventBuilders['effect.applied']({
        key: effectKey.encode(pullRequestKey('web-7')),
        result: url,
      }),
    });
    accept({ kind: 'finish', batchId: 'web-7', stepId: 'open', attempt, ending: saying('Opened') });
    accept({
      kind: 'record',
      event: eventBuilders['pull_request.checks_finished']({
        batchId: 'web-7',
        pullRequest: url,
        head,
        checks: [{ name: 'ci/build', kind: 'check_run', conclusion: 'success' }],
      }),
    });
    const bodies: string[] = [];
    const host: MergeBriefHost = {
      find: async () => undefined,
      create: async (_repo, _number, body) => bodies.push(body),
      title: async () => 'Add a --json flag',
      hidden: async () => 'gone',
      hide: async () => 'gone',
    };
    const effects = mergeBriefEffects({ host, recipes, redProof: () => undefined });
    for (const key of effects.due(log.state(), 'web-7')) {
      await effects.target.apply(effectKey.encode(key));
    }
    const [body] = bodies;
    assert.ok(body, 'a brief was posted');
    return body;
  };

  it("the brief's risk left names the test files Brett named that no run used", async () => {
    const body = await briefOf(`Brett ran. ${left}`, true);
    assert.match(body, /- `mutants`: not covered: src\/clamp\.ts:2: drop the check\n/);
    assert.match(
      body,
      /- `mutants`: Test files Brett named that no run used: .*test\/gone\.test\.ts/,
    );
  });

  it('a step with no mutant says nothing of them, though its summary holds the sentence', async () => {
    const body = await briefOf(`Brett ran. ${left}`, false);
    assert.doesNotMatch(body, /no run used/);
  });

  it('a summary without the sentence adds no line', async () => {
    const body = await briefOf('Brett ran.', true);
    assert.doesNotMatch(body, /no run used/);
  });

  it('reads the sentence from the end of a summary, and none from output that has no summary', () => {
    assert.equal(leftOutOf({ summary: `Brett ran. ${left}` }), left);
    assert.equal(leftOutOf({ summary: 'Brett ran.' }), undefined);
    const engines = 'Test files Brett named that no run used: `test/real.test.ts` (not found).';
    assert.equal(leftOutOf({ summary: `Brett: ${left} Then: ${engines}` }), engines);
    assert.equal(leftOutOf({ summary: 7 }), undefined);
    assert.equal(leftOutOf({}), undefined);
    assert.equal(leftOutOf('a summary'), undefined);
    assert.equal(leftOutOf(null), undefined);
  });
});
