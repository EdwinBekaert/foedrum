// The measuring check step of the split-batch recipe, as a step ends: the files the batch changed
// and the tasting comparison are injected, so the step's ending, the cases it sends back to the
// brewer once and the report it hands to the pull request are driven without a process. The
// decisions themselves are tasting-compare-text.test.ts's.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runTextMeasure, type TextMeasureEnd } from '../../src/checks/text-measure.ts';
import {
  ACCEPTANCE,
  ANSWER,
  BRIEF,
  CORRECTNESS,
  fake,
  IMPROVED,
  KEYS,
  NEVER,
  ROUTE,
  type Script,
} from '../helpers/text-comparison.ts';

/** The new text finds every defect of both cases; the old finds the route one in two runs. */
const ALL: Script = {
  old: { 'stale-list': [[ROUTE], [ROUTE], []] },
  new: {
    'stale-list': [
      [ROUTE, BRIEF],
      [ROUTE, BRIEF],
      [ROUTE, BRIEF],
    ],
    'answer-refusal': [[ANSWER], [], []],
  },
};

/** What the measuring of answer-refusal again finds, after the brewer tightened the text. */
const TIGHTENED: Script = { old: {}, new: { 'answer-refusal': [[ANSWER], [ANSWER], []] } };

const stepOver = (changed: readonly string[], script: Script) => {
  const { compare, calls } = fake(script);
  const attempt = (before?: TextMeasureEnd['measuring']) =>
    runTextMeasure(
      { changed: async () => changed, keys: async () => KEYS, compare, runs: 3 },
      before?.kind === 'measured' ? { before } : {},
    );
  return { attempt, calls };
};

describe('the measuring check step: what a batch of text ends with', () => {
  it('succeeds with the report, naming old and new, when the new text found every defect', async () => {
    const { attempt, calls } = stepOver([CORRECTNESS, ACCEPTANCE], ALL);
    const end = await attempt();
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
    assert.equal(end.measuring?.kind, 'measured');
    assert.deepEqual(calls.map(({ version }) => version).sort(), ['new', 'old']);
    assert.match(end.measurement ?? '', /^old\b[^\n]*\blowest\D*0\b[^\n]*\bhighest\D*1\b/im);
    assert.match(end.measurement ?? '', /^new\b[^\n]*\blowest\D*2\b[^\n]*\bhighest\D*3\b/im);
  });

  it('fails, routing to the brewer, naming the case the new text still misses', async () => {
    const { attempt } = stepOver([CORRECTNESS, ACCEPTANCE], IMPROVED);
    const end = await attempt();
    assert.ok(end.ending.kind === 'failed', JSON.stringify(end.ending));
    // A failure the recipe's onFail route reads: a retry of the same step would measure the same text.
    assert.equal(end.ending.retryable, false);
    assert.match(end.ending.reason, /answer-refusal/);
    assert.doesNotMatch(end.ending.reason, /stale-list/);
    assert.equal(
      end.measuring?.kind === 'measured' && end.measuring.missed.join(),
      'answer-refusal',
    );
  });

  it('succeeds in the round after the brewer tightened the text, measuring only the missed case again', async () => {
    const first = stepOver([CORRECTNESS, ACCEPTANCE], IMPROVED);
    const { measuring } = await first.attempt();
    assert.equal(measuring?.kind, 'measured');
    const again = stepOver([CORRECTNESS, ACCEPTANCE], TIGHTENED);
    const end = await again.attempt(measuring);
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
    assert.deepEqual(again.calls, [{ version: 'new', cases: ['answer-refusal'], runs: 3 }]);
    assert.match(end.measurement ?? '', /^new\b[^\n]*\blowest\D*2\b[^\n]*\bhighest\D*3\b/im);
  });

  it('still succeeds, to open the pull request, when the tightened text misses the case again', async () => {
    const first = stepOver([CORRECTNESS, ACCEPTANCE], IMPROVED);
    const { measuring } = await first.attempt();
    const again = stepOver([CORRECTNESS, ACCEPTANCE], NEVER);
    const end = await again.attempt(measuring);
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
    assert.equal(again.calls.length, 1);
    assert.equal(
      end.measuring?.kind === 'measured' && end.measuring.missed.join(),
      'answer-refusal',
    );
    assert.match(end.measurement ?? '', /^new\b/im);
  });

  it('succeeds, saying plainly the new text is not better, when it found no more than the old', async () => {
    const { attempt } = stepOver([CORRECTNESS], {
      old: {
        'stale-list': [
          [ROUTE, BRIEF],
          [ROUTE, BRIEF],
          [ROUTE, BRIEF],
        ],
      },
      new: {
        'stale-list': [
          [ROUTE, BRIEF],
          [ROUTE, BRIEF],
          [ROUTE, BRIEF],
        ],
      },
    });
    const end = await attempt();
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
    assert.match(end.measurement ?? '', /not better/i);
  });

  it('says nothing is not better when the new text found more', async () => {
    const { attempt } = stepOver([CORRECTNESS], ALL);
    const end = await attempt();
    assert.match(end.measurement ?? '', /lowest/);
    assert.doesNotMatch(end.measurement ?? '', /not better/i);
  });
});

