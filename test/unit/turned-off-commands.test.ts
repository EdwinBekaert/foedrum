// `foedrum recipe` and `foedrum answer` with a recipe the Brewery turned off, over a Brewery's
// files in a temporary folder, read as the command line reads them, and an in-memory event store;
// no process starts.

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { runCli } from '../../src/cli/run.ts';
import { readBreweryConfig } from '../../src/cli/serve-config.ts';
import { breweryRecipes } from '../../src/engine/brewery-files.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Question } from '../../src/schemas/step-outcome.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipes } from '../helpers/fake-recipes.ts';
import { brewer, config, porter, recipe } from '../helpers/serve-brewery.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';
import { TURNED_OFF } from '../helpers/turned-off.ts';

const at = new Date('2026-10-15T12:00:00.000Z');
/** The Innkeeper's question, asked while the Brewery still offered porter. */
const which: Question = {
  q: 'Which recipe brews #12? Suggested: stout: one small change',
  options: ['porter', 'stout'],
  recommended: 'stout',
  whyBlocking: 'The recipe decides what runs next',
};

describe('foedrum recipe and foedrum answer: a recipe the Brewery turned off', () => {
  let brewery: TempDir;
  const store = () => openSqliteEventStore(':memory:');
  let events: ReturnType<typeof store>;

  const write = (path: string, text: string): void => writeFileSync(join(brewery.path, path), text);
  const log = () => createCommandLog({ store: events, recipes: breweryRecipes(brewery.path) });
  const turnOffPorter = (): void =>
    write('foedrum.jsonc', config({ turnedOff: { recipes: ['porter'] } }));
  const cli = (...args: string[]) =>
    runCli(
      args,
      storeCliContext(events, fakeRecipes({}), {
        cwd: brewery.path,
        recipes: () => breweryRecipes(brewery.path),
        config: () =>
          readBreweryConfig(
            readFileSync(join(brewery.path, 'foedrum.jsonc'), 'utf8'),
            brewery.path,
          ),
      }),
    );

  beforeEach(() => {
    brewery = makeTempDir('turned-off');
    mkdirSync(join(brewery.path, 'recipes'));
    mkdirSync(join(brewery.path, 'brewers'));
    write('foedrum.jsonc', config());
    write('recipes/stout.jsonc', recipe);
    write('recipes/porter.jsonc', porter);
    write('brewers/cellarman.md', brewer);
    events = store();
  });
  afterEach(() => {
    events.close();
    brewery.remove();
  });

  it('foedrum recipe and an answer at the recipe question refuse a recipe turned off with the reason its label is refused with', async () => {
    const before = log();
    before.issue({ kind: 'order', batchId: '12-1', order: { issue: 12 } }, at);
    before.issue(
      { kind: 'route', batchId: '12-1', recipe: 'mash-in', reason: 'label', source: 'label' },
      at,
    );
    const innkeep = { batchId: '12-1', stepId: 'innkeep', attempt: 1 };
    before.issue(
      {
        kind: 'record',
        event: eventBuilders['step.started']({ ...innkeep, at: at.toISOString() }),
      },
      at,
    );
    before.issue(
      { kind: 'finish', ...innkeep, ending: { kind: 'needs_input', questions: [which] } },
      at,
    );
    assert.equal(before.state().batches.get('12-1')?.lane.kind, 'stuck');
    turnOffPorter();
    before.issue({ kind: 'order', batchId: '14-1', order: { issue: 14 } }, at);
    const routed = log().issue(
      { kind: 'route', batchId: '14-1', recipe: 'porter', reason: 'label', source: 'label' },
      at,
    );
    const reason = routed.kind === 'refused' ? routed.reason : assert.fail('porter was routed');
    assert.match(reason, TURNED_OFF);

    const answered = await cli('answer', '12', 'porter');
    assert.equal(answered.stderr, `foedrum answer: ${reason}\n`);
    const chosen = await cli('recipe', '12', 'porter', 'The suggestion does not fit');
    assert.equal(chosen.stderr, `foedrum recipe: ${reason}\n`);
    assert.equal(log().state().batches.get('12-1')?.recipe?.name, 'mash-in');
  });

  it('foedrum recipe orders nothing for a recipe turned off', async () => {
    turnOffPorter();
    const result = await cli('recipe', '13', 'porter', 'It reads the tests');
    assert.equal(result.exitCode, 1, result.stdout);
    assert.match(result.stderr, TURNED_OFF);
    assert.equal(log().state().batches.size, 0);
  });
});
