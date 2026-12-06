// The line `foedrum status` and the watch board start with when no serve drives the Brewery
// (ADR 1376), from the time a serve last recorded that it was alive. No process list is read, no
// process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { notRunningLine } from '../../src/cli/serve-seen.ts';

const NOW = new Date('2026-12-05T10:00:00.000Z');

describe('notRunningLine', () => {
  it('says no serve runs and when one was last seen, to the minute in UTC', () => {
    assert.equal(
      notRunningLine(new Date('2026-12-03T15:28:41.000Z'), NOW),
      'serve is not running (last seen 2026-12-03 15:28 UTC)',
    );
  });

  it('says no serve runs, without a time, when none was ever seen', () => {
    assert.equal(notRunningLine(undefined, NOW), 'serve is not running');
  });

  it('says nothing while a serve was seen a few seconds ago', () => {
    assert.equal(notRunningLine(new Date(NOW.getTime() - 10_000), NOW), undefined);
  });

  it('says nothing when a serve was seen at this very moment', () => {
    assert.equal(notRunningLine(NOW, NOW), undefined);
  });

  it('says nothing when the last heartbeat is just inside two minutes old', () => {
    assert.equal(notRunningLine(new Date(NOW.getTime() - 119_000), NOW), undefined);
  });

  it('says nothing when the last heartbeat is exactly two minutes old', () => {
    assert.equal(notRunningLine(new Date(NOW.getTime() - 120_000), NOW), undefined);
  });

  it('says no serve runs when the last heartbeat is just past two minutes old', () => {
    const seen = new Date(NOW.getTime() - 121_000);
    assert.equal(
      notRunningLine(seen, NOW),
      'serve is not running (last seen 2026-12-05 09:57 UTC)',
    );
  });

  it('says no serve runs when the last heartbeat is an hour old', () => {
    const seen = new Date(NOW.getTime() - 60 * 60_000);
    assert.equal(
      notRunningLine(seen, NOW),
      'serve is not running (last seen 2026-12-05 09:00 UTC)',
    );
  });
});
