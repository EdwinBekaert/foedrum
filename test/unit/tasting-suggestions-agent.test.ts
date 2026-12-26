import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { modelsUsed } from '../../src/engine/tasting-suggestions.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

describe('modelsUsed: the agent of an attempt’s start', () => {
  const at = '2026-10-15T12:00:00.000Z';
  const deadlineAt = '2026-11-20T10:00:00.000Z';
  const ref = (attempt: number) => ({ batchId: 'b1', stepId: 'brew', attempt });
  const finished = (attempt: number): Event =>
    eventBuilders['step.finished']({
      at,
      ...ref(attempt),
      outcome: { kind: 'succeeded', output: null },
      program: { version: '2.1.301', model: 'claude-opus-5-6' },
    });

  it('lists an attempt whose start named a session and skips one whose start had none', () => {
    const events: Event[] = [
      recipeChosenBy.label({ batchId: 'b1', recipe: 'nip', reason: 'label' }),
      eventBuilders['step.scheduled']({ ...ref(1), deadlineAt }),
      eventBuilders['step.started']({ at, ...ref(1) }),
      finished(1),
      eventBuilders['step.scheduled']({ ...ref(2), deadlineAt }),
      eventBuilders['step.started']({
        at,
        ...ref(2),
        session: { id: '0f8fad5b-d9cb-469f-a165-708677289502', agent: 'claude_api', worktree: 'w' },
      }),
      finished(2),
    ];
    assert.deepEqual(
      modelsUsed(events).map(({ agent }) => agent),
      ['claude_api'],
    );
  });

  it('skips an attempt that finished with a report and never started', () => {
    const events: Event[] = [
      recipeChosenBy.label({ batchId: 'b1', recipe: 'nip', reason: 'label' }),
      eventBuilders['step.scheduled']({ ...ref(1), deadlineAt }),
      finished(1),
    ];
    assert.deepEqual(modelsUsed(events), []);
  });
});
