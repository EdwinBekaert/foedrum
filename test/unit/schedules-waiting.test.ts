// The schedules of foedrum.jsonc beside what holds an entry back (#1893): `foedrum status` says an
// entry waits for its open issue instead of a time that never comes, and a machine whose zone ICU
// cannot read still gets the next time of an entry with `at` or `on`, in UTC.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  nextTime,
  type Schedule,
  type ScheduleIssue,
  scheduleLines,
  scheduleText,
} from '../../src/engine/schedules.ts';

const stocktake: Schedule = { recipe: 'stocktake', every: '7d' };

describe('scheduleLines and an entry whose last issue is open', () => {
  const now = new Date('2026-12-15T10:00:00.000Z');
  const issue = (
    schedule: Schedule,
    number: number,
    created: string,
    state: 'open' | 'closed',
  ): ScheduleIssue => ({ number, title: scheduleText(schedule).title, state, created });
  const listing = (issues: readonly ScheduleIssue[]) => ({ list: async () => issues });

  it('says it waits for that issue, however long ago its time passed', async () => {
    const issues = listing([issue(stocktake, 12, '2026-10-01T12:00:00.000Z', 'open')]);
    assert.deepEqual(await scheduleLines([stocktake], issues, now, 'UTC'), [
      'schedule stocktake every 7d: waits for #12 to close',
    ]);
  });

  it('gives a time for the entry whose newest issue is closed, though an older one is open', async () => {
    const issues = listing([
      issue(stocktake, 12, '2026-10-01T12:00:00.000Z', 'open'),
      issue(stocktake, 15, '2026-12-08T12:00:00.000Z', 'closed'),
    ]);
    assert.deepEqual(await scheduleLines([stocktake], issues, now, 'UTC'), [
      'schedule stocktake every 7d: next 2026-12-15 12:00 UTC',
    ]);
  });
});

describe('nextTime on a machine whose zone ICU cannot read', () => {
  const mondays: Schedule = { recipe: 'stocktake', every: '7d', on: 'mon', at: '09:00' };
  const last = new Date('2026-12-01T12:00:00.000Z');
  const now = new Date('2026-12-02T00:00:00.000Z');

  it('reads `on` and `at` in UTC', () => {
    assert.equal(
      nextTime(mondays, last, now, 'Etc/Unknown').toISOString(),
      '2026-12-14T09:00:00.000Z',
    );
  });

  it('reads them in the zone when ICU reads it', () => {
    assert.equal(
      nextTime(mondays, last, now, 'Europe/Brussels').toISOString(),
      '2026-12-14T08:00:00.000Z',
    );
  });
});
