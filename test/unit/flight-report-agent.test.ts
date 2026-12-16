// The Flight report writes its tasted entry into the default agent of defaults/models.jsonc, and
// leaves every other agent as it is (ADR 1597).

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { FlightRecord } from '../../scripts/flight/core.ts';
import { type TastedInputs, tastedOf } from '../../scripts/flight/report.ts';
import { parseJsonc } from '../../src/formats/jsonc.ts';
import { flightRecord, flightStep } from '../helpers/flight-records.ts';

const SWAP = { brewer: 'cellarman', model: 'claude-opus-5-5', effort: 'larger' } as const;
const sub = { kind: 'claude', models: { light: 'haiku' }, efforts: { small: 'low' } };
const api = { kind: 'claude', models: { light: 'sonnet' }, efforts: { small: 'medium' } };

/** Three runs of `setup`, all of which passed, with `flight` besides. */
const passing = (setup: string, flight: Partial<FlightRecord['flight']>): FlightRecord[] =>
  [1, 2, 3].map((run) => flightRecord(setup, run, flight));

const asShips = {
  models: { implement: ['claude-sonnet-5-5'], correctness: ['claude-sonnet-5-6'] },
};
const onOpus = {
  swap: SWAP,
  steps: [flightStep(300, 20)],
  models: { implement: ['claude-opus-5-5'], correctness: ['claude-sonnet-5-6'] },
};
const baseline = [...passing('quiz-rank', asShips), ...passing('post-slugs', asShips)];
const candidate = [...passing('quiz-rank', onOpus), ...passing('post-slugs', onOpus)];

/** The tasted entries the report writes into `modelsText`, by agent, or the error it throws. */
const tasted = (modelsText: string) => {
  const inputs: TastedInputs = {
    recipeText: (name) =>
      name === 'pint'
        ? readFileSync(
            join(import.meta.dirname, '..', '..', 'defaults', 'recipes', 'pint.jsonc'),
            'utf8',
          )
        : undefined,
    modelsText,
    today: new Date('2026-11-20T12:00:00Z'),
  };
  return tastedOf(baseline, candidate, 'The report.\n', inputs);
};

describe("the Flight report's tasted entry on the default agent (ADR 1597)", () => {
  it('writes the entry into claude_sub and leaves another agent as it is', () => {
    const result = tasted(JSON.stringify({ claude_api: api, claude_sub: sub }));
    assert.equal(result.kind, 'written', result.kind === 'not written' ? result.why : '');
    const written = result.kind === 'written' ? result.models : '{}';
    const agents = parseJsonc(written) as Record<string, { tasted?: { brewer: string }[] }>;
    assert.deepEqual(
      agents.claude_sub?.tasted?.map(({ brewer }) => brewer),
      ['cellarman'],
    );
    assert.deepEqual(agents.claude_api, { ...api, tasted: [] });
  });

  it('throws, naming the file and the agent, when defaults/models.jsonc has no claude_sub', () => {
    assert.throws(
      () => tasted(JSON.stringify({ claude_api: api })),
      /defaults\/models\.jsonc has no agent claude_sub/,
    );
  });
});
