// The one line a Stuck batch gets where the full text does not fit: on the
// `foedrum status` row, in serve's lasting line and on the `status --watch` board. It is the
// sentence of what happened, cut at about 120 characters, then `(foedrum stuck)`, where the rest is.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { lastingLines } from '../../src/cli/serve-lines.ts';
import { boardRow, statusRow } from '../../src/cli/status.ts';
import { formatStuck } from '../../src/cli/stuck.ts';
import { calledAs, orderName } from '../../src/engine/claim-orders.ts';
import type { Batch, State } from '../../src/engine/fold.ts';
import { findingsStopReason } from '../helpers/findings-stop.ts';
import {
  blockOf,
  caseOf,
  isOneLineOf,
  partsOf,
  type StuckCase,
  stateOf,
  stuckBatch,
  stuckCases,
} from '../helpers/stuck-reasons.ts';

// Before every time of the cases, so no sentence has an age after a time, as foedrum stuck's has none.
const at = new Date('2026-11-01T00:00:00.000Z');
const none: State = stateOf();

/** The sentence of what happened that `foedrum stuck` gives the batch. */
const sentenceOf = (state: State, batch: Batch): string => {
  const { happened } = partsOf(blockOf(formatStuck(state), batch.id));
  assert.ok(happened !== undefined && happened.length > 0, 'foedrum stuck says no what happened');
  return happened;
};

// The line of a proof held because its source issue changed, spread in so that the
// record type-checks before and after the union holds the kind.
const proofChangedWaits = { proof_changed: 'answer a question' };

/** What each reason waits for, in the few words every surface shows after "waiting for you". */
const WAITS: Readonly<Record<StuckCase['name'], string>> = {
  ...proofChangedWaits,
  needs_input: 'answer a question',
  blocked: 'look at a failure',
  attempts_exhausted: 'look at a failure',
  deadline_passed: 'look at a failure',
  waiting_for_session: 'open its session',
  failing: 'look at a failure',
  stalled: 'look at a failure',
  routing: 'look at a failure',
  pull_request_failed: 'look at a failure',
  plan_review: 'approve the plan',
  stopped: 'stopped by ann (retry or cancel)',
  order_changed: 'answer a question',
  head_moved: 'look at a failure',
  push_refused: 'answer a question',
  guest_brief: 'answer a question',
  sanitize: 'answer a question',
  broken_project: 'answer a question',
};

/**
 * A blocked batch whose summary makes the sentence `length` characters, as foedrum stuck says it.
 * `foedrum stuck` is read only to know how long the sentence is around the summary; what the
 * one line must say is checked against the fixtures, and the sentence itself by its facts in
 * stuck-text.test.ts.
 */
const blockedWithSentenceOf = (
  length: number,
): { batch: Batch; sentence: string; summary: string } => {
  const blocked = (summary: string): Batch =>
    stuckBatch({ kind: 'blocked', stepId: 'gauge', blockerKind: 'divergence', summary }, [
      'retry',
      'cancel',
    ]);
  const base = sentenceOf(stateOf(blocked('a')), blocked('a')).length;
  const summary = 'a'.repeat(Math.max(1, length - base + 1));
  const batch = blocked(summary);
  return { batch, sentence: sentenceOf(stateOf(batch), batch), summary };
};

/**
 * A blocked batch whose sentence is `length` code points, with an emoji (two UTF-16 units) as its
 * 119th: the last code point a cut at 120 keeps before its ellipsis, where a cut by UTF-16 units
 * lands in the middle of it.
 */
const blockedWithEmojiAtTheCut = (length: number): { batch: Batch; sentence: string } => {
  const blocked = (summary: string): Batch =>
    stuckBatch({ kind: 'blocked', stepId: 'gauge', blockerKind: 'divergence', summary }, [
      'retry',
      'cancel',
    ]);
  const before = Array.from(sentenceOf(stateOf(blocked('a')), blocked('a'))).length - 1;
  const summary = `${'a'.repeat(118 - before)}\u{1F600}${'b'.repeat(length - 119)}`;
  const batch = blocked(summary);
  return { batch, sentence: sentenceOf(stateOf(batch), batch) };
};

