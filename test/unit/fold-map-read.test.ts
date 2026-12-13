// What the fold keeps for a rebuild (ADR 1797a): the map commits an attempt's prompt held, with its
// digests, and every system map entry by its base commit, which `systemMap` forgets once the base moves.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold, mapEntryKey } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { attemptReadEvent, eventBuilders } from '../helpers/events.ts';
import { mapEntryOf } from '../helpers/system-map.ts';

const at = '2026-10-15T09:00:30.000Z';
const base = { batchId: 'b1', stepId: 'plan', attempt: 1 };
const first = 'a'.repeat(40);
const second = 'b'.repeat(40);

const started: Event[] = [
  eventBuilders['batch.ordered']({
    batchId: 'b1',
    order: { issue: 100 },
    routeBy: '2026-12-31T00:00:00.000Z',
  }),
  eventBuilders['step.scheduled']({ ...base, deadlineAt: '2026-10-15T10:00:00.000Z' }),
  eventBuilders['step.started']({
    ...base,
    at,
    session: { id: 's1', agent: 'claude_sub', worktree: 'work/b1/plan' },
  }),
];

const readOf = (events: Event[]) => {
  const attempt = fold(events).batches.get('b1')?.steps.get('plan')?.attempts.get(1);
  return attempt?.phase === 'started' ? attempt.read : undefined;
};

describe('fold: the system map an attempt read (ADR 1797a)', () => {
  it('keeps the map commits an attempt.read names, beside its digests', () => {
    const maps = [{ repo: 'acme/api', commit: first }];
    assert.deepEqual(readOf([...started, attemptReadEvent({ ...base, at, maps })])?.maps, maps);
  });

  it('keeps no maps for an attempt.read that names none', () => {
    const read = readOf([...started, attemptReadEvent({ ...base, at })]);
    assert.ok(read !== undefined);
    assert.ok(!('maps' in read), JSON.stringify(read));
  });

  it('keeps every entry of a repository by its base commit, though the map holds the latest', () => {
    const state = fold([
      eventBuilders['system.mapped']({ repo: 'acme/API', commit: first, entry: mapEntryOf('old') }),
      eventBuilders['system.mapped']({
        repo: 'acme/api',
        commit: second,
        entry: mapEntryOf('new'),
      }),
    ]);
    assert.equal(state.systemMap.get('acme/api')?.commit, second);
    assert.deepEqual(
      [...(state.mapHistory ?? [])],
      [
        [`acme/api@${first}`, mapEntryOf('old')],
        [`acme/api@${second}`, mapEntryOf('new')],
      ],
    );
  });

  it('names the key of an entry by the repository in lower case and the commit', () => {
    assert.equal(mapEntryKey('Acme/API', first), `acme/api@${first}`);
  });

  it('holds no history before the first entry', () => {
    assert.equal(fold([]).mapHistory, undefined);
  });
});
