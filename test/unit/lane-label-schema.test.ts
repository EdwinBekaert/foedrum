// LaneLabelName, RetiredLaneLabel and LaneLabelRevision (ADR 0154, ADR 0316): a regression test of
// what each accepts and refuses, parsed from synthetic revisions.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  LaneLabelName,
  LaneLabelRevision,
  RetiredLaneLabel,
} from '../../src/schemas/lane-label.ts';
import { refusesAt } from '../helpers/schema-refusals.ts';

const lanes = [
  'foedrum:ordered',
  'foedrum:brewing',
  'foedrum:conditioning',
  'foedrum:awaiting-approval',
  'foedrum:awaiting-answer',
  'foedrum:stuck',
  'foedrum:awaiting-merge',
  'foedrum:sub-orders',
];

describe('LaneLabelName', () => {
  it('holds the eight lane labels, in the order a batch moves through them', () => {
    assert.deepEqual(LaneLabelName.options, lanes);
  });

  for (const lane of lanes) {
    it(`accepts ${lane}`, () => {
      assert.equal(LaneLabelName.parse(lane), lane);
    });
  }

  refusesAt(LaneLabelName, [
    ['the retired on-tap label', 'foedrum:on-tap', []],
    ['a lane without the prefix', 'brewing', []],
    ['a lane in capitals', 'foedrum:Brewing', []],
    ['a foedrum label that is no lane', 'foedrum:unknown', []],
    ['an empty string', '', []],
    ['null', null, []],
  ]);
});

describe('RetiredLaneLabel', () => {
  it('holds only the on-tap label', () => {
    assert.deepEqual(RetiredLaneLabel.options, ['foedrum:on-tap']);
  });

  refusesAt(RetiredLaneLabel, [['a current lane label', 'foedrum:brewing', []]]);
});

describe('LaneLabelRevision', () => {
  for (const lane of lanes) {
    it(`accepts the label ${lane}`, () => {
      assert.deepEqual(LaneLabelRevision.parse({ label: lane }), { label: lane });
    });
  }

  it('accepts the retired on-tap label, which a revision still takes off', () => {
    assert.deepEqual(LaneLabelRevision.parse({ label: 'foedrum:on-tap' }), {
      label: 'foedrum:on-tap',
    });
  });

  it('accepts a null label, for lane labels taken off', () => {
    assert.deepEqual(LaneLabelRevision.parse({ label: null }), { label: null });
  });

  refusesAt(LaneLabelRevision, [
    ['a label that is no lane', { label: 'foedrum:unknown' }, ['label']],
    ['an empty label', { label: '' }, ['label']],
    ['a missing label', {}, ['label']],
    ['an undefined label', { label: undefined }, ['label']],
    ['an unknown field', { label: null, issue: 7 }, []],
    ['a bare string', 'foedrum:brewing', []],
  ]);
});
