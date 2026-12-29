// The step that proposes lessons over a Brewery of two repositories: the recipes it is shown are
// those its proposals are held to. The attempt plans run on the fakes of project-plans.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { projectReads, projectShelf } from '../../src/engine/project-shelf.ts';
import { brewerFile, recipeFile } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { proposalOf } from '../helpers/learning-store.ts';
import { ownFiles } from '../helpers/project-files.ts';
import { APP, planned, plansOver, SESSION, SITE, WORKTREE } from '../helpers/project-plans.ts';
import { brewery, LIGHT } from '../helpers/project-serve.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { loadedFrom } from '../helpers/shelf.ts';

describe('the recipes a step that proposes lessons is shown', () => {
  it('are one list, which holds its proposals: no recipe of a repository alone', async () => {
    const appAt = 'e'.repeat(40);
    const files = brewery({
      recipes: [
        recipeFile('learn', [brewerStep('crop', 'cropper', { ...LIGHT, chooses: 'proposals' })], {
          testFirst: false,
        }),
      ],
      brewers: [
        brewerFile('cropper', {
          output: { doc: 'crop.md', schema: 'learningList' },
          inputs: [{ name: 'recipes', from: 'recipes' }],
        }),
      ],
    });
    const lager = recipeFile(
      'lager',
      [brewerStep('brew', 'cellarman', LIGHT), { action: 'openPullRequest' }],
      { testFirst: false },
    );
    const reads = projectReads();
    reads.set(APP, appAt, ownFiles({ recipes: [lager] }));
    const shelf = projectShelf(loadedFrom(files), {
      brewery: files,
      unsandboxed: false,
      counts: () => true,
      reads,
    });
    const ref = { batchId: 'b1', stepId: 'crop', attempt: 1 };
    const plans = plansOver(
      [
        eventBuilders['batch.ordered']({ order: { issue: 1 } }),
        recipeChosenBy.label({ recipe: 'learn' }),
        eventBuilders['step.scheduled']({ ...ref }),
        eventBuilders['step.started']({
          ...ref,
          session: { id: SESSION, agent: 'claude_sub', worktree: WORKTREE },
          checkouts: [
            { repo: APP, path: join(WORKTREE, 'app'), commit: appAt },
            { repo: SITE, path: join(WORKTREE, 'site'), commit: 'f'.repeat(40) },
          ],
        }),
      ],
      shelf.brewers,
    );

    const session = await planned(plans, ref.stepId);

    const prompt = String(session.prompt);
    assert.match(prompt, /^- stout /m);
    assert.doesNotMatch(prompt, /^Repository |\blager\b/m);
    const read = (recipe: string) =>
      plans.limits(ref).outDoc.schema.safeParse({
        status: 'needs_input',
        summary: 'One lesson',
        assumptions: [],
        proposals: [
          proposalOf('ask-first', 'Ask first', [{ batch: '12-1', step: 'brew', attempt: 1 }], {
            recipe,
          }),
        ],
      });
    const refused = read('lager');
    assert.deepStrictEqual(
      refused.error?.issues.map(({ path }) => path),
      [['proposals', 0, 'recipe']],
    );
    const taken = read('stout');
    assert.equal(taken.success, true, taken.error?.message);
  });
});
