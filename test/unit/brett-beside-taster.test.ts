// Brett's mutants beside the final Taster, in one parallel group that judges one tree: the round
// that answers both, which steps run again after a round for survivors alone, and how each route
// counts its rounds.
// The recipe is the default deep-brew and the command log the real one on a store in memory; no
// process starts.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { Ending } from '../../src/engine/decide.ts';
import { tastedLine } from '../../src/engine/merge-brief-post.ts';
import type { StuckReason } from '../../src/schemas/events.ts';
import { deepBrew, foundAt, survivor, survivorsLived } from '../helpers/deep-brew-batch.ts';
import { done } from '../helpers/follow-on-endings.ts';
import { testFirstOffEntry, testFirstOffPlan } from '../helpers/planned-sub-order.ts';

const PULL_REQUEST = 'https://github.com/acme/api/pull/7';
const sha = (digit: string): string => digit.repeat(40);
/** The red proof's success on tests that pass on the round's own code. */
const passesOnCode: Ending = { kind: 'succeeded', output: { shownBy: ['clamps at ten'] } };
const approved: Ending = {
  kind: 'succeeded',
  output: { status: 'done', summary: 'Fine', assumptions: [], verdict: 'approve', findings: [] },
};
const wrongCode = foundAt('src/clamp.ts', 9, 'It clamps below zero too');
const wrongTest = foundAt('test/clamp.test.ts', 4, 'The test cannot fail', { ofGauger: [0] });
const wrongDoc = foundAt('docs/clamp.md', 2, 'It says eleven', { ofDocs: [0] });
/** An end no retry of the step is worth: the batch is Stuck at it. */
const noDisk: Ending = { kind: 'blocked', blockerKind: 'environment', summary: 'no disk left' };
const crashed: Ending = { kind: 'failed', retryable: true, reason: 'the session ended early' };
const underClaude = foundAt('.claude/skills/x/SKILL.md', 1, 'It names the wrong command');

