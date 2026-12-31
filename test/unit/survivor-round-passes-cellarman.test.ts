// The round Brett's survivors send to the Gauger, once its red proof is over: a round whose tests
// pass on the code leaves the Cellarman nothing to do, so the batch passes over his step and goes on
// to the Finer; any other round keeps it.
// The recipe is the default deep-brew and the command log the real one on a store in memory; no
// process starts.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { Ending } from '../../src/engine/decide.ts';
import { notRunLines } from '../../src/engine/merge-brief-post.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import { deepBrew, foundAt, survivor, survivorsLived } from '../helpers/deep-brew-batch.ts';
import { done } from '../helpers/follow-on-endings.ts';

/** The red proof's success on tests that pass on the round's own code, as the check runner ends it. */
const passesOnCode: Ending = { kind: 'succeeded', output: { shownBy: ['clamps at ten'] } };
/** Its success on a test that fails on the round's own code. */
const failsOnCode: Ending = { kind: 'succeeded', output: null };
const NO_KILL: Ending = {
  kind: 'failed',
  retryable: false,
  reason:
    'the red proof of step gauge failed: no new test fails on a surviving mutant: src/clamp.ts:7',
};

/** The commit the Gauger's round for the survivors ends at. */
const NEW_TESTS = 'd'.repeat(40);

describe('the step after a survivor round (deep-brew)', () => {
  let brew: ReturnType<typeof deepBrew>;
  beforeEach(() => {
    brew = deepBrew();
    brew.order();
  });
  afterEach(() => brew.close());

  /** Brett's survivor goes to the Gauger, whose round the red proof ends as `proof`. */
  const survivorRound = (proof: Ending): void => {
    brew.until('mutants');
    brew.run('mutants', survivorsLived, { mutants: [survivor] });
    brew.run('taste', done());
    brew.run('gauge', done(), { tip: NEW_TESTS });
    brew.run('red', proof);
  };
  const passedOver = (): { stepId: string; stands: unknown }[] =>
    brew
      .events()
      .flatMap((event) =>
        event.type === 'step.skipped' && event.stands === true
          ? [{ stepId: event.stepId, stands: event.stands }]
          : [],
      );

  it('goes on to the Finer when every test of the round passes on the code', () => {
    survivorRound(passesOnCode);
    brew.run('taste-tests', done());
    assert.deepEqual(brew.scheduled(), ['fine#2']);
    assert.deepEqual(passedOver()[0], { stepId: 'implement', stands: true });
  });

  it('goes on to the Finer when the round killed no survivor and the batch went on', () => {
    survivorRound(NO_KILL);
    brew.run('taste-tests', done());
    assert.deepEqual(brew.scheduled(), ['fine#2']);
  });

  it('goes on to the Finer past the findings of the Taster of the tests', () => {
    survivorRound(passesOnCode);
    brew.run('taste-tests', foundAt('test/clamp.test.ts', 4, 'The boundary is never asserted'));
    assert.deepEqual(brew.scheduled(), ['fine#2']);
  });

  it('runs the Cellarman when a test of the round fails on the code: regression test', () => {
    survivorRound(failsOnCode);
    brew.run('taste-tests', done());
    assert.deepEqual(brew.scheduled(), ['implement#2']);
    assert.deepEqual(passedOver(), []);
  });

  it('runs the Cellarman after a round the final Taster sent to the Gauger: regression test', () => {
    brew.until('taste');
    brew.run('taste', foundAt('test/clamp.test.ts', 4, 'The test cannot fail', { ofGauger: [0] }));
    brew.run('mutants', done());
    brew.run('gauge', done());
    brew.run('red', passesOnCode);
    brew.run('taste-tests', done());
    assert.deepEqual(brew.scheduled(), ['implement#2']);
  });

  it('runs the Cellarman for the first red proof, whatever tests it names: regression test', () => {
    brew.until('red');
    brew.run('red', passesOnCode);
    brew.run('taste-tests', done());
    assert.deepEqual(brew.scheduled(), ['implement#1']);
  });

  it('runs the Cellarman when a person skips a red proof that failed: regression test', () => {
    brew.until('mutants');
    brew.run('mutants', survivorsLived, { mutants: [survivor] });
    brew.run('taste', done());
    brew.run('gauge', done());
    brew.run('red', { kind: 'blocked', blockerKind: 'environment', summary: 'no disk left' });
    brew.accept({ kind: 'skip', batchId: brew.batchId, by: 'ada', via: 'terminal' });
    brew.run('taste-tests', done());
    assert.deepEqual(brew.scheduled(), ['implement#2']);
  });

  it('runs the Cellarman again after a rewind to the red proof of that round', () => {
    survivorRound(passesOnCode);
    brew.run('taste-tests', done());
    brew.until('mutants');
    brew.run('mutants', survivorsLived, { mutants: [survivor] });
    brew.until('open-pull-request');
    brew.run('open-pull-request', {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: 'no network',
    });
    const shas = { 'acme/api': NEW_TESTS };
    const { batchId } = brew;
    brew.accept({ kind: 'rewind', batchId, toStepId: 'red', by: 'ada', via: 'terminal', shas });
    brew.run('red', passesOnCode);
    brew.run('taste-tests', done());
    assert.deepEqual(brew.scheduled(), ['implement#2']);
  });

  it('sends a green that fails after it back to the Cellarman', () => {
    survivorRound(passesOnCode);
    brew.run('taste-tests', done());
    brew.run('fine', done());
    brew.run('green', { kind: 'failed', retryable: false, reason: 'lint failed' });
    assert.deepEqual(brew.scheduled(), ['implement#2']);
    assert.equal(brew.batch()?.stands?.has('implement') ?? false, false);
  });

  it('keeps the step out of the skipped steps, so its report still reaches the later steps', () => {
    survivorRound(passesOnCode);
    brew.run('taste-tests', done());
    assert.equal(brew.batch()?.skipped?.has('implement') ?? false, false);
    assert.match(brew.batch()?.stands?.get('implement') ?? '', /pass on the code/);
  });

  describe('says so', () => {
    const plain = (text: string): string => text;
    const reached = () => {
      survivorRound(passesOnCode);
      brew.run('taste-tests', done());
      return brew.batch() ?? assert.fail('no batch');
    };

    it('in the status comment, on the line of the step that ran before', () => {
      const line = renderStatus(reached())
        .split('\n')
        .find((each) => each.includes('`implement`: done'));
      assert.match(line ?? '', /not run again: .*pass on the code/);
    });

    it('in the merge brief, among the steps that did not run', () => {
      const lines = notRunLines(
        { batch: reached(), recipe: brew.recipe, ids: ['implement', 'fine'] },
        'red',
        plain,
      );
      assert.match(lines.join('\n'), /^- `implement`: not run again: .*pass on the code/m);
    });

    it('nothing of a step no round passed over: regression test', () => {
      brew.until('mutants');
      const batch = brew.batch() ?? assert.fail('no batch');
      assert.doesNotMatch(renderStatus(batch), /not run again/);
      const steps = { batch, recipe: brew.recipe, ids: ['implement'] };
      assert.deepEqual(notRunLines(steps, 'red', plain), []);
    });
  });
});
