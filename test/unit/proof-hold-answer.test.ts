// `foedrum answer` at the stop of a held proof: the one question it asks is known to the
// command, so a typed `continue` reaches the engine as the answer to it. Through runCli with an
// in-memory event store; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runCli } from '../../src/cli/run.ts';
import { learningQuestion } from '../../src/engine/learning-list.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { LearningProposal } from '../../src/schemas/learning-list.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import {
  attemptReadEvent,
  eventBuilders,
  proofChosenEvent,
  recipeChosenBy,
} from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { WHY } from '../helpers/rule-why.ts';

const at = '2026-10-15T12:00:00.000Z';
const recipes = fakeRecipes({
  repitch: fakeRecipe({
    steps: ['crop', 'prove', 'act'],
    proposes: ['crop'],
    proves: { prove: 'crop' },
    maxAttempts: 5,
    pullRequests: [],
  }),
  nip: fakeRecipe({ steps: ['taste'] }),
});
const rule: LearningProposal = {
  id: 'rule-a',
  kind: 'rule',
  text: 'rule-a text',
  repo: 'brewery',
  scope: { globs: ['src/**'] },
  ruleKind: 'semantic',
  recipe: 'nip',
  ...WHY,
  sources: [{ batch: '908-1', step: 'taste', attempt: 1 }],
};

describe('foedrum answer: the stop of a held proof (ADR 1192f)', () => {
  it('takes continue as the answer to its one question and records the approval of that proof', async () => {
    const source = { batchId: '908-1', stepId: 'taste', attempt: 1 };
    const crop = { batchId: '100-1', stepId: 'crop', attempt: 1 };
    const prove = { batchId: '100-1', stepId: 'prove', attempt: 1 };
    const store = openSqliteEventStore(':memory:');
    store.withTransaction((tx) => {
      for (const event of [
        eventBuilders['batch.ordered']({
          batchId: '908-1',
          order: { issue: 908, repo: 'acme/web' },
        }),
        recipeChosenBy.label({ batchId: '908-1', recipe: 'nip', reason: 'label' }),
        eventBuilders['step.scheduled'](source),
        eventBuilders['step.started']({
          ...source,
          at,
          worktree: {
            repo: 'acme/web',
            path: 'work/908',
            branch: 'foedrum/908',
            commit: 'c'.repeat(40),
          },
        }),
        attemptReadEvent({ ...source, at }),
        eventBuilders['step.finished']({ ...source, at }),
        eventBuilders['batch.ordered']({ batchId: '100-1', order: { issue: 100 }, routeBy: at }),
        recipeChosenBy.label({ batchId: '100-1', recipe: 'repitch', reason: 'label' }),
        eventBuilders['step.scheduled'](crop),
        eventBuilders['step.started']({ ...crop, at }),
        eventBuilders['step.finished']({
          ...crop,
          at,
          outcome: { kind: 'needs_input', questions: [learningQuestion([rule])] },
        }),
        eventBuilders['step.scheduled'](prove),
        proofChosenEvent({
          ...prove,
          proposal: 'rule-a',
          source: { batch: '908-1', step: 'taste', attempt: 1 },
        }),
        eventBuilders['batch.stuck']({
          batchId: '100-1',
          reason: {
            kind: 'proof_changed',
            stepId: 'prove',
            attempt: 1,
            repo: 'acme/web',
            issue: 908,
            changes: [{ what: 'body', by: 'stranger', at }],
            more: 0,
            upTo: at,
          },
          options: ['answer', 'cancel'],
          remindAt: '2026-10-17T12:00:00.000Z',
          at,
        }),
      ]) {
        tx.append(event);
      }
    });
    const result = await runCli(['answer', '100', 'continue'], storeCliContext(store, recipes));
    assert.equal(result.exitCode, 0, result.stderr);
    const types = store.eventsAfter(0).map(({ event }) => event.type);
    assert.ok(types.includes('proof.approved'), types.join(', '));
    store.close();
  });
});
