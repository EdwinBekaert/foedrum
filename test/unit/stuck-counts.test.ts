// The counts block that ends `foedrum stuck --history`: for each fingerprint the store holds stops
// of, how many stops, in how many batches, how many a person resolved and how many of those worked,
// and under it each batch's number with its stops there. It is shown with no Stuck batch too, and a
// store with no stop adds nothing. Without --history one line counts the fingerprints instead.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatStuck } from '../../src/cli/stuck.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { orderEffects } from '../../src/engine/issue-claims.ts';
import { stopFingerprint } from '../../src/engine/stop-fingerprint.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import {
  blocked,
  deadline,
  ran,
  retried,
  rewoundTo,
  stopAt,
  stuck,
} from '../helpers/stop-events.ts';

/** The fingerprint of the stop of an implement step that failed, and of a missed plan deadline. */
const F = stopFingerprint(blocked('the tests fail'));
const G = stopFingerprint(deadline);

const ordered = (issue: number, batchId = `${issue}-1`): Event =>
  eventBuilders['batch.ordered']({ batchId, order: { issue }, routeBy: stopAt });

/**
 * Batch #57 stops at F twice: a person rewinds the first and the step fails again, a person retries
 * the second and the step succeeds. Two stops, both resolved, one worked.
 */
const fiftySeven = (): Event[] => [
  ordered(57),
  ...ran('implement', 1, { worked: false, batchId: '57-1' }),
  stuck(blocked('the tests fail'), '57-1'),
  rewoundTo('implement', '57-1'),
  ...ran('implement', 2, { worked: false, batchId: '57-1' }),
  stuck(blocked('two other tests fail'), '57-1'),
  retried('57-1'),
  ...ran('implement', 3, { retry: true, batchId: '57-1' }),
];

/** Batch #61 stops at F once, and the stop is open. */
const sixtyOneOpen = (): Event[] => [
  ordered(61),
  ...ran('implement', 1, { worked: false, batchId: '61-1' }),
  stuck(blocked('the tests fail'), '61-1'),
];

/** Batch #61 stops at F once, and a person retries it and the step succeeds. */
const sixtyOneWorked = (): Event[] => [
  ...sixtyOneOpen(),
  retried('61-1'),
  ...ran('implement', 2, { retry: true, batchId: '61-1' }),
];

/**
 * The claimed batch `web-12` of the target issue acme/web#12 stops at F once, and a person retries it
 * and the step succeeds.
 */
const claimedWeb = (): Event[] => [
  eventBuilders['batch.ordered']({
    batchId: 'web-12',
    order: { issue: 12, repo: 'acme/web' },
    routeBy: stopAt,
  }),
  ...ran('implement', 1, { worked: false, batchId: 'web-12' }),
  stuck(blocked('the tests fail'), 'web-12'),
  retried('web-12'),
  ...ran('implement', 2, { retry: true, batchId: 'web-12' }),
];

/** ... and the ledger records the Brewery issue #40 that the driver opened for it. */
const claimedWebOpened = (): Event[] => [
  ...claimedWeb(),
  eventBuilders['effect.applied']({
    key: effectKey.encode({ batchId: 'web-12', effect: orderEffects.open }),
    result: 40,
  }),
];

/** Batch #70 stops at a missed plan deadline, and a person rewinds it, with nothing after it yet. */
const seventyRewound = (): Event[] => [
  ordered(70),
  ...ran('plan', 1, { batchId: '70-1' }),
  stuck(deadline, '70-1'),
  rewoundTo('plan', '70-1'),
];

/** The lines of `foedrum stuck --history`, or of `foedrum stuck` when `history` is false. */
const linesOf = (events: readonly Event[], history = true): string[] =>
  formatStuck(fold([...events]), history)
    .trimEnd()
    .split('\n');

/** The line of fingerprint `key` in the counts block: the one that names it. */
const lineOf = (lines: readonly string[], key: string): number => {
  const at = lines.findIndex((line) => line.includes(key));
  assert.notEqual(at, -1, `no line names ${key}:\n${lines.join('\n')}`);
  return at;
};

/** What the block says under fingerprint `key`: the lines up to the line of the next one in `keys`. */
const underneath = (lines: readonly string[], key: string, keys: readonly string[]): string[] => {
  const from = lineOf(lines, key);
  const rest = lines.slice(from + 1);
  const next = rest.findIndex((line) =>
    keys.some((other) => other !== key && line.includes(other)),
  );
  return next === -1 ? rest : rest.slice(0, next);
};

