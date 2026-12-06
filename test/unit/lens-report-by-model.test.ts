// `foedrum lenses` by model (ADR 0847), for what a lens's own steps leave out: the lenses a Taster
// runs together, what no event recorded, and attempts that did nothing to count.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { recipesRun } from '../../src/cli/brewer-report.ts';
import {
  formatLensModels,
  type LensModels,
  type LensSource,
  lensModels,
} from '../../src/cli/lens-report.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import {
  approved,
  attempt,
  blocked,
  failed,
  finding,
  kept,
  ordered,
  usage,
} from '../helpers/lens-events.ts';

const opus = 'claude-opus-5-5';
const sonnet = 'claude-sonnet-5-5';
const pair = ['diff/correctness', 'diff/security'];

// deep: acceptance reviews through one lens, taste through two lenses together, as deep-brew's does.
const source: LensSource = {
  lenses: [
    { name: 'diff/correctness', path: 'lenses/diff/correctness.md' },
    { name: 'diff/security', path: 'lenses/diff/security.md' },
  ],
  step: (recipe, stepId) => {
    if (recipe !== 'deep') return undefined;
    if (stepId === 'acceptance') return { lens: 'diff/correctness' };
    if (stepId === 'taste') return { lens: undefined, together: pair };
    return undefined;
  },
};
const split = (events: readonly Event[]): LensModels =>
  lensModels(fold(events), source, recipesRun(events));
const modelsOf = (made: LensModels, name: string) =>
  made.lenses.find((each) => each.name === name)?.models;

describe('lensModels of lenses run together (#847)', () => {
  const events = [
    ...ordered('b1', 1, 'deep'),
    ...attempt('b1', 'taste', 1, approved(), { model: sonnet, usage: usage(10, 20, 30, 40) }),
    ...attempt('b1', 'taste', 2, approved(), { model: opus, usage: usage(1, 2, 3, 4) }),
    ...attempt('b1', 'taste', 3, approved(), { model: opus, usage: usage(100, 0, 0, 0) }),
  ];

  it('splits the rounds and tokens of the shared row by model, in the order of the ids', () => {
    assert.deepStrictEqual(
      split(events).shared.map(({ lenses, models }) => ({
        lenses,
        models: models.map(({ model, rounds, usage: used }) => ({ model, rounds, used })),
      })),
      [
        {
          lenses: pair,
          models: [
            { model: opus, rounds: 2, used: usage(101, 2, 3, 4) },
            { model: sonnet, rounds: 1, used: usage(10, 20, 30, 40) },
          ],
        },
      ],
    );
  });

  it('prints the shared row under its models, after the lenses, whose tokens it leaves out', () => {
    assert.equal(
      formatLensModels(split(events)),
      [
        'By model:',
        'diff/correctness',
        `  ${opus}`,
        '    2 rounds, no findings',
        '    tokens: none reported',
        `  ${sonnet}`,
        '    1 round, no findings',
        '    tokens: none reported',
        'diff/security',
        `  ${opus}`,
        '    2 rounds, no findings',
        '    tokens: none reported',
        `  ${sonnet}`,
        '    1 round, no findings',
        '    tokens: none reported',
        '',
        'Lenses together, their tokens not split (ADR 0220):',
        'diff/correctness + diff/security',
        `  ${opus}`,
        '    2 rounds',
        '    tokens: 101 input, 2 output, 3 cache read, 4 cache write',
        `  ${sonnet}`,
        '    1 round',
        '    tokens: 10 input, 20 output, 30 cache read, 40 cache write',
        '',
      ].join('\n'),
    );
  });

  it('prints the shared row with no model recorded last, and nothing for one that never ran', () => {
    const unrecorded = [
      ...ordered('b1', 1, 'deep'),
      ...attempt('b1', 'taste', 1, approved(), { usage: usage(7, 0, 0, 0) }),
      ...attempt('b1', 'taste', 2, approved(), { model: opus }),
    ];
    assert.deepStrictEqual(
      split(unrecorded).shared[0]?.models.map(({ model }) => model),
      [opus, undefined],
    );
    assert.equal(split(ordered('b1', 1, 'deep')).shared.length, 0);
  });
});

describe('lensModels of what no event recorded (#847)', () => {
  it('counts a blocked round with no recorded findings, and the findings past the kept ones, under their model', () => {
    const events = [
      ...ordered('b1', 1, 'deep'),
      ...attempt('b1', 'acceptance', 1, blocked, { model: opus }),
      ...attempt('b1', 'acceptance', 2, blocked, {
        model: sonnet,
        findings: kept(3, finding('src/a.ts', 1)),
      }),
    ];
    const models = modelsOf(split(events), 'diff/correctness') ?? assert.fail();
    assert.deepStrictEqual(
      models.map(({ model, rounds, notRecorded }) => ({ model, rounds, notRecorded })),
      [
        { model: opus, rounds: 1, notRecorded: { rounds: 1, findings: 0 } },
        { model: sonnet, rounds: 1, notRecorded: { rounds: 0, findings: 3 } },
      ],
    );
    assert.equal(
      formatLensModels(split(events)),
      [
        'By model:',
        'diff/correctness',
        `  ${opus}`,
        '    1 round, no findings',
        '    not recorded: 1 round',
        '    tokens: none reported',
        `  ${sonnet}`,
        '    1 round, 1 finding: 1 major',
        '    ended: 1 open',
        '    not recorded: 3 findings',
        '    tokens: none reported',
        '',
      ].join('\n'),
    );
  });

  it('counts a finding of a lens no step of the recipe names as not recorded for each lens of its step, under the model of its round', () => {
    const events = [
      ...ordered('b1', 1, 'deep'),
      ...attempt('b1', 'taste', 1, blocked, {
        model: opus,
        findings: kept(0, finding('src/a.ts', 1, 'diff/style')),
      }),
    ];
    const made = split(events);
    for (const name of pair) {
      const [only, ...rest] = modelsOf(made, name) ?? assert.fail();
      assert.equal(only?.model, opus, name);
      assert.deepStrictEqual(only?.notRecorded, { rounds: 0, findings: 1 }, name);
      assert.equal(rest.length, 0, name);
    }
  });

  it('leaves out the not recorded counts of a model that has none', () => {
    const events = [...ordered('b1', 1, 'deep'), ...attempt('b1', 'acceptance', 1, approved())];
    assert.equal(modelsOf(split(events), 'diff/correctness')?.[0]?.notRecorded, undefined);
  });
});

describe('lensModels of an attempt that did nothing to count (#847)', () => {
  it('lists no model for a lens whose attempts have no round and reported no usage', () => {
    const events = [
      ...ordered('b1', 1, 'deep'),
      ...attempt('b1', 'acceptance', 1, failed),
      ...attempt('b1', 'acceptance', 2, failed, { model: opus }),
    ];
    assert.deepStrictEqual(modelsOf(split(events), 'diff/correctness'), []);
    assert.equal(formatLensModels(split(events)), '');
  });

  it('lists the model of a failed attempt that reported usage, as the attempt without usage is not', () => {
    const events = [
      ...ordered('b1', 1, 'deep'),
      ...attempt('b1', 'acceptance', 1, failed, { model: sonnet }),
      ...attempt('b1', 'acceptance', 2, failed, { model: opus, usage: usage(5, 6, 7, 8) }),
    ];
    assert.deepStrictEqual(
      modelsOf(split(events), 'diff/correctness')?.map(({ model }) => model),
      [opus],
    );
  });
});
