// Every kind of input an attempt may be given: left out while there is no value for it, and read
// with its own source once there is one.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { inputsOf, type PlannedInput } from '../../src/brewers/attempt-inputs.ts';
import { fold } from '../../src/engine/fold.ts';
import type { StepBrewer } from '../../src/engine/recipe-files.ts';
import { eventBuilders } from '../helpers/events.ts';

const batch = () => {
  const found = fold([
    eventBuilders['batch.ordered']({
      batchId: '12-1',
      order: { issue: 12 },
      routeBy: '2026-10-17T13:00:00.000Z',
    }),
  ]).batches.get('12-1');
  assert.ok(found !== undefined);
  return found;
};

const noBrewer = (): StepBrewer | undefined => undefined;

/** The inputs named after the kind each is from. */
const inputsFrom = (...kinds: string[]) =>
  kinds.map((from) => ({ name: from, from, trusted: false as const }));

const OPTIONAL = [
  'plan',
  'plan-entry',
  'release',
  'checks',
  'earlier-sections',
  'test-line',
  'test-changed',
  'learnings',
  'sub-order-lines',
  'sub-order-most-lines',
  'orders',
  'open-pull-requests',
  'earlier-findings',
  'changed-files',
  'stocktake-findings',
  'docs-part',
  'hunters',
  'outside-questions',
  'outside-answers',
  'older-tests',
];

const text = (name: string, source: PlannedInput['source'], value: string): PlannedInput => ({
  name,
  source,
  read: { kind: 'text', text: value },
});

describe('inputsOf: each kind of input', () => {
  it('leaves out every kind that has no value', () => {
    assert.deepEqual(inputsOf(inputsFrom(...OPTIONAL), batch(), noBrewer, '/work'), []);
  });

  it('reads each kind from the value given for it, and never adds the older tests', () => {
    const origin = { batchId: '7-1', stepId: 'plan', attempt: 2, entry: 'api' };
    const planned = inputsOf(
      inputsFrom(...OPTIONAL.filter((from) => from !== 'plan'), 'recipes', 'order'),
      { ...batch(), plan: origin },
      noBrewer,
      '/work',
      new Map(),
      undefined,
      [],
      false,
      'the entry',
      { releases: [{ repo: 'acme/lib', version: 'v1' }], text: 'released' },
      undefined,
      { commit: 'c1', text: 'checked' },
      7,
      { attempt: 3, text: 'sections' },
      { repo: 'acme/api', command: { run: 'npm test', windows: 'npm.cmd test' } },
      { repo: 'acme/api', base: 'b1', line: 'npm run changed' },
      { text: 'learned' },
      1200,
      { text: 'ordered' },
      { text: 'pulled' },
      { commit: 'r1', head: 'h1', findings: 'open', changedFiles: 'files' },
      { commit: 'w1', findings: 'walked' },
      { repo: 'acme/api', since: 's1', text: 'pages' },
      [
        { field: 'security', lens: 'diff/security', classes: ['a', 'b'] },
        { field: 'tests', lens: 'diff/test-design' },
      ],
      2500,
      undefined,
      { 'outside-questions': 'asked', 'outside-answers': 'answered' },
    );
    assert.deepEqual(planned, [
      text('plan-entry', { kind: 'plan-entry', origin }, 'the entry'),
      text(
        'release',
        { kind: 'release', issue: 12, releases: [{ repo: 'acme/lib', version: 'v1' }] },
        'released',
      ),
      text('checks', { kind: 'checks', commit: 'c1' }, 'checked'),
      text('earlier-sections', { kind: 'earlier-sections', attempt: 3 }, 'sections'),
      text(
        'test-line',
        { kind: 'test-line', repo: 'acme/api' },
        'run: npm test\nwindows: npm.cmd test',
      ),
      text(
        'test-changed',
        { kind: 'test-changed', repo: 'acme/api', base: 'b1' },
        'npm run changed',
      ),
      text('learnings', { kind: 'learnings' }, 'learned'),
      text('sub-order-lines', { kind: 'sub-order-lines' }, '1,200 changed lines'),
      text('sub-order-most-lines', { kind: 'sub-order-most-lines' }, '2,500 changed lines'),
      text('orders', { kind: 'orders' }, 'ordered'),
      text('open-pull-requests', { kind: 'open-pull-requests' }, 'pulled'),
      text('earlier-findings', { kind: 'earlier-findings', commit: 'r1' }, 'open'),
      text('changed-files', { kind: 'changed-files', since: 'r1', commit: 'h1' }, 'files'),
      text('stocktake-findings', { kind: 'stocktake-findings', commit: 'w1' }, 'walked'),
      text('docs-part', { kind: 'docs-part', repo: 'acme/api', since: 's1' }, 'pages'),
      text(
        'hunters',
        { kind: 'hunters', classed: true },
        'security: diff/security, classes: a; b\ntests: diff/test-design',
      ),
      text('outside-questions', { kind: 'outside-questions' }, 'asked'),
      text('outside-answers', { kind: 'outside-answers' }, 'answered'),
      text('recipes', { kind: 'recipes' }, ''),
      {
        name: 'order',
        source: { kind: 'issue-body', issue: 12, breweryIssue: 7 },
        read: { kind: 'order', issue: 12 },
      },
    ]);
  });

  it('leaves the changed files out of a recheck that lists none', () => {
    const planned = inputsOf(
      inputsFrom('earlier-findings', 'changed-files'),
      batch(),
      noBrewer,
      '/work',
      new Map(),
      undefined,
      [],
      false,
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
      { commit: 'r1', head: 'h1', findings: 'open' },
    );
    assert.deepEqual(
      planned.map(({ name }) => name),
      ['earlier-findings'],
    );
  });

  it('refuses a repositories input without repositories, and a group that is none', () => {
    assert.throws(
      () => inputsOf(inputsFrom('repositories'), batch(), noBrewer, '/work'),
      /^Error: the input "repositories" has no repositories$/,
    );
    assert.throws(
      () => inputsOf(inputsFrom('group:taste'), batch(), noBrewer, '/work'),
      /^Error: the input "group:taste" names step taste, which is no parallel group$/,
    );
  });

  it('leaves out a group the batch skipped, without asking for its steps', () => {
    const skipped = { ...batch(), skipped: new Set(['taste']) };
    assert.deepEqual(inputsOf(inputsFrom('group:taste'), skipped, noBrewer, '/work'), []);
  });
});
