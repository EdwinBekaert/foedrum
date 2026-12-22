// What the report of a stocktake says (#1888), read from the batch's recorded steps alone: the
// repository, the commit and the lenses the first attempt recorded, the findings of each Stocktaker
// that ran, and the sceptic's answer to each. A step that has no out doc stops the report with its
// name.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { stocktakePlan } from '../../src/engine/stocktake.ts';
import { recordedKey } from '../../src/engine/stocktake-record.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

const batchId = '12-1';
const commit = 'a'.repeat(40);
const ref = { batchId, stepId: 'report', attempt: 1 };

type Finding = Record<string, string | number | boolean>;

const found = (what: string, more: Finding = {}): Finding => ({
  file: 'src/wait.ts',
  line: 13,
  severity: 'major',
  what,
  example: 'a peer that never answers holds the batch for ever',
  confidence: 0.8,
  ...more,
});

const output = (findings: Finding[]) => ({ status: 'done', summary: 'Took stock', findings });

/** The step `stepId` ran once and ended with `outcome`. */
const ran = (stepId: string, outcome: Extract<Event, { type: 'step.finished' }>['outcome']) => [
  eventBuilders['step.scheduled']({ batchId, stepId }),
  eventBuilders['step.started']({ batchId, stepId }),
  eventBuilders['step.finished']({ batchId, stepId, outcome }),
];

const succeeded = (stepId: string, findings: Finding[]) =>
  ran(stepId, { kind: 'succeeded', output: output(findings) });

/** The steps a record names, each with the lens it reads through. */
const through = (steps: readonly string[]) => steps.map((step) => ({ step, lens: `diff/${step}` }));

const recordedThrough = (steps: { step: string; lens: string }[]): Event =>
  eventBuilders['effect.applied']({
    key: effectKey.encode(recordedKey(batchId)),
    result: { repo: 'acme/web', commit, steps, earlier: null },
  });

const recorded = (steps: string[]): Event => recordedThrough(through(steps));

const stateOf = (events: Event[]) =>
  fold([
    eventBuilders['batch.ordered']({ batchId, order: { issue: 12 } }),
    recipeChosenBy.label({ batchId, recipe: 'stocktake', reason: 'label' }),
    ...events,
  ]);

describe('stocktakePlan: what the report says of a stocktake (#1888)', () => {
  const security = found('WHAT-security');
  const necessity = found('WHAT-necessity', { line: 20 });

  it('gives the findings of each lens that ran, as the sceptic answered them, with the batch’s record', () => {
    const state = stateOf([
      recorded(['security', 'necessity']),
      // The Stocktakers ended in the opposite order to the recorded steps.
      ...succeeded('necessity', [necessity]),
      ...succeeded('security', [security]),
      ...succeeded('refute', [
        { ...necessity, refuted: true, reason: 'src/guard.ts:7 checks it' },
        { ...security, refuted: false, reason: 'nothing rules it out' },
      ]),
    ]);
    const plan = stocktakePlan(state, ref);
    assert.deepEqual(
      { issue: plan.issue, repo: plan.repo, commit: plan.commit, lenses: plan.lenses },
      { issue: 12, repo: 'acme/web', commit, lenses: ['security', 'necessity'] },
    );
    assert.deepEqual(
      plan.findings.map(({ lens, what, refuted, reason }) => [lens, what, refuted, reason]),
      [
        ['diff/security', 'WHAT-security', false, 'nothing rules it out'],
        ['diff/necessity', 'WHAT-necessity', true, 'src/guard.ts:7 checks it'],
      ],
    );
    assert.deepEqual(
      plan.findings.map((each) => (each as { step?: string }).step),
      ['security', 'necessity'],
    );
  });

  it('gives each finding, new or rechecked, the recipe of the batch', () => {
    const earlier = {
      ...found('WHAT-earlier'),
      step: 'security',
      lens: 'diff/security',
      recipe: 'stocktake',
    };
    const state = stateOf([
      eventBuilders['effect.applied']({
        key: effectKey.encode(recordedKey(batchId)),
        result: {
          repo: 'acme/web',
          commit,
          steps: through(['security']),
          earlier: {
            commit: 'b'.repeat(40),
            findings: [{ ...earlier, refuted: false, fixed: false, reason: 'no check' }],
          },
        },
      }),
      ...succeeded('security', [security]),
      ...succeeded('refute', [{ ...security, refuted: false, reason: 'nothing rules it out' }]),
    ]);
    const findings = stocktakePlan(state, ref).findings as readonly object[];
    assert.deepEqual(
      findings.map((each) => Object.entries(each).find(([key]) => key === 'recipe')?.[1]),
      ['stocktake', 'stocktake'],
    );
  });

  it('reads no step of a lens the order left out', () => {
    const state = stateOf([
      recorded(['security']),
      ...succeeded('security', [security]),
      eventBuilders['step.skipped']({ batchId, stepId: 'necessity', when: 'lenses' }),
      ...succeeded('refute', [{ ...security, refuted: false, reason: 'nothing rules it out' }]),
    ]);
    assert.deepEqual(
      stocktakePlan(state, ref).findings.map(({ lens }) => lens),
      ['diff/security'],
    );
  });

  it('stops with the reason when the batch recorded no stocktake, or no batch is there', () => {
    assert.throws(() => stocktakePlan(stateOf([]), ref), /recorded no stocktake/);
    assert.throws(() => stocktakePlan(fold([]), ref), /recorded no stocktake/);
  });

  it('stops naming the Stocktaker that has no out doc, one that never ran or one that failed', () => {
    const answered = succeeded('refute', []);
    // The step's id is not its lens's name, as with a hunter, so the lens cannot stand in for it.
    const record = recordedThrough([{ step: 'paths', lens: 'diff/security' }]);
    assert.throws(
      () => stocktakePlan(stateOf([record, ...answered]), ref),
      /the Stocktaker of paths has no out doc/,
    );
    const failed = ran('paths', { kind: 'failed', retryable: false, reason: 'claude crashed' });
    assert.throws(
      () => stocktakePlan(stateOf([record, ...failed, ...answered]), ref),
      /the Stocktaker of paths has no out doc/,
    );
  });

  it('stops naming the sceptic when its out doc is not a refutation of each finding', () => {
    const state = stateOf([
      recorded(['security']),
      ...succeeded('security', [security]),
      // A finding the sceptic gave back with no `refuted`.
      ...succeeded('refute', [security]),
    ]);
    assert.throws(() => stocktakePlan(state, ref), /the stocktake's sceptic has no out doc/);
  });
});
