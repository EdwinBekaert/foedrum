import assert from 'node:assert/strict';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { eventBuilders } from './events.ts';
import { fakeRecipe, fakeRecipes } from './fake-recipes.ts';

/**
 * Records in `store` batch 31-1, whose step implement started the session `session` in `worktree`:
 * its attempt still runs with `running`, and failed without.
 */
export const recordResumable = (
  store: EventStore,
  session: { id: string; agent: string },
  worktree: string,
  { running = false }: { running?: boolean } = {},
): void => {
  const recipes = fakeRecipes({ pint: fakeRecipe({ steps: ['implement'], maxAttempts: 1 }) });
  const log = createCommandLog({ store, recipes });
  const started = eventBuilders['step.started']({
    at: '2026-10-15T12:00:00.000Z',
    batchId: '31-1',
    stepId: 'implement',
    attempt: 1,
    session: { ...session, worktree },
    worktree: { repo: 'acme/api', path: worktree, branch: 'b', commit: 'd'.repeat(40) },
  });
  const finished = {
    kind: 'finish',
    batchId: '31-1',
    stepId: 'implement',
    attempt: 1,
    ending: { kind: 'failed', retryable: false, reason: 'tests fail' },
  } as const;
  for (const command of [
    { kind: 'order', batchId: '31-1', order: { issue: 31 } },
    { kind: 'route', batchId: '31-1', recipe: 'pint', reason: 'label', source: 'label' },
    { kind: 'record', event: started },
    ...(running ? [] : [finished]),
  ] as const) {
    const at = new Date('2026-10-22T12:00:00.000Z');
    assert.equal(log.issue(command, at).kind, 'accepted', JSON.stringify(command));
  }
};