/** A pull request that failed three checks and four more, with no recorded cause: a long sentence. */
const failedChecksBatch = (): Batch =>
  stuckBatch(
    {
      kind: 'pull_request_failed',
      stepId: 'open-pull-request',
      pullRequest: 'https://github.com/acme/api/pull/12',
      head: 'c'.repeat(40),
      rounds: 2,
      failed: [
        { name: 'ci / unit tests on linux', conclusion: 'failure' },
        { name: 'ci / unit tests on windows', conclusion: 'failure' },
        { name: 'ci / lint', conclusion: 'timed_out' },
      ],
      more: 4,
    },
    ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
  );

/**
 * That a one line carries what its case's sentence names: its first fact always, and all of them
 * when it is not cut, so the line is the sentence of that stop and no other text that fits.
 */
const carriesFacts = (shown: string, each: StuckCase): void => {
  const [firstFact = ''] = each.facts;
  assert.ok(shown.includes(firstFact), `${shown} lacks ${firstFact}`);
  if (shown.includes('…')) return;
  for (const fact of each.facts) assert.ok(shown.includes(fact), `${shown} lacks ${fact}`);
};

const first = (lines: string[]): string => {
  assert.equal(lines.length, 1, lines.join('\n'));
  return lines[0] ?? '';
};

describe('the questions of a stop in foedrum stuck', () => {
  it('are one line each, options and recommendation included', () => {
    const batch = stuckBatch(
      {
        kind: 'needs_input',
        stepId: 'plan',
        questions: [
          {
            q: 'Which\ndatabase?',
            options: ['sql\nite', 'red\r\nis'],
            recommended: 'sql\nite',
            whyBlocking: 'the schema depends on it',
          },
        ],
      },
      ['answer', 'cancel'],
    );
    const lines = blockOf(formatStuck(stateOf(batch)), batch.id);
    const text = Array.isArray(lines) ? lines.join('\n') : String(lines);
    assert.ok(
      text.includes('  1. Which database? (sql ite, red is; recommended: sql ite)\n'),
      text,
    );
  });
});

