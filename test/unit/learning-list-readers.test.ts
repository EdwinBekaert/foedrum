// Who may read what a repitch list quotes of a person's lesson: the list's question goes to the
// Brewery issue's status comment, so it quotes a lesson only where the Brewery's readers may see it.
// The driver wiring over a fake GitHub, with a runner that reads the cropper's out doc as the real
// one does; no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { wireDriver } from '../../src/cli/driver-wiring.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { repitchOrdered } from '../helpers/answered-list.ts';
import { eventBuilders, problemDecidedEvent } from '../helpers/events.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { proposalOf } from '../helpers/learning-store.ts';
import { claudeModels } from '../helpers/models.ts';
import { reviewedBatch } from '../helpers/review-lessons.ts';
import { reviewProblem } from '../helpers/review-verdict.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';

describe("the repitch list and a lesson's readers", () => {
  const f = serveFixture();

  /**
   * The question the cropper of a repitch asks, where `brewery` and `web` say who reads the Brewery
   * and acme/web, whose problem the lesson is of, and the person's reason was `why`. The Brewery
   * has a second, private repository, acme/tool.
   */
  const asked = async (
    brewery: 'public' | 'private',
    { web = 'private' as 'public' | 'private', why = 'MARK-WHY' } = {},
  ): Promise<string> => {
    const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    f.api = fakeGitHubApi({
      login: 'ann',
      issues: {
        'acme/brewery': [9, 12].map((number) => ({
          number,
          labels: [],
          author: 'ann',
          title: 'Learn',
          body: 'Learn.',
        })),
        'acme/web': [],
      },
      visibilities: { 'acme/brewery': brewery, 'acme/web': web, 'acme/tool': 'private' },
    });
    const store = openSqliteEventStore(':memory:');
    const batchId = '9-1';
    store.replay([
      ...reviewedBatch([reviewProblem({ what: 'the till rounds MARK-WHAT' })]),
      problemDecidedEvent({ batchId: '12-1', number: 1, why, always: true }),
      ...repitchOrdered(batchId, 9),
      eventBuilders['step.scheduled']({
        batchId,
        stepId: 'crop',
        attempt: 1,
        deadlineAt: '2026-10-17T13:00:00.000Z',
      }),
    ]);
    const proposal = proposalOf(
      'cents',
      'Money is counted in cents',
      [{ batch: '12-1', lesson: 1 }] as unknown as Parameters<typeof proposalOf>[2],
      { recipe: 'nip' },
    );
    const questions: string[] = [];
    const shell = f.shell({
      openStore: () => store,
      runner: (_claude, plan) =>
        f.planningRunner(plan, async (start) => {
          const read = start.limits.outDoc.schema.parse({
            status: 'needs_input',
            summary: 'Proposals to accept',
            assumptions: [],
            proposals: [proposal],
          });
          questions.push(JSON.stringify(read));
          return { ending: { kind: 'failed', retryable: false, reason: 'read' } };
        }),
    });
    const models = claudeModels({ light: 'm-light', standard: 'm-standard', strong: 'm-strong' });
    const { driver } = await wireDriver(
      {
        ...f.setup,
        recipes: loaded.recipes,
        brewers: loaded.brewers,
        models,
        agents: {},
        repositories: [
          ...f.setup.repositories,
          ...f.setup.repositories.map((each) => ({ ...each, repo: 'acme/tool', alias: 'tool' })),
        ],
      },
      shell,
      { lock: f.lock },
      { takes: (id) => id === batchId, say: () => {}, report: () => {} },
    );
    for (let pass = 0; pass < 5 && questions.length === 0; pass++) {
      await driver.tick();
      await driver.applyEffects();
    }
    const [question = assert.fail(`the cropper asked nothing:\n${f.lines.join('\n')}`)] = questions;
    return question;
  };

  it('a public Brewery is quoted neither the problem nor the reason of a private repository', async () => {
    const question = await asked('public');

    assert.match(question, /evidence 12-1 lesson#1: \[left out/);
    assert.doesNotMatch(question, /MARK-WHAT|MARK-WHY/);
  });

  it('a public Brewery is not quoted a reason that names a private repository', async () => {
    const question = await asked('public', { web: 'public', why: 'MARK-WHY as Acme/Tool does' });

    assert.match(question, /evidence 12-1 lesson#1: \[left out/);
    assert.doesNotMatch(question, /MARK-WHAT|MARK-WHY/);
  });

  it('a public Brewery is quoted both the problem and the reason of a public repository', async () => {
    const question = await asked('public', { web: 'public' });

    assert.match(question, /evidence 12-1 lesson#1:.*MARK-WHAT.*MARK-WHY/);
  });

  it('a private Brewery is quoted both', async () => {
    const question = await asked('private');

    assert.match(question, /evidence 12-1 lesson#1:.*MARK-WHAT.*MARK-WHY/);
  });
});
