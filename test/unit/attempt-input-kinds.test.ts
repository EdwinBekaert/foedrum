// Every kind of input an attempt may be given: left out while there is no value for it, and read
// with its own source once there is one.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  type InputsOptions,
  inputsOf,
  type PlannedInput,
} from '../../src/brewers/attempt-inputs.ts';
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

/** `inputsOf` of `inputs` for `of`, with no step's brewer and the options `more`. */
const plannedFor = (
  inputs: InputsOptions['inputs'],
  of: InputsOptions['batch'],
  more: Partial<InputsOptions> = {},
): PlannedInput[] =>
  inputsOf({ inputs, batch: of, stepBrewer: noBrewer, worktree: '/work', ...more });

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
  'plan-lenses',
  'first-plan-lines',
];

const text = (name: string, source: PlannedInput['source'], value: string): PlannedInput => ({
  name,
  source,
  read: { kind: 'text', text: value },
});

describe('inputsOf: each kind of input', () => {
  it('leaves out every kind that has no value', () => {
    assert.deepEqual(plannedFor(inputsFrom(...OPTIONAL), batch()), []);
  });

  it('reads each kind from the value given for it, and never adds the older tests', () => {
    const origin = { batchId: '7-1', stepId: 'plan', attempt: 2, entry: 'api' };
    const planned = plannedFor(
      inputsFrom(...OPTIONAL.filter((from) => from !== 'plan'), 'recipes', 'order'),
      { ...batch(), plan: origin },
      {
        planEntry: 'the entry',
        release: { releases: [{ repo: 'acme/lib', version: 'v1' }], text: 'released' },
        checks: { commit: 'c1', text: 'checked' },
        breweryIssue: 7,
        earlierSections: { attempt: 3, text: 'sections' },
        testLine: { repo: 'acme/api', command: { run: 'npm test', windows: 'npm.cmd test' } },
        testChanged: { repo: 'acme/api', base: 'b1', line: 'npm run changed' },
        learnings: { text: 'learned' },
        subOrderLines: 1200,
        orders: { text: 'ordered' },
        openPullRequests: { text: 'pulled' },
        recheck: { commit: 'r1', head: 'h1', findings: 'open', changedFiles: 'files' },
        walkThrough: { commit: 'w1', findings: 'walked' },
        docsPart: { repo: 'acme/api', since: 's1', text: 'pages' },
        hunters: [
          { field: 'security', lens: 'diff/security', classes: ['a', 'b'] },
          { field: 'tests', lens: 'diff/test-design' },
        ],
        subOrderMostLines: 2500,
        outside: { 'outside-questions': 'asked', 'outside-answers': 'answered' },
        planLenses: [{ name: 'plan/sizing', path: 'lenses/plan/sizing.md', text: 'sized\n' }],
        firstPlanLines: 1234,
      },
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
      text(
        'plan-lenses',
        { kind: 'lens', lens: 'plan/sizing', path: 'lenses/plan/sizing.md' },
        'sized\n',
      ),
      text('first-plan-lines', { kind: 'first-plan-lines' }, '1,234 changed lines'),
      text('recipes', { kind: 'recipes' }, ''),
      {
        name: 'order',
        source: { kind: 'issue-body', issue: 12, breweryIssue: 7 },
        read: { kind: 'order', issue: 12 },
      },
    ]);
  });

  it('reads several lenses as one input, each file a blank line apart', () => {
    const lenses = new Map(
      [
        { name: 'diff/security', path: 'lenses/diff/security.md', text: 'first\n' },
        { name: 'diff/tests', path: 'lenses/diff/tests.md', text: 'second' },
      ].map((lens) => [lens.name, lens]),
    );
    const planned = plannedFor(inputsFrom('lens:diff/security,diff/tests'), batch(), { lenses });
    assert.deepEqual(planned, [
      text(
        'lens:diff/security,diff/tests',
        {
          kind: 'lenses',
          lenses: [
            { lens: 'diff/security', path: 'lenses/diff/security.md' },
            { lens: 'diff/tests', path: 'lenses/diff/tests.md' },
          ],
        },
        'first\n\nsecond\n',
      ),
    ]);
  });

  it('leaves the changed files out of a recheck that lists none', () => {
    const planned = plannedFor(inputsFrom('earlier-findings', 'changed-files'), batch(), {
      recheck: { commit: 'r1', head: 'h1', findings: 'open' },
    });
    assert.deepEqual(
      planned.map(({ name }) => name),
      ['earlier-findings'],
    );
  });

  it('refuses a repositories input without repositories, and a group that is none', () => {
    assert.throws(
      () => plannedFor(inputsFrom('repositories'), batch()),
      /^Error: the input "repositories" has no repositories$/,
    );
    assert.throws(
      () => plannedFor(inputsFrom('group:taste'), batch()),
      /^Error: the input "group:taste" names step taste, which is no parallel group$/,
    );
  });

  it('leaves out a group the batch skipped, without asking for its steps', () => {
    const skipped = { ...batch(), skipped: new Set(['taste']) };
    assert.deepEqual(plannedFor(inputsFrom('group:taste'), skipped), []);
  });
});
