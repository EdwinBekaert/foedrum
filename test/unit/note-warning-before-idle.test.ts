// The warning of a note comes before the line that nothing runs the batch, which stays the last
// line of `foedrum answer`. Through runCli with an in-memory event store; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runCli } from '../../src/cli/run.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { stuckAtEvents } from '../helpers/stuck-events.ts';

// Built at run time, as a test value of 32 hexadecimal characters.
const hex = 'a1b2c3d4'.repeat(4);
const recipes = fakeRecipes({ pint: fakeRecipe({ steps: ['plan', 'implement'] }) });

describe('foedrum answer --note with no driver running', () => {
  it('prints the warning of the note before the line that nothing runs the batch', async () => {
    const store = openSqliteEventStore(':memory:');
    try {
      store.withTransaction((tx) => {
        for (const event of stuckAtEvents('pint', {
          kind: 'needs_input',
          stepId: 'plan',
          questions: [
            {
              q: 'Keep it?',
              options: ['yes', 'no'],
              recommended: 'yes',
              whyBlocking: 'the schema',
            },
          ],
        })) {
          tx.append(event);
        }
      });
      const result = await runCli(
        ['answer', '100', 'yes', '--note', `The value was ${hex}`],
        storeCliContext(store, recipes, { driverRuns: () => false }),
      );
      assert.equal(result.exitCode, 0, result.stderr);
      const lines = result.stdout.trimEnd().split('\n');
      assert.match(lines.at(-1) ?? '', /^nothing runs it until foedrum serve or foedrum brew /);
      assert.match(lines.at(-2) ?? '', /no note at all/);
    } finally {
      store.close();
    }
  });
});