describe('the one line of a Stuck batch (ADR 0467)', () => {
  describe('on the foedrum status row', () => {
    for (const each of stuckCases) {
      it(`for ${each.name}: its waiting words, the sentence of what happened and (foedrum stuck), with no reminder`, () => {
        const state = stateOf(each.batch);
        const [, , now, detail = ''] = statusRow(state, each.batch, new Map(), at);
        assert.equal(now, 'waiting for you');
        assert.ok(detail.startsWith(`${WAITS[each.name]}: `), detail);
        const rest = detail.slice(WAITS[each.name].length + 2);
        assert.equal(isOneLineOf(rest, sentenceOf(state, each.batch)), undefined, detail);
        carriesFacts(rest, each);
        assert.ok(!detail.includes('reminder'), detail);
      });
    }

    it('keeps the numbered open findings of a findings stop beside the line, as the row numbered them (ADR 0469)', () => {
      const batch = stuckBatch(findingsStopReason(), [
        'answer',
        'retry',
        'skip',
        'recipe',
        'rewind',
        'cancel',
      ]);
      const [, , , detail = ''] = statusRow(stateOf(batch), batch, new Map(), at);
      assert.ok(detail.includes('(foedrum stuck)'), detail);
      assert.ok(
        detail.includes(
          'open findings: 1. major in src/a.ts:3: the poll has no deadline; 2. minor in src/b.ts:9: the helper has a long name',
        ),
        detail,
      );
    });
  });

  describe('on the status --watch board', () => {
    for (const each of stuckCases) {
      it(`for ${each.name}: the sentence of what happened and (foedrum stuck) under the row, its waiting words in the row`, () => {
        const state = stateOf(each.batch);
        const { cells, message } = boardRow(state, each.batch, at);
        assert.equal(cells[0], 'waiting for you');
        assert.equal(cells[1], WAITS[each.name]);
        assert.equal(isOneLineOf(message, sentenceOf(state, each.batch)), undefined, message);
        carriesFacts(message, each);
        assert.ok(!message.includes('reminder'), message);
      });
    }
  });

  describe("in serve's lasting line", () => {
    for (const each of stuckCases) {
      it(`for ${each.name}: the order, that it is stuck, the sentence of what happened and (foedrum stuck), and no command`, () => {
        const state = stateOf(each.batch);
        const line = first(lastingLines(none, state));
        // The helper's batches have no recipe yet, so the recipe cell is `-`; one batch, so no padding.
        assert.equal(each.batch.recipe, undefined);
        const lead = `${orderName(state, each.batch)}  -  is stuck: `;
        assert.ok(line.startsWith(lead), line);
        const rest = line.slice(lead.length);
        assert.equal(isOneLineOf(rest, sentenceOf(state, each.batch)), undefined, line);
        carriesFacts(rest, each);
        assert.ok(!line.includes('to move it on'), line);
        assert.ok(!line.includes(`foedrum retry ${calledAs(state, each.batch)}`), line);
      });
    }

    it('keeps the numbered open findings of a findings stop in the line (ADR 0469)', () => {
      const batch = stuckBatch(findingsStopReason(), [
        'answer',
        'retry',
        'skip',
        'recipe',
        'rewind',
        'cancel',
      ]);
      const line = first(lastingLines(none, stateOf(batch)));
      assert.ok(line.includes('(foedrum stuck)'), line);
      assert.ok(
        line.includes(
          'open findings: 1. major in src/a.ts:3: the poll has no deadline; 2. minor in src/b.ts:9: the helper has a long name',
        ),
        line,
      );
    });
  });

  describe('its cut, on each of the three surfaces', () => {
    const long = () => blockedWithSentenceOf(300);
    const whole = () => blockedWithSentenceOf(110);
    // The two sentences either side of the limit: 120 is the last that is kept whole, 121 the first cut.
    const atLimit = () => blockedWithSentenceOf(120);
    const overLimit = () => blockedWithSentenceOf(121);
    const END = ' (foedrum stuck)';

    it('is made against a sentence much longer than 120 characters, one of 110, and the two either side of 120', () => {
      assert.equal(long().sentence.length, 300);
      assert.equal(whole().sentence.length, 110);
      assert.equal(atLimit().sentence.length, 120);
      assert.equal(overLimit().sentence.length, 121);
    });

    for (const [name, line] of [
      [
        'the foedrum status row',
        (b: Batch) =>
          (statusRow(stateOf(b), b, new Map(), at)[3] ?? '').replace(/^look at a failure: /, ''),
      ],
      ['the status --watch board', (b: Batch) => boardRow(stateOf(b), b, at).message],
      [
        'the lasting line of serve',
        (b: Batch) => first(lastingLines(none, stateOf(b))).replace(/^#41 {2}- {2}is stuck: /, ''),
      ],
    ] as const) {
      it(`cuts a long sentence at about 120 characters with an ellipsis before (foedrum stuck) on ${name}`, () => {
        const { batch, sentence } = long();
        const shown = line(batch);
        assert.equal(isOneLineOf(shown, sentence), undefined, shown);
        assert.ok(shown.includes('…'), shown);
        assert.ok(shown.length < 150, `${shown.length} characters: ${shown}`);
        assert.ok(shown.includes('gauge'), shown);
      });

      it(`keeps a sentence of 110 characters whole on ${name}`, () => {
        const { batch, sentence } = whole();
        const shown = line(batch);
        assert.equal(shown, `${sentence} (foedrum stuck)`);
        assert.ok(!shown.includes('…'), shown);
        assert.equal(shown.length, 110 + ' (foedrum stuck)'.length);
        assert.ok(shown.includes(whole().summary), shown);
        assert.ok(shown.includes('gauge'), shown);
      });

      it(`keeps a sentence of exactly 120 characters whole on ${name}`, () => {
        const { batch, sentence, summary } = atLimit();
        const shown = line(batch);
        assert.equal(shown, `${sentence} (foedrum stuck)`);
        assert.ok(!shown.includes('…'), shown);
        assert.ok(shown.includes(summary), shown);
      });

      it(`cuts a sentence of 121 characters so that the line before (foedrum stuck) is at most 120 characters, its ellipsis included, on ${name}`, () => {
        const { batch, sentence } = overLimit();
        const shown = line(batch);
        assert.ok(shown.endsWith(END), shown);
        const body = shown.slice(0, -END.length);
        assert.ok(body.endsWith('…'), shown);
        assert.ok(body.length <= 120, `${body.length} characters: ${shown}`);
        assert.ok(sentence.startsWith(body.slice(0, -1).trimEnd()), shown);
        assert.ok(shown.includes('gauge'), shown);
        assert.equal(isOneLineOf(shown, sentence), undefined, shown);
      });

      it(`keeps a sentence of exactly 120 code points whole on ${name}, though an emoji in it makes it 121 UTF-16 units`, () => {
        const { batch, sentence } = blockedWithEmojiAtTheCut(120);
        assert.equal(Array.from(sentence).length, 120);
        assert.equal(sentence.length, 121);
        assert.equal(line(batch), `${sentence} (foedrum stuck)`);
      });

      it(`cuts a sentence of 121 code points after its 119th, an emoji, never inside it, on ${name}`, () => {
        const { batch, sentence } = blockedWithEmojiAtTheCut(121);
        assert.equal(Array.from(sentence).length, 121);
        const kept = Array.from(sentence).slice(0, 119).join('');
        assert.ok(kept.endsWith('\u{1F600}'), kept);
        assert.equal(line(batch), `${kept}… (foedrum stuck)`);
      });

      it(`leads the cut line of a pull request that failed its checks with the failed checks, not its address, on ${name}`, () => {
        const batch = failedChecksBatch();
        const sentence = sentenceOf(stateOf(batch), batch);
        for (const check of ['unit tests on linux (failure)', 'unit tests on windows (failure)']) {
          assert.ok(sentence.includes(check), sentence);
        }
        assert.ok(sentence.includes('and 4 more'), sentence);
        const shown = line(batch);
        assert.ok(shown.startsWith('ci / unit tests on linux (failure)'), shown);
        assert.ok(shown.includes('…'), shown);
        assert.equal(isOneLineOf(shown, sentence), undefined, shown);
      });
    }

    it('keeps the short sentence of a stop whole, without an ellipsis', () => {
      const each = caseOf('routing');
      const state = stateOf(each.batch);
      const { message } = boardRow(state, each.batch, at);
      assert.equal(message, `${sentenceOf(state, each.batch)} (foedrum stuck)`);
      assert.ok(!message.includes('…'), message);
      carriesFacts(message, each);
    });
  });

  describe('a batch that is not Stuck', () => {
    const brewing: Batch = {
      id: '41-1',
      issue: 41,
      steps: new Map(),
      rewinds: [],
      lane: { kind: 'brewing' },
    };

    it('has no (foedrum stuck) on its row, its board line or serve: regression test', () => {
      const state = stateOf(brewing);
      const [, , , detail = ''] = statusRow(state, brewing, new Map(), at);
      assert.equal(detail, 'between steps');
      assert.equal(boardRow(state, brewing, at).message, '');
      assert.deepStrictEqual(lastingLines(none, state), []);
    });
  });
});
