// The guest brief finds the step that runs the system by what the recipe says it does, not by its
// id: a Brewery's recipe may name that step anything, and a plain check step may be named `run`.
// The effect runs over a fake code host: no process starts and nothing reaches GitHub.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import {
  type GuestBriefEffectsOptions,
  type GuestBriefHost,
  guestBriefEffects,
} from '../../src/engine/guest-brief.ts';
import type { Event, GravityReading } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { claimOrigin } from '../helpers/pull-request-claim.ts';

const batchId = 'web-12';
const startedAt = '2026-12-19T11:00:00.000Z';
const by = { by: 'ada', via: 'terminal' } as const;

const exited = (check: string | undefined, command: string, tail: string): GravityReading =>
  ({
    result: 'exited',
    durationMs: 5,
    ...(check === undefined ? {} : { check }),
    command,
    exitCode: 0,
    tail,
  }) as GravityReading;

/** The steps `checks` and `second`, each succeeded with its readings, then a person's post. */
const answered = (second: string, secondReading: GravityReading): Event[] => {
  const ran = (stepId: string, readings: GravityReading[]): Event[] => {
    const ref = { batchId, stepId, attempt: 1 };
    return [
      eventBuilders['step.scheduled'](ref),
      eventBuilders['step.started']({ ...ref, at: startedAt }),
      eventBuilders['step.finished']({
        ...ref,
        outcome: {
          kind: 'succeeded',
          output: { status: 'done', summary: 'Done', assumptions: [] },
        },
        readings,
      }),
    ];
  };
  return [
    eventBuilders['batch.ordered']({
      batchId,
      order: { issue: 12, repo: 'acme/web' },
      routeBy: '2026-12-31T00:00:00.000Z',
      claimedPullRequest: claimOrigin(),
    }),
    recipeChosenBy.label({ batchId, recipe: 'guest', reason: 'label' }),
    ...ran('checks', [exited('build', 'npm run build', 'built')]),
    ...ran(second, [secondReading]),
    eventBuilders['batch.stuck']({
      batchId,
      reason: { kind: 'guest_brief', stepId: second },
      options: ['answer', 'cancel'],
      remindAt: '2026-12-21T12:00:00.000Z',
      at: startedAt,
    }),
    eventBuilders['batch.resumed']({ batchId, ...by, action: 'answer' }),
    eventBuilders['batch.on_tap']({ batchId, pullRequests: [] }),
  ];
};

/** The one comment the brief makes once a person answered post, with `more` over the options. */
const briefOf = async (
  second: string,
  secondReading: GravityReading,
  more: Partial<GuestBriefEffectsOptions>,
): Promise<string> => {
  const comments: string[] = [];
  const host: GuestBriefHost = {
    hidden: async () => 'shown',
    hide: async () => 'hidden',
    find: async () => undefined,
    create: async (_repo, _number, body) => comments.push(body),
    title: async () => 'Bump left-pad from 1.0.0 to 1.1.0',
    changedFiles: async () => [{ path: 'package.json', lines: 4 }],
  };
  const recipes = fakeRecipes({
    guest: fakeRecipe({ steps: ['checks', second], checks: ['checks', second], pullRequests: [] }),
  });
  const effects = guestBriefEffects({ host, recipes, ...more });
  const [key] = effects.due(fold(answered(second, secondReading)), batchId);
  assert.ok(key !== undefined, 'no brief was due');
  await effects.target.apply(effectKey.encode(key));
  assert.equal(comments.length, 1);
  return comments[0] ?? '';
};

describe('the guest brief and the step that runs the system', () => {
  it('reads a step the recipe says runs the system as the system run, whatever its id', async () => {
    const body = await briefOf('demo', exited(undefined, 'npm run demo', 'demo finished'), {
      runsSystem: (recipe, stepId) => recipe === 'guest' && stepId === 'demo',
    });
    assert.match(body, /\*\*Ready to merge\.\*\*/);
    assert.match(body, /\*\*System run\*\*/);
    assert.ok(body.includes('demo finished'), body);
    // The system run has its own section, so it is no line of the checks.
    assert.doesNotMatch(body, /- `demo`/);
  });

  it('reads a plain check step named run as a check, not as the system run, when the recipe says it does not run the system', async () => {
    const body = await briefOf('run', exited('lint', 'npm run lint', ''), {
      runsSystem: () => false,
    });
    assert.doesNotMatch(body, /Ready to merge|Not ready/);
    assert.doesNotMatch(body, /System run/);
    assert.match(body, /- `run`: the check "lint" .* passed/);
  });
});
