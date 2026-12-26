// The driver wiring gives the close of a Brewery issue the Brewery's recipes, so a finished cleanup
// batch's issue is closed whatever its recipe is called. A fake GitHub, fake worktrees; no process
// starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { wireDriver } from '../../src/cli/driver-wiring.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { Recipes } from '../../src/engine/recipes.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe } from '../helpers/fake-recipes.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

describe('wireDriver with a finished batch of a cleanup recipe', () => {
  const f = serveFixture();

  it('closes its Brewery issue, though the recipe is not called rack', async () => {
    const sweep = fakeRecipe({ steps: ['plan'], actions: { plan: 'archive' }, pullRequests: [] });
    const recipes: Recipes = {
      find: (name) => (name === 'sweep' ? sweep : f.setup.recipes.find(name)),
    };
    const log = createCommandLog({ store: f.store, recipes });
    const ref = { batchId: '13-1', stepId: 'plan', attempt: 1 };
    const commands: Parameters<typeof log.issue>[0][] = [
      { kind: 'order', batchId: '13-1', order: { issue: 13 } },
      { kind: 'route', batchId: '13-1', recipe: 'sweep', reason: 'label', source: 'label' },
      { kind: 'record', event: eventBuilders['step.started'](ref) },
      {
        kind: 'finish',
        ...ref,
        ending: {
          kind: 'succeeded',
          output: { status: 'done', summary: 'Done', assumptions: [] },
        },
      },
    ];
    for (const command of commands) {
      const decision = log.issue(command, t0);
      assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    }
    const { driver } = await wireDriver(
      { ...f.setup, recipes },
      f.shell(),
      { lock: f.lock },
      { takes: (batchId) => batchId === '13-1', say: () => {}, report: () => {} },
    );
    await driver.tick();
    await driver.applyEffects();
    assert.equal(f.api.issue('acme/brewery', 13)?.state, 'closed', f.api.requests.join('\n'));
  });
});
