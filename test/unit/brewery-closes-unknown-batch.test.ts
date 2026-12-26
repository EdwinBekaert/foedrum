// The closes breweryCloseEffects finds due for one batch: a batch the state does not hold
// has none, where a finished rack batch beside it has its comment and its close.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { breweryCloseEffects } from '../../src/engine/brewery-closes.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeGitHub } from '../helpers/fake-github.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';

const now = new Date('2026-11-01T09:00:00.000Z');

describe('breweryCloseEffects.due', () => {
  it('has no close due for a batch the state does not hold, beside the due closes of one it does', () => {
    const store = openSqliteEventStore(':memory:');
    const recipes = fakeRecipes({
      rack: fakeRecipe({ steps: ['plan'], actions: { plan: 'archive' }, pullRequests: [] }),
    });
    const intake = createCommandLog({ store, recipes });
    const ref = { batchId: '12-1', stepId: 'plan', attempt: 1 };
    const commands: Parameters<CommandLog['issue']>[0][] = [
      { kind: 'order', batchId: '12-1', order: { issue: 12 } },
      { kind: 'route', batchId: '12-1', recipe: 'rack', reason: 'label', source: 'label' },
      { kind: 'record', event: eventBuilders['step.started'](ref) },
      {
        kind: 'finish',
        ...ref,
        ending: { kind: 'succeeded', output: { status: 'done', summary: 'Done', assumptions: [] } },
      },
    ];
    for (const command of commands) assert.equal(intake.issue(command, now).kind, 'accepted');
    const effects = breweryCloseEffects({
      marks: fakeGitHub().marks('alice'),
      brewery: 'alice/brewery',
      login: 'alice',
      recipes,
    });
    assert.equal(effects.due(intake.state(), '12-1').length, 2);
    assert.deepStrictEqual(effects.due(intake.state(), '99-1'), []);
    store.close();
  });
});