describe('the measuring check step: text with no cases', () => {
  for (const file of ['defaults/brewers/cellarman.md', '.claude/skills/brew-last-call/SKILL.md']) {
    it(`succeeds without measuring, saying there are no cases, for ${file}`, async () => {
      const { attempt, calls } = stepOver([file], ALL);
      const end = await attempt();
      assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
      assert.equal(end.measuring?.kind, 'skipped');
      assert.match(end.measurement ?? '', /no cases/i);
      assert.equal(calls.length, 0);
    });
  }
});

describe('the measuring check step: a batch that changed more than text', () => {
  it('ends the batch before its pull request, naming the file, measuring nothing', async () => {
    const { attempt, calls } = stepOver([CORRECTNESS, 'src/engine/route.ts'], ALL);
    const end = await attempt();
    // No `onBlocked` route of the step's own: a blocked step leaves the batch stuck, not routed on.
    assert.ok(end.ending.kind === 'blocked', JSON.stringify(end.ending));
    assert.match(end.ending.summary, /src\/engine\/route\.ts/);
    assert.doesNotMatch(end.ending.summary, /correctness\.md/);
    assert.equal(end.measuring?.kind, 'stopped');
    assert.equal(calls.length, 0);
  });

  it('names the first files and says how many, in a summary of one bounded line, for a long list', async () => {
    const outside = Array.from({ length: 1_000 }, (_, n) => `src/generated/file-${n}.ts`);
    const { attempt, calls } = stepOver([CORRECTNESS, ...outside], ALL);
    const end = await attempt();
    assert.ok(end.ending.kind === 'blocked', JSON.stringify(end.ending));
    assert.match(end.ending.summary, /src\/generated\/file-0\.ts/);
    assert.match(end.ending.summary, /1,?000/);
    assert.ok(end.ending.summary.length <= 2_000, `${end.ending.summary.length}`);
    assert.doesNotMatch(end.ending.summary, /\n/);
    assert.equal(calls.length, 0);
  });
});

