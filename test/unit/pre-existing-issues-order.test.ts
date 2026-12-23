// The first line of a pre-existing finding's issue names the Brewery issue the batch was ordered
// by, when it has one: a claimed target issue has none until the ledger records the one it opened.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { orderEffects } from '../../src/engine/issue-claims.ts';
import { preExistingIssueEffects } from '../../src/engine/pre-existing-issues.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Disposition, TastingFinding } from '../../src/schemas/out-doc.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';

const web = 'https://github.com/acme/web/pull/31';
const now = new Date('2026-11-08T09:00:00.000Z');
const recipes = fakeRecipes({
  lined: fakeRecipe({
    steps: ['implement', 'taste'],
    routes: { taste: { findings: 'implement' } },
    maxRounds: 1,
    pullRequests: [web],
  }),
});

const old: TastingFinding = {
  file: 'src/old.ts',
  line: 9,
  severity: 'minor',
  lens: 'diff/security',
  why: 'The retry loop sleeps without a jitter',
  introduced: false,
  confidence: 0.5,
};
const leftAsIt: Disposition = {
  file: 'src/old.ts',
  line: 9,
  disposition: 'pre-existing',
  why: 'The loop is on main as it was',
};
const done = (dispositions: Disposition[] = []): Ending => ({
  kind: 'succeeded',
  output: { status: 'done', summary: 'Done', assumptions: [], dispositions },
});

describe('the first line of a pre-existing finding issue', () => {
  let store: EventStore;
  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
  });
  afterEach(() => store.close());

  /**
   * The body of the issue the merged batch `12-1`, ordered with `order`, would open for its one
   * pre-existing finding; `opened` is the Brewery issue the ledger recorded for it, when it did.
   */
  const bodyOf = async (order: { issue: number; repo?: string }, opened?: number) => {
    const log = createCommandLog({ store, recipes });
    const accept = (command: Parameters<typeof log.issue>[0]): void => {
      assert.equal(log.issue(command, now).kind, 'accepted');
    };
    const run = (stepId: string, ending: Ending): void => {
      const attempts = log.state().batches.get('12-1')?.steps.get(stepId)?.attempts;
      const attempt = Math.max(...(attempts?.keys() ?? []));
      const ref = { batchId: '12-1', stepId, attempt };
      accept({
        kind: 'record',
        event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref }),
      });
      accept({ kind: 'finish', ...ref, ending });
    };
    accept({ kind: 'order', batchId: '12-1', order });
    accept({ kind: 'route', batchId: '12-1', recipe: 'lined', reason: 'label', source: 'label' });
    if (opened !== undefined) {
      const key = effectKey.encode({ batchId: '12-1', effect: orderEffects.open });
      accept({ kind: 'record', event: eventBuilders['effect.applied']({ key, result: opened }) });
    }
    run('implement', done());
    run('taste', {
      kind: 'blocked',
      blockerKind: 'findings',
      summary: 'Changes asked',
      findings: [old],
    });
    run('implement', done([leftAsIt]));
    run('taste', {
      kind: 'succeeded',
      output: {
        status: 'done',
        summary: 'Tasted',
        assumptions: [],
        verdict: 'approve',
        findings: [],
      },
    });
    accept({
      kind: 'record',
      event: eventBuilders['pull_request.ended']({
        batchId: '12-1',
        pullRequest: web,
        state: 'merged',
      }),
    });
    const bodies: string[] = [];
    const effects = preExistingIssueEffects({
      brewery: 'alice/brewery',
      recipes,
      host: {
        findIssue: async () => undefined,
        createLabel: async () => undefined,
        openIssue: async (_title, body) => {
          bodies.push(body);
          return { number: 40, id: 4000 };
        },
      },
    });
    for (const key of effects.due(log.state(), '12-1')) {
      await effects.target.apply(effectKey.encode(key));
    }
    assert.equal(bodies.length, 1);
    return bodies[0]?.split('\n')[0];
  };

  it('names the Brewery issue of a batch of a Brewery issue', async () => {
    assert.equal(
      await bodyOf({ issue: 12 }),
      'A finding there before the change, from batch `12-1` of #12, which merged as acme/web#31.',
    );
  });

  it('names the Brewery issue the ledger recorded for a claimed target issue', async () => {
    assert.equal(
      await bodyOf({ issue: 7, repo: 'acme/web' }, 12),
      'A finding there before the change, from batch `12-1` of #12, which merged as acme/web#31.',
    );
  });

  it('names no issue for a claimed target issue the ledger has no Brewery issue for', async () => {
    assert.equal(
      await bodyOf({ issue: 7, repo: 'acme/web' }),
      'A finding there before the change, from batch `12-1`, which merged as acme/web#31.',
    );
  });
});
