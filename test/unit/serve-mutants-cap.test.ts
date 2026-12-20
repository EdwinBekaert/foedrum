// What a blocking Brett step does when its mutants send-backs are used up (#2068), through
// `foedrum serve`'s wiring: the engine files one follow-up issue with the survivors that remain,
// notes it on the pull request, and goes on to the next step instead of leaving the batch Stuck.
// Fake scratch trees, a fake test command and a fake GitHub API: no process starts, no network.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { testGuidance } from '../helpers/brewery-files.ts';
import type { FakeApiIssue, FakeGitHubApi } from '../helpers/fake-github-api.ts';
import { mutantEdit } from '../helpers/mutant-edit.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { brewServed } from '../helpers/serve-brett-batch.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

// A mutant of the clamp that the fake test command never catches: it passes whatever the tree
// holds but a changed `add`.
const survivor = mutantEdit({
  line: 2,
  original: 'export const clamp = (n) => (n > 10 ? 10 : n);',
  replacement: 'export const clamp = (n) => (n >= 10 ? 10 : n);',
  description: 'clamp at ten',
});

/** The cellarman brews, a blocking Brett sends its survivors back to brew once, then `taste` runs. */
const recipe = JSON.stringify({
  name: 'tasting',
  type: 'brew',
  description: 'Brews an order, has a blocking Brett mutate it once more, then tastes it.',
  guidance: testGuidance,
  steps: [
    brewerStep('brew', 'cellarman', { model: 'light', effort: 'small' }),
    brewerStep('brett', 'brett', {
      model: 'standard',
      effort: 'moderate',
      blocking: true,
      onBlocked: { findings: { goto: 'brew', maxRounds: 1 } },
    }),
    brewerStep('taste', 'cellarman', { model: 'light', effort: 'small' }),
    { action: 'openPullRequest' },
  ],
  testFirst: false,
});

/** Brett proposes the survivor in each attempt `survives` says so for; every other step brews. */
const outputOf =
  (survives: (attempt: number) => boolean) => (ref: { stepId: string; attempt: number }) =>
    ref.stepId === 'brett'
      ? {
          status: 'done' as const,
          summary: 'Mutants',
          mutants: survives(ref.attempt) ? [survivor] : [],
        }
      : { status: 'done' as const, summary: 'Brewed', assumptions: [] };

/** The issues the engine opened with the intake label, in any repository the fake holds. */
const filedWithIntakeLabel = (api: FakeGitHubApi): FakeApiIssue[] =>
  Object.values(api.issues).flatMap((issues) =>
    issues.filter((issue) => issue.labels.includes('foedrum:brew')),
  );

describe('runServe: the mutants send-backs are used up (#2068)', () => {
  let dir: TempDir;
  let store: EventStore;

  beforeEach(() => {
    dir = makeTempDir('serve-mutants-cap');
    const inner = openSqliteEventStore(':memory:');
    store = { ...inner, close: () => {} };
  });
  afterEach(() => dir.remove());

  it('files a follow-up issue with the survivors when the mutants cap is reached', async () => {
    // Brett's survivor comes back in the round after the one send-back the step allows.
    const { api } = await brewServed(
      { dir, store },
      recipe,
      outputOf(() => true),
    );
    const filed = filedWithIntakeLabel(api);
    assert.equal(filed.length, 1, JSON.stringify(api.issues));
    const [followUp] = filed;
    assert.ok(followUp?.labels.includes('enhancement'), String(followUp?.labels));
    // The survivor by place, by the mutant and by the bug it plants.
    const text = followUp?.body ?? '';
    assert.match(text, /src\/add\.mjs:2/);
    assert.ok(text.includes('n >= 10'), text);
    assert.ok(text.includes('clamp at ten'), text);
    // The pull request that opens afterwards carries a note of it, in its body or a comment.
    const [pull] = api.pulls;
    assert.ok(pull !== undefined, 'no pull request opened');
    const comments = [...api.comments.entries()]
      .filter(([key]) => key === `${pull.repo}#${pull.number}`)
      .flatMap(([, list]) => list.map(({ body }) => body));
    const noted = [pull.body, ...comments].some((each) =>
      new RegExp(`#${followUp?.number}\\b`).test(each),
    );
    assert.ok(noted, `the pull request does not name follow-up #${followUp?.number}`);
  });

  it('goes on to taste after filing the follow-up, not Stuck', async () => {
    const { batch } = await brewServed(
      { dir, store },
      recipe,
      outputOf(() => true),
    );
    // One send-back, then the cap: brew and Brett ran twice each, and no round past the cap.
    assert.equal(batch.steps.get('brett')?.attempts.size, 2);
    assert.equal(batch.steps.get('brew')?.attempts.size, 2);
    const taste = batch.steps.get('taste')?.attempts.get(1);
    assert.equal(taste?.phase, 'finished');
    assert.equal(taste?.phase === 'finished' ? taste.outcome.kind : undefined, 'succeeded');
    assert.equal(batch.lane.kind, 'on_tap');
  });

  it('files no follow-up while a send-back is left or the survivors are gone (regression test)', async () => {
    // The survivor goes back to brew once, and Brett's second round proposes none.
    const { api, batch } = await brewServed(
      { dir, store },
      recipe,
      outputOf((attempt) => attempt === 1),
    );
    assert.deepStrictEqual(filedWithIntakeLabel(api), []);
    assert.equal(batch.steps.get('brett')?.attempts.size, 2);
    assert.equal(batch.lane.kind, 'on_tap');
  });
});