describe('the measuring check step: what the next attempt starts from', () => {
  const BOTH = ['stale-list', 'answer-refusal'];

  it('is the measuring that missed a case, as it is, for the round that tightens the text', async () => {
    const end = await stepOver([CORRECTNESS, ACCEPTANCE], IMPROVED).attempt();
    assert.ok(end.ending.kind === 'failed', JSON.stringify(end.ending));
    assert.ok(end.measuring?.kind === 'measured');
    assert.deepEqual(end.next, end.measuring);
    assert.deepEqual(end.next?.missed, ['answer-refusal']);
  });

  it('is the measuring that passed with every case open again, its records and counts kept', async () => {
    const end = await stepOver([CORRECTNESS, ACCEPTANCE], ALL).attempt();
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
    assert.ok(end.measuring?.kind === 'measured' && end.next !== undefined);
    assert.deepEqual(end.measuring.missed, []);
    assert.deepEqual(end.next.missed, BOTH);
    assert.deepEqual(end.next.cases, BOTH);
    assert.deepEqual(end.next.records, end.measuring.records);
    assert.deepEqual(end.next.old, end.measuring.old);
    assert.deepEqual(end.next.new, end.measuring.new);
  });

  it('is the measuring with every case open again also when the round after a miss ends the step', async () => {
    const first = await stepOver([CORRECTNESS, ACCEPTANCE], IMPROVED).attempt();
    assert.ok(first.next !== undefined);
    const { compare } = fake(NEVER);
    const end = await runTextMeasure(
      { changed: async () => [CORRECTNESS, ACCEPTANCE], keys: async () => KEYS, compare, runs: 3 },
      { before: first.next },
    );
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
    assert.deepEqual(end.measuring?.kind === 'measured' && end.measuring.missed, [
      'answer-refusal',
    ]);
    assert.deepEqual(end.next?.missed, BOTH);
  });

  it('is nothing for text with no cases, a batch that changed code, and a comparison that failed', async () => {
    const skipped = await stepOver(['defaults/brewers/cellarman.md'], ALL).attempt();
    assert.equal(skipped.measuring?.kind, 'skipped');
    assert.equal(skipped.next, undefined);
    const stopped = await stepOver([CORRECTNESS, 'src/engine/route.ts'], ALL).attempt();
    assert.equal(stopped.measuring?.kind, 'stopped');
    assert.equal(stopped.next, undefined);
    const failed = await runTextMeasure(
      {
        changed: async () => [CORRECTNESS],
        keys: async () => KEYS,
        compare: async () => {
          throw new Error('the scratch Brewery would not brew');
        },
        runs: 3,
      },
      {},
    );
    assert.equal(failed.ending.kind, 'failed');
    assert.equal(failed.next, undefined);
  });

  it('starts the round after a pass with the new text of every case, the old text’s records kept, and never sends it back', async () => {
    const passed = await stepOver([CORRECTNESS, ACCEPTANCE], ALL).attempt();
    assert.ok(passed.measuring?.kind === 'measured' && passed.next !== undefined);
    const end = await runTextMeasure(
      {
        changed: async () => [CORRECTNESS, ACCEPTANCE],
        keys: async () => KEYS,
        compare: fake(NEVER).compare,
        runs: 3,
      },
      { before: passed.next },
    );
    // The Taster or the auditor sent the batch back: the text may have changed, so each case is measured again.
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
    assert.ok(end.measuring?.kind === 'measured');
    assert.deepEqual(end.measuring.missed, BOTH);
    assert.deepEqual(end.measuring.records.old, passed.measuring.records.old);
    assert.deepEqual(end.measuring.old, passed.measuring.old);
    assert.deepEqual(end.measuring.new.perRun, [0, 0, 0]);
  });

  it('measures the new text of every case again in the round after a pass, and no old text', async () => {
    const passed = await stepOver([CORRECTNESS, ACCEPTANCE], ALL).attempt();
    assert.ok(passed.next !== undefined);
    const again = fake(NEVER);
    await runTextMeasure(
      {
        changed: async () => [CORRECTNESS, ACCEPTANCE],
        keys: async () => KEYS,
        compare: again.compare,
        runs: 3,
      },
      { before: passed.next },
    );
    assert.deepEqual(again.calls, [{ version: 'new', cases: BOTH, runs: 3 }]);
  });
});

describe('the measuring check step: what goes wrong', () => {
  it('fails to be tried again, with the comparison error as its reason, instead of throwing', async () => {
    const compare = async () => {
      throw new Error('the scratch Brewery would not brew');
    };
    const end = await runTextMeasure(
      { changed: async () => [CORRECTNESS], keys: async () => KEYS, compare, runs: 3 },
      {},
    );
    assert.ok(end.ending.kind === 'failed', JSON.stringify(end.ending));
    // The text is not at fault: the brewer is not asked to change it, so the step is tried again.
    assert.equal(end.ending.retryable, true);
    assert.match(end.ending.reason, /would not brew/);
    assert.equal(end.measurement, undefined);
  });

  it('fails to be tried again when the files the batch changed cannot be read, measuring nothing', async () => {
    const { compare, calls } = fake(ALL);
    const end = await runTextMeasure(
      {
        changed: async () => {
          throw new Error('git could not list the changed files');
        },
        keys: async () => KEYS,
        compare,
        runs: 3,
      },
      {},
    );
    assert.ok(end.ending.kind === 'failed', JSON.stringify(end.ending));
    assert.equal(end.ending.retryable, true);
    assert.match(end.ending.reason, /list the changed files/);
    assert.equal(calls.length, 0);
  });
});
