// What a failed attempt and its retry are told when the commit scan found a tool attribution line:
// that it is no secret, and to leave the line out. Pure; no git runs.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { scanRetryOf } from '../../src/brewers/attempt-retries.ts';
import { scannedEnding } from '../../src/engine/brewer-runner.ts';
import { fold } from '../../src/engine/fold.ts';
import { scanAttribution } from '../../src/formats/commit-scan.ts';
import {
  retriedAttempt,
  roundRef,
  scheduledAttempt,
  startedAttempt,
} from '../helpers/commit-round-events.ts';
import { eventBuilders } from '../helpers/events.ts';

const SHA = 'a'.repeat(40);
const credits = scanAttribution(`\0${SHA}\nAdd a thing\n\nAssisted-by: Claude\n`);
const key = { commit: SHA, place: 'test/keys.test.ts', kind: 'GitHub token' };

/** The reason of the attempt the scan failed with `findings`, and what its retry is told. */
const told = (findings: typeof credits) => {
  const ending = scannedEnding(
    { kind: 'succeeded', output: null },
    { kind: 'scanned', findings },
    SHA,
  );
  assert.equal(ending.kind, 'failed');
  const batch = fold([
    eventBuilders['batch.ordered']({
      batchId: 'b1',
      order: { issue: 1 },
      routeBy: '2026-10-15T13:00:00.000Z',
    }),
    scheduledAttempt('gauge', 1),
    startedAttempt('gauge', 1, SHA),
    eventBuilders['step.finished']({ ...roundRef('gauge', 1), outcome: ending }),
    retriedAttempt('gauge', 2),
  ]).batches.get('b1');
  assert.ok(batch !== undefined);
  return { reason: ending.reason, retry: scanRetryOf(batch, roundRef('gauge', 2))?.text ?? '' };
};

describe('a commit scan that found a tool attribution line', () => {
  it('says the message credits a tool, and once to leave the line out, with no word of a secret', () => {
    const { reason, retry } = told(credits);

    assert.equal(
      reason,
      "the attempt's commit messages credit a tool as an author: commit aaaaaaaaaaaa, a tool attribution line in message",
    );
    assert.ok(retry.startsWith('The commit scan failed the attempt before this one'), retry);
    assert.equal(
      retry.match(/Leave each tool attribution line out of the commit message/g)?.length,
      1,
      retry,
    );
    assert.doesNotMatch(retry, /secret/);
  });

  it('keeps the words of a secret beside those of the line when the scan found both', () => {
    const { reason, retry } = told([key, ...credits]);

    assert.match(reason, /^the attempt's commits hold what looks like a secret/);
    assert.match(retry, /does not look like a secret/);
    assert.match(retry, /Leave each tool attribution line out of the commit message/);
  });

  it('names the line though more secrets than a reason names were found before it', () => {
    const keys = ['a', 'b', 'c'].map((name) => ({ ...key, place: `test/${name}.test.ts` }));

    const { retry } = told([...keys, ...credits]);

    assert.match(retry, /Leave each tool attribution line out of the commit message/);
  });

  it('says nothing of the line to a retry after a secret alone', () => {
    assert.doesNotMatch(told([key]).retry, /attribution/);
  });
});