describe('Brett beside the final Taster (deep-brew)', () => {
  let brew: ReturnType<typeof deepBrew>;
  beforeEach(() => {
    brew = deepBrew();
  });
  afterEach(() => brew.close());

  const started = (stepId: string): number =>
    brew.events().filter((event) => event.type === 'step.started' && event.stepId === stepId)
      .length;
  const stop = (): StuckReason | undefined => {
    const lane = brew.batch()?.lane;
    return lane?.kind === 'stuck' ? lane.reason : undefined;
  };
  const skip = (): void =>
    brew.accept({ kind: 'skip', batchId: brew.batchId, by: 'ada', via: 'terminal' });
  /** Ends `stepId` in a crash until its attempts are used up. */
  const usedUp = (stepId: string): void => {
    for (let ran = 0; ran < 10 && stop() === undefined; ran++) brew.run(stepId, crashed);
    assert.equal(stop()?.kind, 'attempts_exhausted');
  };
  const lived = (): void => brew.run('mutants', survivorsLived, { mutants: [survivor] });
  /** Both judge the tree: Brett's survivor, and `taste` from the Taster. */
  const reviewed = (taste: Ending): void => {
    brew.until('mutants');
    lived();
    brew.run('taste', taste);
  };
  /** The Gauger's round for the survivor, committed, proven to pass on the code, and read. */
  const killed = (tests: Ending = approved): void => {
    brew.run('gauge', done(), { tip: sha('1') });
    brew.run('red', passesOnCode);
    brew.run('taste-tests', tests);
  };

  describe('with test-first on', () => {
    beforeEach(() => brew.order());

    it('starts both on the tree green passed, after the docs', () => {
      brew.until('docs');
      assert.deepEqual(brew.scheduled(), ['docs#1']);
      brew.run('docs', done());
      assert.deepEqual(brew.scheduled(), ['mutants#1', 'taste#1']);
    });

    it('waits for the Taster before it sends the survivors back', () => {
      brew.until('mutants');
      lived();
      assert.deepEqual(brew.scheduled(), ['taste#1']);
    });

    it('answers both in one round: the survivors by the Gauger, then the findings by the Cellarman, then one green', () => {
      reviewed(wrongCode);
      assert.deepEqual(brew.scheduled(), ['gauge#2']);
      assert.deepEqual(brew.routeOf('gauge'), {
        from: 'mutants',
        why: 'findings',
        beside: 'taste',
      });
      killed();
      assert.deepEqual(brew.scheduled(), ['implement#2']);
      assert.deepEqual(brew.routeOf('implement'), { from: 'taste', why: 'findings' });
      brew.run('implement', done(), { tip: sha('2') });
      brew.run('fine', done());
      brew.run('green', done());
      brew.run('docs', done());
      assert.deepEqual(brew.scheduled(), ['mutants#2', 'taste#2']);
      assert.equal(started('green'), 2);
    });

    it("sends the Taster's findings on tests to the Gauger once the survivors' round ended", () => {
      reviewed(wrongTest);
      killed();
      assert.deepEqual(brew.scheduled(), ['gauge#3']);
      assert.deepEqual(brew.routeOf('gauge'), { from: 'taste', why: 'findings' });
    });

    it("sends the Taster's findings on tests to the Gauger with no survivor", () => {
      brew.until('mutants');
      brew.run('mutants', done());
      brew.run('taste', wrongTest);
      assert.deepEqual(brew.scheduled(), ['gauge#2']);
      assert.deepEqual(brew.routeOf('gauge'), { from: 'taste', why: 'findings' });
    });

    it('leaves findings about docs to the docs step, after green checked the new tests', () => {
      reviewed(wrongDoc);
      killed();
      assert.deepEqual(brew.scheduled(), ['fine#2']);
      brew.run('fine', done());
      brew.run('green', done());
      assert.deepEqual(brew.scheduled(), ['docs#2']);
      brew.run('docs', done(), { tip: sha('2') });
      assert.deepEqual(brew.scheduled(), ['mutants#2', 'taste#2']);
    });

    it('runs neither the docs step nor the Taster again after a round for survivors alone', () => {
      reviewed(approved);
      killed();
      brew.run('fine', done());
      brew.run('green', done());
      assert.deepEqual(brew.scheduled(), ['mutants#2']);
      assert.match(brew.batch()?.stands?.get('docs') ?? '', /only tests changed/);
      brew.run('mutants', done());
      assert.deepEqual(brew.scheduled(), ['open-pull-request#1']);
    });

    it('runs the Taster again, and not the docs step, when the Taster of the tests found something', () => {
      reviewed(approved);
      killed(foundAt('test/clamp.test.ts', 4, 'The boundary is never asserted'));
      brew.run('fine', done());
      brew.run('green', done());
      assert.deepEqual(brew.scheduled(), ['mutants#2', 'taste#2']);
    });

    it('runs both again when the Finer committed in that round', () => {
      reviewed(approved);
      killed();
      brew.run('fine', done(), { tip: sha('2') });
      brew.run('green', done());
      assert.deepEqual(brew.scheduled(), ['docs#2']);
      brew.run('docs', done());
      assert.deepEqual(brew.scheduled(), ['mutants#2', 'taste#2']);
    });

    it('runs both again after a round of the Cellarman for a failed check that committed nothing', () => {
      reviewed(approved);
      killed();
      brew.run('fine', done());
      brew.run('green', { kind: 'failed', retryable: false, reason: 'lint failed' });
      brew.run('implement', done());
      brew.run('fine', done());
      brew.run('green', done());
      assert.deepEqual(brew.scheduled(), ['docs#2']);
    });

    it('goes on past survivors left after the one round of the batch, beside an approving Taster', () => {
      reviewed(approved);
      killed();
      brew.run('fine', done());
      brew.run('green', done());
      lived();
      assert.deepEqual(brew.scheduled(), ['open-pull-request#1']);
    });

    it('sends the findings beside noted survivors back alone', () => {
      reviewed(wrongCode);
      killed();
      brew.run('implement', done(), { tip: sha('2') });
      brew.until('mutants');
      lived();
      brew.run('taste', wrongCode);
      assert.deepEqual(brew.scheduled(), ['implement#3']);
      assert.equal(started('gauge'), 2);
    });

    it('counts a shared round once for each: three rounds of the Taster, then a person', () => {
      reviewed(wrongCode);
      killed();
      for (const digit of ['2', '3', '4']) {
        brew.run('implement', done(), { tip: sha(digit) });
        brew.until('mutants');
        lived();
        brew.run('taste', wrongCode);
      }
      const reason = stop();
      assert.ok(reason?.kind === 'blocked', JSON.stringify(brew.batch()?.lane));
      assert.equal(reason.stepId, 'taste');
      assert.equal(reason.roundsOut?.rounds, 3);
      assert.deepEqual(
        reason.roundsOut?.open.map(({ why }) => why),
        ['It clamps below zero too'],
      );
    });

    it('stops on findings only a person can answer before any round, and sends the survivors once they are ignored', () => {
      reviewed(underClaude);
      assert.deepEqual(brew.scheduled(), []);
      const reason = stop();
      assert.equal(reason?.kind === 'blocked' ? reason.stepId : undefined, 'taste');
      brew.accept({
        kind: 'answer',
        batchId: brew.batchId,
        by: 'ada',
        via: 'terminal',
        answers: [],
        findings: { fix: [], ignore: [1] },
      });
      assert.deepEqual(brew.scheduled(), ['gauge#2']);
      assert.deepEqual(brew.routeOf('gauge'), { from: 'mutants', why: 'findings' });
    });

    it('stops on survivors only a person can answer, with the Taster approving', () => {
      brew.until('mutants');
      brew.run('mutants', underClaude, {
        mutants: [{ ...survivor, file: '.claude/skills/x/run.ts' }],
      });
      brew.run('taste', approved);
      const reason = stop();
      assert.equal(reason?.kind === 'blocked' ? reason.stepId : undefined, 'mutants');
    });

    it("still sends the Taster's findings back when a person skips the round for the survivors", () => {
      reviewed(wrongCode);
      brew.run('gauge', noDisk);
      skip();
      assert.deepEqual(brew.scheduled(), ['implement#2']);
      assert.deepEqual(brew.routeOf('implement'), { from: 'taste', why: 'findings' });
    });

    it("still sends the Taster's findings back when a person skips a Gauger out of attempts in that round", () => {
      reviewed(wrongCode);
      usedUp('gauge');
      skip();
      assert.deepEqual(brew.scheduled(), ['implement#2']);
      assert.deepEqual(brew.routeOf('implement'), { from: 'taste', why: 'findings' });
    });

    it("sends the Taster's findings back when a person skips a Stuck Brett", () => {
      brew.until('mutants');
      brew.run('taste', wrongCode);
      brew.run('mutants', noDisk);
      skip();
      assert.deepEqual(brew.scheduled(), ['implement#2']);
      assert.deepEqual(brew.routeOf('implement'), { from: 'taste', why: 'findings' });
    });

    it('runs the Taster a Stuck Brett stopped once a person skips Brett, and sends its findings back', () => {
      brew.until('mutants');
      usedUp('mutants');
      skip();
      assert.deepEqual(brew.scheduled(), ['taste#2']);
      brew.run('taste', wrongCode);
      assert.deepEqual(brew.scheduled(), ['implement#2']);
      assert.deepEqual(brew.routeOf('implement'), { from: 'taste', why: 'findings' });
    });

    it('goes on past a skipped Brett once the Taster it ran again approves', () => {
      brew.until('mutants');
      brew.run('mutants', noDisk);
      skip();
      brew.run('taste', approved);
      assert.deepEqual(brew.scheduled(), ['open-pull-request#1']);
    });

    it('goes on past a skipped Brett whose Taster had approved', () => {
      brew.until('mutants');
      brew.run('taste', approved);
      brew.run('mutants', noDisk);
      skip();
      assert.deepEqual(brew.scheduled(), ['open-pull-request#1']);
    });

    it('leaves a skipped Brett out of a retry of the Taster', () => {
      brew.until('mutants');
      brew.run('mutants', noDisk);
      skip();
      brew.run('taste', noDisk);
      brew.accept({ kind: 'retry', batchId: brew.batchId, by: 'ada', via: 'terminal' });
      assert.deepEqual(brew.scheduled(), ['taste#3']);
    });

    it('sends the survivors back when a person skips a Stuck Taster', () => {
      reviewed(noDisk);
      skip();
      assert.deepEqual(brew.scheduled(), ['gauge#2']);
      assert.deepEqual(brew.routeOf('gauge'), { from: 'mutants', why: 'findings' });
    });

    it('runs the Brett a Stuck Taster stopped once a person skips the Taster, and sends the survivors back', () => {
      brew.until('mutants');
      usedUp('taste');
      skip();
      assert.deepEqual(brew.scheduled(), ['mutants#2']);
      lived();
      assert.deepEqual(brew.scheduled(), ['gauge#2']);
      assert.deepEqual(brew.routeOf('gauge'), { from: 'mutants', why: 'findings' });
    });

    it('goes on when a person skips both', () => {
      brew.until('mutants');
      brew.run('mutants', noDisk);
      skip();
      brew.run('taste', noDisk);
      skip();
      assert.deepEqual(brew.scheduled(), ['open-pull-request#1']);
    });

    it("sends survivors no round answered back when a person skips the fix of the Taster's findings", () => {
      for (const digit of ['2', '3', '4']) {
        brew.until('mutants');
        brew.run('mutants', done());
        brew.run('taste', wrongCode);
        brew.run('implement', done(), { tip: sha(digit) });
      }
      reviewed(wrongCode);
      brew.accept({
        kind: 'answer',
        batchId: brew.batchId,
        by: 'ada',
        via: 'terminal',
        answers: [],
        findings: { fix: [1], ignore: [] },
      });
      brew.run('implement', noDisk);
      const reason = stop();
      assert.equal(reason?.kind === 'blocked' ? reason.skipsTo : 'none', undefined);
      skip();
      assert.deepEqual(brew.scheduled(), ['gauge#2']);
    });

    it('stops on survivors only a person can answer once the findings beside them are ignored', () => {
      brew.until('mutants');
      brew.run('mutants', underClaude, {
        mutants: [{ ...survivor, file: '.claude/skills/x/run.ts' }],
      });
      brew.run('taste', underClaude);
      brew.accept({
        kind: 'answer',
        batchId: brew.batchId,
        by: 'ada',
        via: 'terminal',
        answers: [],
        findings: { fix: [], ignore: [1] },
      });
      const reason = stop();
      assert.equal(reason?.kind === 'blocked' ? reason.stepId : undefined, 'mutants');
    });

    it('runs the docs step and the Taster again when green merged a moved base in that round', () => {
      reviewed(approved);
      killed();
      brew.run('fine', done());
      brew.run('green', done(), { merged: sha('3') });
      assert.deepEqual(brew.scheduled(), ['docs#2']);
      brew.run('docs', done());
      assert.deepEqual(brew.scheduled(), ['mutants#2', 'taste#2']);
    });

    it("still sends the Taster's findings back when the Gauger dismissed every survivor with no commit", () => {
      reviewed(wrongCode);
      brew.run('gauge', done());
      brew.run('red', passesOnCode);
      brew.run('taste-tests', approved);
      assert.deepEqual(brew.scheduled(), ['implement#2']);
      assert.deepEqual(brew.routeOf('implement'), { from: 'taste', why: 'findings' });
    });

    it('sends no findings of a Taster that approved since, after a rewind to the red proof', () => {
      reviewed(wrongCode);
      killed();
      brew.run('implement', done(), { tip: sha('2') });
      brew.until('mutants');
      lived();
      brew.run('taste', approved);
      brew.run('open-pull-request', {
        kind: 'blocked',
        blockerKind: 'environment',
        summary: 'no network',
      });
      brew.accept({
        kind: 'rewind',
        batchId: brew.batchId,
        toStepId: 'red',
        by: 'ada',
        via: 'terminal',
        shas: { 'acme/api': sha('1') },
      });
      brew.run('red', done());
      brew.run('taste-tests', approved);
      assert.deepEqual(brew.scheduled(), ['implement#3']);
      assert.equal(brew.routeOf('implement'), undefined);
    });

    it('tells where the final Taster tasted in the merge brief, never where Brett ran after it', () => {
      reviewed(approved);
      killed();
      brew.run('fine', done());
      brew.run('green', done());
      brew.run('mutants', done());
      const { recipe } = brew;
      const batch = brew.batch();
      assert.ok(batch !== undefined);
      const ready = { pullRequest: PULL_REQUEST, head: sha('1'), checks: [], digest: '' };
      const line = tastedLine({ batch, recipe, ids: recipe?.steps ?? [] }, ready);
      assert.match(line, /^- Tasted at `cccccccc`; 0 fix rounds since\.$/);
    });

    it('runs only the Taster again when the Cellarman answered its findings with no commit', () => {
      brew.until('mutants');
      brew.run('mutants', done());
      brew.run('taste', wrongCode);
      brew.run('implement', done());
      assert.deepEqual(brew.scheduled(), ['taste#2']);
    });

    it('goes on after a green that failed past a survivor round, with the docs step and both again', () => {
      reviewed(approved);
      killed();
      brew.run('fine', done());
      brew.run('green', { kind: 'failed', retryable: false, reason: 'lint failed' });
      brew.run('implement', done(), { tip: sha('2') });
      brew.run('fine', done());
      brew.run('green', done());
      assert.deepEqual(brew.scheduled(), ['docs#2']);
    });
  });

  describe('with two rounds for survivors', () => {
    beforeEach(() => {
      brew.close();
      brew = deepBrew(2);
      brew.order();
    });

    /** Stuck in the Cellarman's round for the Taster, after a Gauger's round that ended `gauged`. */
    const stuckAfter = (gauged: Ending): void => {
      reviewed(wrongCode);
      brew.run('gauge', gauged);
      brew.run('red', passesOnCode);
      brew.run('taste-tests', approved);
      brew.run('implement', noDisk);
    };

    it('sends survivors the Gauger dismissed back no second time when a person skips the fix of the findings beside them', () => {
      const { file, line } = survivor;
      const why = 'ten gives ten either way';
      stuckAfter(done([{ disposition: 'dismissed', file, line, why }]));
      const reason = stop();
      assert.equal(reason?.kind === 'blocked' ? reason.skipsTo : 'none', 'open-pull-request');
      skip();
      assert.deepEqual(brew.scheduled(), ['open-pull-request#1']);
    });

    it('sends survivors the Gauger left unanswered back again after such a skip', () => {
      stuckAfter(done());
      skip();
      assert.deepEqual(brew.scheduled(), ['gauge#3']);
    });
  });

  describe('with test-first off', () => {
    beforeEach(() => {
      brew.append(testFirstOffPlan());
      brew.order({ parentBatchId: testFirstOffEntry.batchId, plan: testFirstOffEntry });
    });

    it("answers the survivors in the Cellarman's session, then the Taster's findings in the next", () => {
      reviewed(wrongCode);
      assert.deepEqual(brew.scheduled(), ['implement#2']);
      assert.equal(brew.routeOf('implement')?.from, 'mutants');
      brew.run('implement', done(), { tip: sha('1') });
      assert.deepEqual(brew.scheduled(), ['implement#3']);
      assert.deepEqual(brew.routeOf('implement'), { from: 'taste', why: 'findings' });
    });

    it('leaves findings about docs to the docs step when the round for the survivors committed', () => {
      reviewed(wrongDoc);
      brew.run('implement', done(), { tip: sha('1') });
      assert.deepEqual(brew.scheduled(), ['fine#2']);
    });

    it('sends findings about docs straight to the docs step when it committed nothing', () => {
      reviewed(wrongDoc);
      brew.run('implement', done());
      assert.deepEqual(brew.scheduled(), ['docs#2']);
    });
  });
});
