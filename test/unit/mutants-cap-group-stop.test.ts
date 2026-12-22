// A parallel group's findings stop is the stop of every child whose findings it lists: what a person
// decides there covers a blocking Brett step among them, though the stop names another child.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { mutantsCapEffects } from '../../src/engine/mutants-cap.ts';
import { pullRequestKey } from '../../src/engine/pull-request.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { done } from '../helpers/follow-on-endings.ts';
import { mutantsHost } from '../helpers/mutants-host.ts';
import { mutantRecord } from '../helpers/readings.ts';

const recipes = fakeRecipes({
  grouped: fakeRecipe({
    steps: ['implement', 'tasters'],
    groups: { tasters: ['taste', 'brett'] },
    blockingBrett: ['brett'],
    everyRound: ['brett'],
    routes: { taste: { findings: 'implement' }, brett: { findings: 'implement' } },
    maxRounds: 1,
  }),
});

const clamp = mutantRecord({ file: 'src/clamp.ts', line: 7, description: 'clamp at ten' });

const blockedOn = (file: string, why: string): Ending => ({
  kind: 'blocked',
  blockerKind: 'findings',
  summary: why,
  findings: [{ file, line: 7, severity: 'major', why, introduced: true, confidence: 1 }],
});

describe("a parallel group's stop and the survivors of its blocking Brett child (#2194)", () => {
  let store: EventStore;
  let log: CommandLog;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
  });
  afterEach(() => store.close());

  const accept = (command: Parameters<CommandLog['issue']>[0]): void => {
    const decision = log.issue(command, new Date('2026-12-20T09:00:00.000Z'));
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  /** The scheduled attempt of `stepId`, started and ended. */
  const run = (stepId: string, ending: Ending, mutants?: [typeof clamp]): void => {
    const attempts = log.state().batches.get('12-1')?.steps.get(stepId)?.attempts;
    const ref = { batchId: '12-1', stepId, attempt: Math.max(...(attempts?.keys() ?? [])) };
    const worktree = { repo: 'acme/web', path: '/w', branch: stepId, commit: 'c'.repeat(40) };
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({ at: '2026-12-20T08:00:00.000Z', ...ref, worktree }),
    });
    accept({ kind: 'finish', ...ref, ending, ...(mutants === undefined ? {} : { mutants }) });
  };
  const notesDue = (): number => {
    const effects = mutantsCapEffects({
      host: mutantsHost().host,
      recipes,
      subOrderLines: 1500,
    });
    return effects.due(log.state(), '12-1').length;
  };
  /**
   * `taste` is blocked twice and Brett the second time: the group's rounds are used up, and it
   * stops at `taste` with the findings of both.
   */
  const stuckWithBoth = (): void => {
    accept({ kind: 'order', batchId: '12-1', order: { issue: 12 } });
    accept({ kind: 'route', batchId: '12-1', recipe: 'grouped', reason: 'label', source: 'label' });
    const rename = blockedOn('src/name.ts', 'rename the helper');
    run('implement', done());
    run('taste', rename);
    run('brett', done());
    run('implement', done());
    run('taste', rename);
    run('brett', blockedOn(clamp.file, 'the tests let a mutant survive'), [clamp]);
    const lane = log.state().batches.get('12-1')?.lane;
    assert.ok(lane?.kind === 'stuck' && 'stepId' in lane.reason, JSON.stringify(lane));
    assert.equal(lane.reason.stepId, 'taste');
    accept({
      kind: 'record',
      event: eventBuilders['effect.applied']({
        key: effectKey.encode(pullRequestKey('12-1')),
        result: 'https://github.com/acme/web/pull/31',
      }),
    });
    assert.equal(notesDue(), 1, "Brett's survivor is noted until a person decides");
  };

  it('notes no survivor once a person answered ignore to the findings of the stop', () => {
    stuckWithBoth();
    accept({
      kind: 'answer',
      batchId: '12-1',
      answers: [],
      findings: { fix: [], ignore: [1, 2] },
      by: 'ann',
      via: 'terminal',
    });
    assert.equal(notesDue(), 0);
  });

  it('notes no survivor once a person skipped the stop', () => {
    stuckWithBoth();
    accept({ kind: 'skip', batchId: '12-1', by: 'ann', via: 'terminal' });
    assert.equal(notesDue(), 0);
  });
});
