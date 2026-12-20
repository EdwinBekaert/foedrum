// The walk-through of a stocktake, beyond what its input and its out doc schema pin: the most
// findings it lists and decides, the input a brewer file names being left out when the engine has
// none to give, and the out doc a walk-through attempt is read against, which holds the engineer to
// deciding each finding the input listed (docs/design/recipes/defaults.md). Fake runner and git: no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { inputsOf } from '../../src/brewers/attempt-inputs.ts';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { attemptLimits } from '../../src/brewers/attempt-session.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import {
  MOST_WALKED,
  walkedFindings,
  walkThroughText,
} from '../../src/engine/stocktake-decisions.ts';
import { readOutDoc } from '../../src/schemas/out-doc.ts';
import { claudeModels } from '../helpers/models.ts';
import { reported, stocked, WALK_BATCH, walkEvents } from '../helpers/stocktake-walk.ts';

describe('the most findings the walk-through lists (ADR 1881b)', () => {
  /** `count` minor findings, each less sure than the one before, given in the order of their numbers. */
  const minors = (count: number) =>
    Array.from({ length: count }, (_, n) =>
      reported(`m${n}`, { severity: 'minor', confidence: 1 - n / 1000 }),
    );

  it('lists all of exactly the most it may, and says nothing is left out', () => {
    const lines = walkThroughText(minors(MOST_WALKED)).split('\n');
    assert.equal(lines.length, MOST_WALKED);
    assert.match(lines.at(-1) ?? '', new RegExp(`^${MOST_WALKED}\\. minor `));
  });

  it('keeps the worst of more, even a blocker given last, and says how many it left out', () => {
    const surest = minors(MOST_WALKED - 1);
    const least = reported('LEAST', { severity: 'minor', confidence: 0.1 });
    const blocker = reported('BLOCKER', { severity: 'blocker', confidence: 0.2 });
    const given = [least, ...surest, blocker];
    const lines = walkThroughText(given).split('\n');
    assert.equal(lines.length, MOST_WALKED + 1);
    assert.match(lines[0] ?? '', /^1\. blocker .*BLOCKER/);
    assert.match(
      lines[MOST_WALKED - 1] ?? '',
      new RegExp(`^${MOST_WALKED}\\. minor .*m${MOST_WALKED - 2} `),
    );
    assert.match(
      lines[MOST_WALKED] ?? '',
      /^1 more open findings, the least severe, are not listed/,
    );
    assert.ok(!lines.some((text) => text.includes('LEAST')), 'the least severe was listed');
    assert.deepEqual(
      walkedFindings(given).map(({ what }) => what),
      lines.slice(0, MOST_WALKED).map((text) => /(?:BLOCKER|m\d+)/.exec(text)?.[0]),
    );
  });

  it('counts the findings left out as open ones only, never a refuted one', () => {
    const given = [
      ...minors(MOST_WALKED),
      reported('GONE', { refuted: true }),
      reported('LEAST', { severity: 'minor', confidence: 0.1 }),
    ];
    const last = walkThroughText(given).split('\n').at(-1) ?? '';
    assert.match(last, /^1 more open findings/);
  });

  it('lists five hundred open findings and leaves the five hundred and first out', () => {
    const given = minors(501);
    const lines = walkThroughText(given).split('\n');
    assert.equal(walkedFindings(given).length, 500);
    assert.equal(lines.length, 501);
    assert.match(lines[499] ?? '', /^500\. minor .*m499 /);
    assert.match(lines[500] ?? '', /^1 more open findings, the least severe, are not listed/);
    assert.ok(
      !lines.some((text) => text.includes('m500')),
      'the five hundred and first was listed',
    );
  });

  it('is set to five hundred findings', () => {
    assert.equal(MOST_WALKED, 500);
  });
});

describe('an input from the stocktake findings (ADR 1881b)', () => {
  const input = [{ name: 'findings', from: 'stocktake-findings', trusted: false as const }];
  const batch = () => {
    const found = fold(walkEvents([stocked('a')])).batches.get(WALK_BATCH);
    assert.ok(found !== undefined);
    return found;
  };
  const read = (walkThrough?: { commit: string; findings: string }) =>
    inputsOf(
      input,
      batch(),
      () => undefined,
      '/work/walk-through',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      walkThrough,
    );

  it('gives the engine’s text under the brewer’s name, and names the commit it was taken at', () => {
    const commit = ['f'.repeat(20), 'e'.repeat(20)].join('');
    assert.deepEqual(read({ commit, findings: '1. blocker src/a.ts:7 (x)' }), [
      {
        name: 'findings',
        source: { kind: 'stocktake-findings', commit },
        read: { kind: 'text', text: '1. blocker src/a.ts:7 (x)' },
      },
    ]);
  });

  it('leaves the input out when the engine has no findings to give', () => {
    assert.deepEqual(read(), []);
  });
});

