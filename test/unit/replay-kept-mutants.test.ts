// `foedrum replay` lists each Brett attempt's mutants with their verdicts; a verdict a later round
// kept shows as kept, with the round that decided it (ADR 0441).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatReplay } from '../../src/cli/replay.ts';
import { fold } from '../../src/engine/fold.ts';
import { Event, type MutantRecord } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { notCovered } from '../helpers/not-covered.ts';

const deadlineAt = '2026-11-03T12:20:00.000Z';
const at = (attempt: number) => ({ batchId: '1-1', stepId: 'mutants', attempt });

/** A batch whose Brett step ran twice, the second attempt with `second` as its mutants. */
const replayOf = (second: MutantRecord[]): string => {
  const first: MutantRecord[] = [
    {
      file: 'src/add.mjs',
      line: 1,
      description: 'add subtracts',
      verdict: { kind: 'killed', by: 'adds two numbers' },
      durationMs: 0,
    },
  ];
  const events: Event[] = [
    eventBuilders['batch.ordered']({ batchId: '1-1', order: { issue: 1 }, routeBy: deadlineAt }),
    ...[1, 2].flatMap((attempt): Event[] => [
      eventBuilders['step.scheduled']({ ...at(attempt), deadlineAt }),
      eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...at(attempt) }),
      eventBuilders['step.finished']({
        at: '2026-10-15T12:00:00.000Z',
        ...at(attempt),
        outcome: { kind: 'succeeded', output: null },
        mutants: attempt === 1 ? first : second,
      }),
    ]),
  ].map((event) => Event.parse(event));
  const batch = fold(events).batches.get('1-1');
  assert.ok(batch);
  return formatReplay(
    batch,
    events.map((event, i) => ({ id: i + 1, event })),
  );
};

describe('foedrum replay, a Brett attempt that kept verdicts (ADR 0441)', () => {
  it('shows a kept verdict with the round that decided it, and one the attempt decided as before', () => {
    const replay = replayOf([
      {
        file: 'src/add.mjs',
        line: 2,
        description: 'add subtracts',
        verdict: { kind: 'killed', by: 'adds two numbers' },
        durationMs: 0,
        keptFrom: 1,
      },
      {
        file: 'src/add.mjs',
        line: 1,
        description: 'sub adds',
        original: 'export const sub = (a, b) => a - b;',
        replacement: 'export const sub = (a, b) => a + b;',
        verdict: { kind: 'survived' },
        durationMs: 0,
      },
    ]);
    assert.match(
      replay,
      /^ {4}src\/add\.mjs:2 add subtracts: killed by adds two numbers, kept from round 1 \(mutants#2\)$/m,
    );
    assert.match(replay, /^ {4}src\/add\.mjs:1 sub adds: survived \(mutants#2\)$/m);
    // The first attempt's own verdict is the one it decided.
    assert.match(
      replay,
      /^ {4}src\/add\.mjs:1 add subtracts: killed by adds two numbers \(mutants#1\)$/m,
    );
  });

  it('shows a mutant no test covers as not covered (ADR 0489)', () => {
    const replay = replayOf([
      {
        file: 'src/add.mjs',
        line: 2,
        description: 'clamp at ten',
        verdict: notCovered,
        durationMs: 0,
      },
    ]);
    assert.match(replay, /^ {4}src\/add\.mjs:2 clamp at ten: not covered \(mutants#2\)$/m);
  });
});
