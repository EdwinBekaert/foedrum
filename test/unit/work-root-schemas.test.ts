// BreweryMarker and DriverHolder, the files of a work root (ADR 0037): a regression test of what
// each accepts and refuses, parsed from synthetic files.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BreweryMarker, DriverHolder } from '../../src/schemas/work-root.ts';

const refuses = (
  schema: { safeParse: (value: unknown) => { success: boolean } },
  cases: [string, unknown][],
): void => {
  for (const [name, value] of cases) {
    it(`refuses ${name}`, () => {
      assert.equal(schema.safeParse(value).success, false);
    });
  }
};

describe('BreweryMarker', () => {
  const marker = { brewery: 'alice/brewery' };

  it('accepts a brewery, unchanged', () => {
    assert.deepEqual(BreweryMarker.parse(marker), marker);
  });

  refuses(BreweryMarker, [
    ['a brewery without an owner', { brewery: 'brewery' }],
    ['a brewery with a path beyond owner and name', { brewery: 'alice/brewery/extra' }],
    ['a brewery that is no string', { brewery: 7 }],
    ['a missing brewery', {}],
    ['an unknown field', { ...marker, pid: 1 }],
  ]);
});

describe('DriverHolder', () => {
  const holder = { pid: 4242, startedAt: '2026-10-23T09:00:00.000Z' };

  it('accepts a pid and a start time, unchanged', () => {
    assert.deepEqual(DriverHolder.parse(holder), holder);
  });

  refuses(DriverHolder, [
    ['pid 0', { ...holder, pid: 0 }],
    ['a negative pid', { ...holder, pid: -4 }],
    ['a fractional pid', { ...holder, pid: 1.5 }],
    ['a pid as a string', { ...holder, pid: '4242' }],
    ['a start time with an offset', { ...holder, startedAt: '2026-10-23T09:00:00+02:00' }],
    ['a start time that is no date', { ...holder, startedAt: 'yesterday' }],
    ['a missing pid', { startedAt: holder.startedAt }],
    ['a missing start time', { pid: 4242 }],
    ['an unknown field', { ...holder, host: 'laptop' }],
  ]);
});
