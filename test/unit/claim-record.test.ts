// ClaimRecord, the message of a claim ref's commit (ADR 0043): a regression test of what it accepts
// and refuses, parsed from synthetic records.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ClaimRecord } from '../../src/schemas/claim.ts';
import { refusesAt } from '../helpers/schema-refusals.ts';

const record = { brewery: 'alice/brewery', issue: 7, claimedAt: '2026-10-23T09:00:00.000Z' };

describe('ClaimRecord', () => {
  it('accepts a brewery, an issue and a claim time, unchanged', () => {
    assert.deepEqual(ClaimRecord.parse(record), record);
  });

  it('accepts a claim time without fractions of a second', () => {
    const plain = { ...record, claimedAt: '2026-10-23T09:00:00Z' };
    assert.deepEqual(ClaimRecord.parse(plain), plain);
  });

  refusesAt(ClaimRecord, [
    ['a brewery without an owner', { ...record, brewery: 'brewery' }, ['brewery']],
    ['a brewery that is no string', { ...record, brewery: 7 }, ['brewery']],
    ['issue 0', { ...record, issue: 0 }, ['issue']],
    ['a negative issue', { ...record, issue: -1 }, ['issue']],
    ['a fractional issue', { ...record, issue: 1.5 }, ['issue']],
    ['an issue as a string', { ...record, issue: '7' }, ['issue']],
    [
      'a claim time with an offset',
      { ...record, claimedAt: '2026-10-23T09:00:00+02:00' },
      ['claimedAt'],
    ],
    ['a claim time that is a date only', { ...record, claimedAt: '2026-10-23' }, ['claimedAt']],
    ['a missing brewery', { issue: 7, claimedAt: record.claimedAt }, ['brewery']],
    ['a missing issue', { brewery: record.brewery, claimedAt: record.claimedAt }, ['issue']],
    ['a missing claim time', { brewery: record.brewery, issue: 7 }, ['claimedAt']],
    ['an unknown field, such as a host name', { ...record, host: 'laptop' }, []],
    ['a list', [record.brewery, 7, record.claimedAt], []],
  ]);
});