describe('the out doc of a walk-through attempt (ADR 1881b)', () => {
  const noFiles = readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));
  const loaded = () => {
    const result = loadRecipes(noFiles);
    assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
    return result;
  };
  const walker = () => {
    const found = loaded().brewers.find('stocktake', 'walk-through');
    assert.ok(found !== undefined, 'the stocktake recipe has no walk-through step with a brewer');
    return found;
  };

  const order = {
    id: 'guard',
    title: 'Fix the guard',
    repo: 'acme/api',
    size: { lines: 100, mechanism: 'one guard' },
    doneWhen: ['the guard holds'],
    touches: [{ path: 'src/a.ts' }],
    dependencies: [],
    recipe: 'nip',
    why: 'one line',
    ready: true,
  };
  /** A done plan that decides findings 1 to `count`, the first a fix and the rest left. */
  const decidingTo = (count: number): string => {
    const decisions = Array.from({ length: count }, (_, n) => ({
      finding: n + 1,
      action: n === 0 ? 'fix' : 'leave',
      ...(n === 0 ? { order: 'guard' } : {}),
      why: `reason ${n + 1}`,
    }));
    const frontmatter = {
      status: 'done',
      summary: 'Walked',
      assumptions: [],
      subOrders: [order],
      decisions,
    };
    return `---\n${JSON.stringify(frontmatter)}\n---\n# Plan\n`;
  };

  it('is read against none of the findings when the attempt is given no count, and says it is readable by a person', () => {
    const limits = attemptLimits(walker().brewer, undefined, false, undefined, ['nip']);
    assert.equal(limits.readableBody, true);
    // No open finding: a decision for the first is one too many.
    const read = readOutDoc(decidingTo(1), limits.outDoc.schema);
    assert.equal(read.valid, false);
    assert.match(read.valid ? '' : read.reason, /decisions\[0\]\.finding/);
  });

  it('is read against the count of findings it was given, the recipes of type brew and the plan body', () => {
    const limits = attemptLimits(
      walker().brewer,
      undefined,
      false,
      undefined,
      ['nip'],
      undefined,
      [],
      2,
    );
    assert.equal(readOutDoc(decidingTo(2), limits.outDoc.schema).valid, true);
    assert.equal(readOutDoc(decidingTo(1), limits.outDoc.schema).valid, false);
    assert.equal(readOutDoc(decidingTo(3), limits.outDoc.schema).valid, false);
  });

  /** The limits of the walk-through of a stocktake that found `findings`, the sceptic refuting `refuted`. */
  const limitsFor = (findings: ReturnType<typeof stocked>[], refuted: string[] = []) => {
    const events = walkEvents(findings, refuted);
    const { brewers } = loaded();
    const plans = createAttemptPlans({
      state: () => fold(events),
      brewers,
      models: claudeModels({
        light: 'claude-haiku-5-5',
        standard: 'claude-sonnet-5-5',
        strong: 'claude-opus-5-5',
        extreme: 'claude-fable-5-1',
      }),
      repoTools: () => [],
      clone: (repo) => join('/clones', repo),
      sandbox: false,
      workRoot: join('/root'),
      env: { base: {}, forced: {} },
      platform: 'linux',
      orderText: async () => 'acme/api\n',
      orderComments: async () => [],
      git: async () => ({ code: 0, stdout: '', stderr: '' }),
      files: { read: () => ({ kind: 'missing' }), makeFolder: () => {} },
    });
    return plans.limits({ batchId: WALK_BATCH, stepId: 'walk-through', attempt: 1 });
  };

  it('asks for a decision for each open finding of the batch, never for a refuted one', () => {
    const found = [stocked('a'), stocked('b'), stocked('c')];
    const { outDoc } = limitsFor(found, ['b']);
    assert.equal(readOutDoc(decidingTo(2), outDoc.schema).valid, true);
    assert.equal(readOutDoc(decidingTo(3), outDoc.schema).valid, false);
    assert.equal(readOutDoc(decidingTo(1), outDoc.schema).valid, false);
  });

  it('asks for a decision for no more findings than the input lists', () => {
    const found = Array.from({ length: MOST_WALKED + 1 }, (_, n) => stocked(`f${n}`));
    const { outDoc } = limitsFor(found);
    assert.equal(readOutDoc(decidingTo(MOST_WALKED), outDoc.schema).valid, true);
    assert.equal(readOutDoc(decidingTo(MOST_WALKED + 1), outDoc.schema).valid, false);
  });
});
