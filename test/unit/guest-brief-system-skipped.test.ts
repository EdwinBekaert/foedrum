// The guest brief of a proven Dependabot bump whose system run a person skipped: not ready, by whom
// it was skipped, since a skipped run did not pass. The build's `> name@version script` header lines
// are no warnings. The effect runs over a fake code host: no process starts and nothing reaches
// GitHub.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Ending } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { type GuestBriefHost, guestBriefEffects } from '../../src/engine/guest-brief.ts';
import type { Event, GravityReading } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { claimOrigin } from '../helpers/pull-request-claim.ts';

const batchId = 'web-12';
const startedAt = '2026-12-19T11:00:00.000Z';

const recipes = fakeRecipes({
  guest: fakeRecipe({
    steps: ['checks', 'run', 'taste'],
    checks: ['checks', 'run'],
    pullRequests: [],
  }),
});

type Output = Extract<Ending, { kind: 'succeeded' }>['output'];
const done: Output = { status: 'done', summary: 'Done', assumptions: [] };
const ref = (stepId: string) => ({ batchId, stepId, attempt: 1 }) as const;

const exited = (check: string, tail = ''): GravityReading =>
  ({
    result: 'exited',
    durationMs: 5,
    check,
    command: `npm run ${check}`,
    exitCode: 0,
    tail,
  }) as GravityReading;

const checksRan = (buildTail = ''): Event[] => [
  eventBuilders['batch.ordered']({
    batchId,
    order: { issue: 12, repo: 'acme/web' },
    routeBy: '2026-12-31T00:00:00.000Z',
    claimedPullRequest: claimOrigin(),
  }),
  recipeChosenBy.label({ batchId, recipe: 'guest', reason: 'label' }),
  eventBuilders['step.scheduled'](ref('checks')),
  eventBuilders['step.started']({ ...ref('checks'), at: startedAt }),
  eventBuilders['step.finished']({
    ...ref('checks'),
    outcome: { kind: 'succeeded', output: done },
    readings: ['build', 'typecheck', 'lint', 'format', 'test'].map((name) =>
      exited(name, name === 'build' ? buildTail : ''),
    ),
  }),
];

/** A bump whose run step failed at its first attempt and was skipped by `skipper`, as a person's skip. */
const skippedRun = (skipper: string, buildTail = ''): Event[] => [
  ...checksRan(buildTail),
  eventBuilders['step.scheduled'](ref('run')),
  eventBuilders['step.started']({ ...ref('run'), at: startedAt }),
  eventBuilders['step.finished']({
    ...ref('run'),
    outcome: { kind: 'failed', retryable: false, reason: 'the environment is not safe to run in' },
  }),
  eventBuilders['batch.stuck']({
    batchId,
    reason: {
      kind: 'blocked',
      stepId: 'run',
      blockerKind: 'environment',
      summary: 'the environment is not safe to run in',
    },
    options: ['retry', 'skip', 'cancel'],
    remindAt: '2026-12-21T12:00:00.000Z',
    at: startedAt,
  }),
  eventBuilders['batch.resumed']({ batchId, by: skipper, via: 'terminal', action: 'skip' }),
  eventBuilders['step.skipped']({ batchId, stepId: 'taste', when: 'dependabot' }),
  eventBuilders['step.scheduled'](ref('taste')),
  eventBuilders['step.started']({ ...ref('taste'), at: startedAt }),
  eventBuilders['step.finished']({
    ...ref('taste'),
    outcome: { kind: 'succeeded', output: done },
  }),
  eventBuilders['batch.stuck']({
    batchId,
    reason: { kind: 'guest_brief', stepId: 'taste' },
    options: ['answer', 'cancel'],
    remindAt: '2026-12-21T12:00:00.000Z',
    at: startedAt,
  }),
  eventBuilders['batch.resumed']({ batchId, by: 'ada', via: 'terminal', action: 'answer' }),
  eventBuilders['batch.on_tap']({ batchId, pullRequests: [] }),
];

/** The comment the brief makes of `events`. */
const briefOf = async (events: Event[]): Promise<string> => {
  const comments: string[] = [];
  const host: GuestBriefHost = {
    hidden: async () => 'shown',
    hide: async () => 'hidden',
    find: async () => undefined,
    create: async (_repo, _number, body) => comments.push(body),
    title: async () => 'Bump left-pad from 1.0.0 to 1.1.0',
    changedFiles: async () => [{ path: 'package.json', lines: 4 }],
  };
  const effects = guestBriefEffects({ host, recipes });
  for (const key of effects.due(fold(events), batchId)) {
    await effects.target.apply(effectKey.encode(key));
  }
  assert.equal(comments.length, 1);
  return comments[0] ?? '';
};

describe('the guest brief of a bump whose system run a person skipped', () => {
  it('says not ready and by whom the system run was skipped', async () => {
    const body = await briefOf(skippedRun('ada'));
    assert.match(body, /\*\*Not ready\.\*\* the system run was skipped by ada\./);
    assert.doesNotMatch(body, /Ready to merge/);
  });

  it('names the person who skipped, not the one who answered the brief', async () => {
    const body = await briefOf(skippedRun('grace'));
    assert.match(body, /was skipped by grace\./);
    assert.doesNotMatch(body, /skipped by ada/);
  });

  it('leaves the build’s npm script headers out of its warnings and keeps its warnings', async () => {
    const body = await briefOf(
      skippedRun('ada', '\n> left-pad@1.0.0 build\n> tsc\n\nwarn deprecated left-pad@1.0.0\n'),
    );
    assert.match(body, /Build warnings/);
    assert.ok(body.includes('warn deprecated left-pad@1.0.0'), body);
    assert.doesNotMatch(body, /left-pad@1\.0\.0 build/);
    assert.doesNotMatch(body, /- &gt; tsc|- > tsc/);
  });
});
