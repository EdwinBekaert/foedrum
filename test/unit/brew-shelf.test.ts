// What `foedrum brew` and `foedrum mash` ask the Brewery's files with: the batch's repository with
// every lookup, and its recorded commit once its recipe is chosen. brew's loop, for the lookups it
// makes itself and those of the driver it wires; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runBrew } from '../../src/cli/brew.ts';
import type { ServeSetup } from '../../src/cli/serve-config.ts';
import { brewFixture, request, t0 } from '../helpers/brew-fixture.ts';
import { behave } from '../helpers/fake-brewer-runner.ts';
import {
  assertAllAsked,
  assertCommitAskedOnceChosen,
  type Lookup,
  recordedBrewers,
  recordedChecks,
  recordedRecipes,
} from '../helpers/shelf.ts';

describe('runBrew: what it asks its recipes with', () => {
  const f = brewFixture();

  /** Orders #12, and gives the setup whose lookups land in `lookups`. */
  const orderedWith = (lookups: Lookup[]): ServeSetup => {
    f.log().issue({ kind: 'order', batchId: '12-1', order: { issue: 12 } }, t0);
    return {
      ...f.setup,
      recipes: recordedRecipes(f.setup.recipes, lookups),
      brewers: recordedBrewers(f.setup.brewers, lookups),
      checks: recordedChecks(f.setup.checks, lookups),
    };
  };

  it('asks every lookup for a Brewery order with the one repository of its Brewery', async () => {
    const lookups: Lookup[] = [];
    const asks = f.shell(
      behave.needInput([
        { q: 'Which flag?', options: ['a', 'b'], recommended: 'a', whyBlocking: 'It is public' },
      ]),
    );
    assert.equal(await runBrew(orderedWith(lookups), asks, request), 4, f.lines.join('\n'));
    assert.ok(lookups.some(({ of, name }) => of === 'turnedOff' && name === 'stout'));
    // The commit is the fake push's base, which the choice of the recipe records.
    assertCommitAskedOnceChosen(lookups, 'acme/web', 'b'.repeat(40));
  });

  it('asks for mash-in with the one repository of its Brewery when foedrum mash looks for it', async () => {
    const lookups: Lookup[] = [];
    const mash = { ...request, mash: true as const };
    // The test Brewery has no mash-in, so the mash ends at its lookup.
    const code = await runBrew(orderedWith(lookups), f.shell(behave.succeed()), mash);
    assert.equal(code, 5, f.lines.join('\n'));
    assert.ok(lookups.some(({ of, name }) => of === 'recipe' && name === 'mash-in'));
    assertAllAsked(lookups, { repo: 'acme/web' });
  });
});
