// What leads a batch's line in `foedrum serve`'s live lines (#1908): its Brewery issue, the issue it
// brews, its open pull request and its batch total as `foedrum status` reads it. Folded events, no
// process.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { liveLead } from '../../src/cli/live-lead.ts';
import type { BoardNames } from '../../src/cli/status-watch.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { type Batch, fold, type State } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

const T0 = Date.parse('2026-10-25T10:00:00.000Z');
const DEADLINE = '2026-10-26T12:00:00.000Z';
const ROUTE_BY = '2026-12-31T00:00:00.000Z';
const iso = (ms: number): string => new Date(ms).toISOString();

/** A Brewery of acme's, whose foedrum.jsonc gives acme/app the alias `app`. */
const names: BoardNames = { brewery: 'acme/brewery', aliases: new Map([['acme/app', 'app']]) };

const effectOf = (batchId: string, effect: string, result: unknown) =>
  eventBuilders['effect.applied']({ key: effectKey.encode({ batchId, effect }), result });

/** Attempt `attempt` of `stepId` of `batchId`, scheduled and started at `at`. */
const started = (batchId: string, stepId: string, attempt: number, at: number): Event[] => [
  eventBuilders['step.scheduled']({ batchId, stepId, attempt, deadlineAt: DEADLINE }),
  eventBuilders['step.started']({ batchId, stepId, attempt, at: iso(at) }),
];

/** That attempt ended at `at`, with `turns` turns, 2 denials and 1,500 tokens. */
const finished = (batchId: string, stepId: string, attempt: number, at: number): Event =>
  eventBuilders['step.finished']({
    batchId,
    stepId,
    attempt,
    at: iso(at),
    outcome: { kind: 'succeeded', output: {} },
    receipt: {
      complete: true,
      turns: 7,
      edits: 0,
      toolErrors: [],
      denied: [{ tool: 'Bash', count: 2, refused: [] }],
    },
    usage: { inputTokens: 100, outputTokens: 400, cacheReadTokens: 800, cacheWriteTokens: 200 },
  });

/** A batch that claimed acme/app#7 as `app-7`, ordered at T0, its order Brewery issue #45. */
const claimed: Event[] = [
  eventBuilders['batch.ordered']({
    batchId: 'app-7',
    order: { issue: 7, repo: 'acme/app' },
    routeBy: ROUTE_BY,
    at: iso(T0),
  }),
  effectOf('app-7', 'order.issue', 45),
  recipeChosenBy.label({ batchId: 'app-7', recipe: 'stout', reason: 'label' }),
];

const batchOf = (state: State, id: string): Batch => state.batches.get(id) ?? assert.fail(id);

describe('liveLead (#1908)', () => {
  it('leads with the Brewery issue, the issue it brews, its recipe, its pull request and its total: attempts, wall, turns, tokens and denied, each an amount and its unit (#1970)', () => {
    const state = fold([
      ...claimed,
      effectOf('app-7', 'pull_request', 'https://github.com/acme/app/pull/40'),
      ...started('app-7', 'implement', 1, T0 + 60_000),
      finished('app-7', 'implement', 1, T0 + 180_000),
    ]);
    assert.deepStrictEqual(
      liveLead(state, batchOf(state, 'app-7'), new Date(T0 + 600_000), names),
      [
        '#45',
        'app#7',
        'stout',
        'PR #40',
        { amount: '1', unit: 'attempt' },
        { amount: '3m 0s', unit: 'wall' },
        { amount: '7', unit: 'turns' },
        { amount: '1.5k', unit: 'tokens' },
        { amount: '2', unit: 'denied' },
      ],
    );
  });

  it('counts only the attempts that ended: one that runs adds no turns or tokens, and moves only the wall', () => {
    const state = fold([
      ...claimed,
      ...started('app-7', 'implement', 1, T0 + 60_000),
      finished('app-7', 'implement', 1, T0 + 180_000),
      ...started('app-7', 'review', 1, T0 + 200_000),
    ]);
    const at = (ms: number) => liveLead(state, batchOf(state, 'app-7'), new Date(T0 + ms), names);
    assert.deepStrictEqual(at(600_000).slice(4), [
      { amount: '1', unit: 'attempt' },
      { amount: '10m 0s', unit: 'wall' },
      { amount: '7', unit: 'turns' },
      { amount: '1.5k', unit: 'tokens' },
      { amount: '2', unit: 'denied' },
    ]);
    assert.deepStrictEqual(at(1_200_000)[5], { amount: '20m 0s', unit: 'wall' });
  });

  it('leaves blank what a Brewery issue has none of: another issue, a pull request, a total, and shows a dash for a recipe not chosen yet', () => {
    const state = fold([
      eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: ROUTE_BY }),
      ...started('12-1', 'implement', 1, T0),
    ]);
    assert.deepStrictEqual(liveLead(state, batchOf(state, '12-1'), new Date(T0), names), [
      '#12',
      '',
      '-',
      '',
      '',
      '',
      '',
      '',
      '',
    ]);
  });

  it("names a Brewery issue's pull request in the Brewery by its number alone", () => {
    const state = fold([
      eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: ROUTE_BY }),
      effectOf('12-1', 'pull_request', 'https://github.com/acme/brewery/pull/40'),
    ]);
    assert.deepStrictEqual(
      liveLead(state, batchOf(state, '12-1'), new Date(T0), names).slice(0, 4),
      ['#12', '', '-', 'PR #40'],
    );
  });

  it('names a claimed issue once, as the number, while its Brewery issue is not open', () => {
    const state = fold([claimed[0] as Event]);
    assert.deepStrictEqual(
      liveLead(state, batchOf(state, 'app-7'), new Date(T0), names).slice(0, 3),
      ['app#7', '', '-'],
    );
  });

  it('shows the recipe of a batch in a cell after its issue cells, whichever it is, as the batch has it now (#1970)', () => {
    const state = fold([
      ...claimed,
      recipeChosenBy.human({ batchId: 'app-7', recipe: 'deep-brew', reason: 'a person chose it' }),
    ]);
    assert.deepStrictEqual(
      liveLead(state, batchOf(state, 'app-7'), new Date(T0), names).slice(0, 3),
      ['#45', 'app#7', 'deep-brew'],
    );
  });
});
