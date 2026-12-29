// Which words of a rewind or a verdict typed to the Barkeeper are its commits, the only ones that
// may look like a secret. A word taken for one in another place would reach the log, or be repeated
// by the refusal that follows.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runCli } from '../../src/cli/run.ts';
import { BARKEEPER, eventsOf, REASON } from '../helpers/barkeeper.ts';
import { recipes, rewindTo, storeOf } from '../helpers/barkeeper-stands.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { verdictBrewery } from '../helpers/review-verdict.ts';

// The shape of a commit hash, built at run time: written out, the commit secret scan would refuse it.
const hexed = 'c0de'.repeat(10);

const refusedUnrepeated = async (args: readonly string[]): Promise<void> => {
  const store = storeOf();
  const count = eventsOf(store).length;
  const context = storeCliContext(store, recipes, { surface: BARKEEPER });
  const result = await runCli([...args, '--reason', REASON], context);
  assert.equal(result.exitCode, 1, result.stderr);
  assert.match(result.stderr, /secret/);
  assert.ok(!result.stderr.includes(hexed), 'repeats it');
  assert.equal(eventsOf(store).length, count);
};

describe('a long hex string on a rewind of the Barkeeper', () => {
  it('is refused where a commit is expected but the word names no repository', async () => {
    await refusedUnrepeated(['rewind', '100', 'plan', `see=${hexed}`]);
  });

  it('is refused as the value of --reason, shaped as a commit', async () => {
    const store = storeOf();
    const context = storeCliContext(store, recipes, { surface: BARKEEPER });
    const count = eventsOf(store).length;
    const args = [...rewindTo('plan'), '--reason', `acme/api=${hexed}`];
    const result = await runCli(args, context);
    assert.equal(result.exitCode, 1, result.stderr);
    assert.match(result.stderr, /secret/);
    assert.ok(!result.stderr.includes(hexed), 'repeats it');
    assert.equal(eventsOf(store).length, count);
  });

  it('is refused in the place of the step, shaped as a commit', async () => {
    await refusedUnrepeated(['rewind', '100', `acme/api=${hexed}`, ...rewindTo('plan').slice(3)]);
  });
});

describe('a long hex string on a verdict of the Barkeeper', () => {
  const w = verdictBrewery();

  it('is refused as the value of --as, where only the head names a commit', async () => {
    await w.serve();
    const count = w.events();
    const result = await w.ready({ as: hexed });

    assert.equal(result.exitCode, 1, result.stderr);
    assert.match(result.stderr, /secret/);
    assert.ok(!result.stderr.includes(hexed), 'repeats it');
    assert.equal(w.events(), count);
  });
});