describe('foedrum stuck ends with one line that counts the kinds of past stops', () => {
  it('puts the line after the marked batches, with a blank line between', () => {
    const lines = linesOf(
      [
        ...fiftySeven(),
        ...sixtyOneOpen(),
        ...seventyRewound(),
        eventBuilders['batch.failing']({ batchId: '57-1' }),
      ],
      false,
    );
    assert.equal(lines[0], '1 Stuck batch');
    assert.match(lines.at(-3) ?? '', /^57-1\b.*failing in drive/);
    assert.deepEqual(lines.slice(-2), ['', '2 kinds of past stops: foedrum stuck --history']);
  });

  it('counts one kind as one, with no Stuck batch too', () => {
    assert.deepEqual(linesOf([...fiftySeven(), ...sixtyOneWorked()], false), [
      'No Stuck batches.',
      '',
      '1 kind of past stops: foedrum stuck --history',
    ]);
  });
});

describe('foedrum stuck --history ends with the counts of stops by fingerprint', () => {
  it('says, for one fingerprint, its stops, batches, those a person resolved and those that worked', () => {
    const lines = linesOf([...fiftySeven(), ...sixtyOneOpen()]);
    assert.match(
      lines[lineOf(lines, F)] ?? '',
      /3 stops, 2 batches, 2 resolved by a person, 1 worked/,
    );
  });

  it('lists under the fingerprint each batch by its number, with its stops there', () => {
    const lines = linesOf([...fiftySeven(), ...sixtyOneOpen()]);
    const under = underneath(lines, F, [F]);
    assert.equal(under.length, 2, lines.join('\n'));
    assert.match(under[0] ?? '', /^\s*#57\b.*\b2 stops\b/);
    assert.match(under[1] ?? '', /^\s*#61\b.*\b1 stop\b/);
  });

  it('ends with the block, so its last line is the last batch under the last fingerprint', () => {
    const lines = linesOf([...fiftySeven(), ...sixtyOneOpen()]);
    assert.match(lines.at(-1) ?? '', /^\s*#61\b.*\b1 stop\b/);
  });

  it('shows the block with no Stuck batch too', () => {
    // Both batches are past their stops: #57 and #61 each succeeded after a retry.
    const lines = linesOf([...fiftySeven(), ...sixtyOneWorked()]);
    assert.equal(lines[0], 'No Stuck batches.');
    assert.match(
      lines[lineOf(lines, F)] ?? '',
      /3 stops, 2 batches, 3 resolved by a person, 2 worked/,
    );
    assert.match(lines.at(-1) ?? '', /^\s*#61\b.*\b1 stop\b/);
  });

  it('sets the block off from the Stuck batch above it with a blank line', () => {
    const lines = linesOf([...fiftySeven(), ...sixtyOneOpen()]);
    const at = lineOf(lines, F);
    assert.match(lines[at] ?? '', /3 stops, 2 batches/);
    assert.equal(lines[at - 1], '', lines.join('\n'));
  });

  it('puts the block after the marked batches, which it ends the output past', () => {
    // #61 is past its stop, and marked failing: its line comes below the Stuck count, above the block.
    const lines = linesOf([
      ...fiftySeven(),
      ...sixtyOneWorked(),
      eventBuilders['batch.failing']({ batchId: '61-1' }),
    ]);
    const marked = lines.findIndex((line) => /^61-1\b.*failing in drive/.test(line));
    assert.notEqual(marked, -1, lines.join('\n'));
    const at = lineOf(lines, F);
    assert.match(lines[at] ?? '', /3 stops, 2 batches/);
    assert.ok(marked < at, lines.join('\n'));
    assert.equal(lines[at - 1], '', lines.join('\n'));
    assert.match(lines.at(-1) ?? '', /^\s*#61\b.*\b1 stop\b/);
  });

  it('puts the block after the marked batches that follow a Stuck batch too', () => {
    // #61 is Stuck; #57 is past its stops, and marked failing: its line comes below the Stuck batch.
    const lines = linesOf([
      ...fiftySeven(),
      ...sixtyOneOpen(),
      eventBuilders['batch.failing']({ batchId: '57-1' }),
    ]);
    assert.equal(lines[0], '1 Stuck batch');
    const marked = lines.findIndex((line) => /^57-1\b.*failing in drive/.test(line));
    assert.notEqual(marked, -1, lines.join('\n'));
    const at = lineOf(lines, F);
    assert.match(lines[at] ?? '', /3 stops, 2 batches/);
    assert.ok(marked < at, lines.join('\n'));
    assert.equal(lines[at - 1], '', lines.join('\n'));
    assert.match(lines.at(-1) ?? '', /^\s*#61\b.*\b1 stop\b/);
  });

  it('counts each fingerprint on its own, with its own batches under it', () => {
    const lines = linesOf([...fiftySeven(), ...sixtyOneOpen(), ...seventyRewound()]);
    const keys = [F, G];
    assert.match(
      lines[lineOf(lines, F)] ?? '',
      /3 stops, 2 batches, 2 resolved by a person, 1 worked/,
    );
    assert.match(
      lines[lineOf(lines, G)] ?? '',
      /\b1 stop, 1 batch, 1 resolved by a person, 0 worked/,
    );
    assert.equal(underneath(lines, F, keys).length, 2, lines.join('\n'));
    assert.equal(underneath(lines, G, keys).length, 1, lines.join('\n'));
  });

  it('puts a batch only under the fingerprints it stopped with', () => {
    const lines = linesOf([...fiftySeven(), ...sixtyOneOpen(), ...seventyRewound()]);
    const keys = [F, G];
    const underF = underneath(lines, F, keys).join('\n');
    const underG = underneath(lines, G, keys).join('\n');
    assert.match(underF, /#57\b/);
    assert.match(underF, /#61\b/);
    assert.doesNotMatch(underF, /#70\b/);
    assert.match(underG, /#70\b.*\b1 stop\b/);
    assert.doesNotMatch(underG, /#57\b|#61\b/);
  });

  it('counts a resolution not yet known to work as resolved by a person and not as worked', () => {
    const lines = linesOf(seventyRewound());
    assert.match(
      lines[lineOf(lines, G)] ?? '',
      /\b1 stop, 1 batch, 1 resolved by a person, 0 worked/,
    );
  });

  it('counts a stop that is still open as a stop and as nothing else', () => {
    const lines = linesOf(sixtyOneOpen());
    assert.match(
      lines[lineOf(lines, F)] ?? '',
      /\b1 stop, 1 batch, 0 resolved by a person, 0 worked/,
    );
  });

  it('names a batch by the Brewery issue number, never by the id the store gives it', () => {
    // The second batch of issue 57: its store id is 57-2.
    const lines = linesOf([
      ordered(57, '57-2'),
      ...ran('implement', 1, { worked: false, batchId: '57-2' }),
      stuck(blocked('the tests fail'), '57-2'),
      retried('57-2'),
      ...ran('implement', 2, { retry: true, batchId: '57-2' }),
    ]);
    assert.equal(lines[0], 'No Stuck batches.');
    const under = underneath(lines, F, [F]);
    assert.match(under.join('\n'), /#57\b/);
    assert.ok(!lines.some((line) => line.includes('57-2')), lines.join('\n'));
  });

  it("names a claimed batch by its Brewery issue, never by the target issue's number", () => {
    // The target issue is acme/web#12; the Brewery issue the driver opened for it is #40.
    const lines = linesOf(claimedWebOpened());
    const under = underneath(lines, F, [F]);
    assert.equal(under.length, 1, lines.join('\n'));
    assert.match(under[0] ?? '', /^\s*#40\b.*\b1 stop\b/);
    assert.ok(!lines.some((line) => /(?<!\w)#12\b/.test(line)), lines.join('\n'));
  });

  it('names a claimed batch whose Brewery issue is not open yet by its target issue, with the alias', () => {
    const lines = linesOf(claimedWeb());
    const under = underneath(lines, F, [F]);
    assert.equal(under.length, 1, lines.join('\n'));
    assert.match(under[0] ?? '', /^\s*web#12\b.*\b1 stop\b/);
    assert.ok(!lines.some((line) => /(?<!\w)#12\b/.test(line)), lines.join('\n'));
  });
});

describe('foedrum stuck keeps what it printed before the counts (regression tests)', () => {
  it('prints only the line it always did when the store holds no stop (regression test)', () => {
    const text = formatStuck(fold([ordered(11), ordered(12)]));
    assert.equal(text, 'No Stuck batches.\n');
  });

  it('keeps the count of Stuck batches and the block of the Stuck batch at the start (regression test)', () => {
    const lines = linesOf([...fiftySeven(), ...sixtyOneOpen()]);
    assert.equal(lines[0], '1 Stuck batch');
    assert.equal(lines[1], '');
    assert.match(lines[2] ?? '', /^61-1 +#61 /);
    assert.ok(
      lines.some((line) => line.startsWith('  you decide:')),
      lines.join('\n'),
    );
  });
});
