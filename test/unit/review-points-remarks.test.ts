// What a review of the batch asked to hold: a review reads the house-yeast rules serve works with
// now, a learning pull request quotes no lesson its readers may not see, `send-back --points`
// refuses a bare number for its note, and the shipped brewers' texts. Through runServe, runCli and
// the driver wiring on a fake GitHub, a fake git and claude; no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { formatRule } from '../../src/brewers/house-yeast.ts';
import { wireDriver } from '../../src/cli/driver-wiring.ts';
import { reviewSessionOf } from '../../src/cli/serve-review.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { fold } from '../../src/engine/fold.ts';
import { type PlanInput, planLearningChanges } from '../../src/engine/learning-changes.ts';
import type { LearningWorktree } from '../../src/engine/learning-pull-requests.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Visibility } from '../../src/engine/sibling-pull-requests.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Lesson } from '../../src/schemas/lesson.ts';
import { answeredList, repitchOrdered } from '../helpers/answered-list.ts';
import { fakeGit, ok } from '../helpers/attempt-worktrees.ts';
import { eventBuilders, problemDecidedEvent } from '../helpers/events.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { fakeSettings } from '../helpers/fake-settings.ts';
import { proposalOf } from '../helpers/learning-store.ts';
import { reviewedBatch } from '../helpers/review-lessons.ts';
import { reviewRunsOver, stateAskingReview } from '../helpers/review-runs.ts';
import {
  dataOf,
  fakeReviews,
  reviewDone,
  reviewProblem,
  reviewRecord,
  reviewStream,
  verdictBrewery,
  wayBackSetup,
} from '../helpers/review-verdict.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';
import { shippedBrewer } from '../helpers/shipped-brewer.ts';

/** The file of an active rule `id` of every file, whose text is `body`. */
const ruleText = (id: string, body: string): string =>
  formatRule(
    {
      id,
      scope: {},
      kind: 'semantic',
      source: 'the review of pull request 12',
      because: 'it was seen twice',
      created: '2026-10-01',
      status: 'active',
    },
    body,
  );

describe('the rules a review gets while serve runs', () => {
  const w = verdictBrewery();

  it('a rule the Brewery gains, and where it is kept, reach the next review without a restart', async () => {
    await w.serve();
    const watched = fakeSettings(w.f.setup.files);
    const config = JSON.parse(String(w.f.setup.files.config)) as {
      repositories: Record<string, Record<string, unknown>>;
    };
    config.repositories['acme/web'] = {
      ...config.repositories['acme/web'],
      houseYeast: 'brewery',
    };
    const rule = { path: 'house-yeast/acme/web/cents.md', text: ruleText('cents', 'Count cents') };
    const { asked, reviewSession } = fakeReviews();
    let ticks = 0;

    await w.serve(
      { settings: watched.settings, reviewSession },
      {
        each: async () => {
          ticks += 1;
          if (ticks === 1) watched.write({ config: JSON.stringify(config), houseYeast: [rule] });
          if (ticks === 4) await w.review();
        },
      },
    );

    assert.deepEqual(
      asked.map(({ rules }) => rules),
      [{ files: [rule], keptIn: 'brewery' }],
      w.f.lines.join('\n'),
    );
  });

  it('a run with no reader of the rules hands its session none', async () => {
    const { asked, reviewSession } = fakeReviews();
    const runs = reviewRunsOver(stateAskingReview('a'.repeat(40)), { session: reviewSession });

    runs.poll();
    await runs.settled();

    assert.equal(asked.length, 1);
    assert.equal(asked[0]?.rules, undefined);
  });

  it('a review session takes the rules it is handed over those serve started with', async () => {
    const base = 'b'.repeat(40);
    const { git } = fakeGit((cwd, args) => {
      if (args.includes('ls-tree') && args.some((arg) => arg.includes('.foedrum/house-yeast'))) {
        return assert.fail('the rules of the repository were read from its tree');
      }
      if (args.includes('diff')) return ok('src/price.js\0');
      if (args.includes('--git-common-dir')) return ok(`${join(cwd, '.git')}\n`);
      if (args.includes('merge-base') || args.includes('rev-parse')) return ok(`${base}\n`);
      return undefined;
    });
    let prompt = '';
    const session = reviewSessionOf({
      setup: {
        ...w.f.setup,
        houseYeast: [{ path: 'house-yeast/old.md', text: ruleText('old', 'MARK-START') }],
      },
      git,
      platform: 'linux',
      setupExec: async () => assert.fail('the repository has no setup'),
      exec: async (_file, _args, given) => {
        prompt = given.stdin ?? '';
        const answered = { type: 'result', structured_output: reviewRecord() };
        const stdout = `${reviewStream}\n${JSON.stringify(answered)}\n`;
        return { exitCode: 0, stdout, stderr: '', output: '' };
      },
    });

    const result = await session(
      {
        batchId: '12-1',
        pullRequest: 'https://github.com/acme/web/pull/1',
        head: '1a2b3c4d'.repeat(5),
        inputs: { issue: 'an issue', pullRequest: 'a text', comments: [], brief: 'a brief' },
        rules: {
          files: [{ path: 'house-yeast/acme/web/new.md', text: ruleText('new', 'MARK-NOW') }],
          keptIn: 'brewery',
        },
      },
      new AbortController().signal,
    );

    assert.equal(result.kind, 'done', JSON.stringify(result));
    assert.ok(dataOf(prompt).includes('MARK-NOW'), prompt);
    assert.ok(!prompt.includes('MARK-START'), prompt);
  });
});

describe('a learning pull request and who may read what a lesson quotes', () => {
  /** A problem of `acme/web`, left for good with `why`, and the rule proposed from its lesson. */
  const stateOf = (what = 'the till rounds MARK-WHAT', why = 'MARK-WHY is meant') =>
    fold([
      ...reviewedBatch([reviewProblem({ what })]),
      problemDecidedEvent({ batchId: '12-1', number: 1, why, always: true }),
    ]);
  const lessonOf = (repo: string): Lesson =>
    proposalOf(
      'cents',
      'Money is counted in cents',
      [{ batch: '12-1', lesson: 1 }] as unknown as Parameters<typeof proposalOf>[2],
      { repo, recipe: 'nip' },
    ) as unknown as Lesson;

  /** The body of the pull request on `repo` where GitHub says `seen` of each repository. */
  const body = (
    seen: Record<string, Visibility>,
    { repo = 'brewery', state = stateOf() }: { repo?: string; state?: PlanInput['state'] } = {},
    readers = true,
  ): string => {
    const { changes } = planLearningChanges({
      lessons: [lessonOf(repo)],
      accepted: [1],
      state,
      today: '2026-10-16',
      brewery: {},
      repositories: [{ repo: 'acme/web', houseYeast: 'repo', files: {} }],
      ...(readers
        ? {
            readers: {
              visibility: (each: string) => seen[each] ?? 'unknown',
              brewery: 'acme/brewery',
              named: ['acme/web', 'acme/tool', 'acme/brewery'],
            },
          }
        : {}),
    });
    return changes[0]?.body ?? assert.fail('no change');
  };

  const assertWithheld = (text: string): void => {
    assert.doesNotMatch(text, /MARK-WHAT|MARK-WHY/);
    assert.match(text, /lesson#1: \[left out.*\(always leave\), said by a person/);
  };

  it('a public one quotes neither the problem nor the reason of a private repository', () => {
    assertWithheld(body({ 'acme/web': 'private', 'acme/brewery': 'public' }));
  });

  it('a private one quotes both', () => {
    const text = body({ 'acme/web': 'private', 'acme/brewery': 'private' });

    assert.match(text, /MARK-WHAT.*\(always leave: "MARK-WHY is meant"\)/);
  });

  it('a public one leaves out a reason that names a private repository', () => {
    const state = stateOf('the till rounds MARK-WHAT', 'MARK-WHY as Acme/Tool does');
    const seen = {
      'acme/web': 'public',
      'acme/brewery': 'public',
      'acme/tool': 'private',
    } as const;

    assertWithheld(body(seen, { state }));
  });

  it("one on the lesson's own repository quotes it, also while GitHub says nothing of it", () => {
    assert.match(body({}, { repo: 'acme/web' }), /MARK-WHAT/);
  });

  it('quotes no lesson where nothing says who reads it', () => {
    assertWithheld(body({}, { repo: 'acme/web' }, false));
  });
});

describe('the writeLearnings action and a lesson of a private repository', () => {
  const f = serveFixture();

  it('opens a public pull request that does not quote it', async () => {
    const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    const writeStep =
      loaded.recipes.find('repitch')?.steps[3] ?? assert.fail('repitch has no 4th step');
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
      visibilities: { 'acme/brewery': 'public', 'acme/web': 'private' },
    });
    const store = openSqliteEventStore(':memory:');
    const batchId = '9-1';
    store.replay([
      ...reviewedBatch([reviewProblem({ what: 'the till rounds MARK-WHAT' })]),
      problemDecidedEvent({ batchId: '12-1', number: 1, why: 'MARK-WHY', always: true }),
      ...repitchOrdered(batchId, 9),
      ...answeredList(
        batchId,
        1,
        [
          proposalOf('cents', 'Money is counted in cents', [
            { batch: '12-1', lesson: 1 },
          ] as unknown as Parameters<typeof proposalOf>[2]),
        ],
        [1],
      ),
      eventBuilders['step.scheduled']({ batchId, stepId: 'crop', attempt: 2 }),
      eventBuilders['step.started']({ batchId, stepId: 'crop', attempt: 2 }),
      eventBuilders['step.finished']({
        batchId,
        stepId: 'crop',
        attempt: 2,
        outcome: {
          kind: 'succeeded',
          output: { status: 'done', summary: 'Written', assumptions: [] },
        },
      }),
      eventBuilders['step.scheduled']({
        batchId,
        stepId: writeStep,
        attempt: 1,
        deadlineAt: '2026-10-17T13:00:00.000Z',
      }),
    ]);
    const clone = () => {
      const worktree: LearningWorktree = {
        open: async () => '/learning-worktree',
        write: async () => {},
        read: async () => undefined,
        commit: async () => 'c'.repeat(40),
      };
      return { worktree, push: fakeBranchPush() };
    };
    const shell = f.shell({
      openStore: () => store,
      learning: { brewery: () => ({ ...clone(), base: 'main' }), repository: clone },
    });
    const { driver } = await wireDriver(
      { ...f.setup, recipes: loaded.recipes, brewers: loaded.brewers },
      shell,
      { lock: f.lock },
      { takes: (id) => id === batchId, say: () => {}, report: () => {} },
    );

    for (let pass = 0; pass < 5; pass++) {
      await driver.tick();
      await driver.applyEffects();
    }

    const opened = f.api.pulls.find(({ repo }) => repo === 'acme/brewery');
    const text = JSON.stringify(opened ?? assert.fail('no pull request was opened'));
    assert.match(text, /lesson#1: \[left out/);
    assert.doesNotMatch(text, /MARK-WHAT|MARK-WHY/);
  });
});

describe('send-back --points without a note', () => {
  const w = verdictBrewery();

  /** Serve brews a pull request a send-back can reach, and its review records two problems. */
  const reviewed = async (): Promise<void> => {
    w.f.setup = wayBackSetup(w.f.dir.path);
    await w.serve({}, { base: true });
    await w.review();
    const problems = [reviewProblem(), reviewProblem({ number: 2, line: 20 })];
    await w.serve(
      { reviewSession: async () => reviewDone(reviewRecord({ problems })) },
      { base: true },
    );
  };

  it('is refused where a number of a point would be taken for the note', async () => {
    await reviewed();
    const count = w.events();

    const sent = await w.cli(['send-back', w.target(), '--points', '1', '2']);

    assert.equal(sent.exitCode, 2, sent.stdout);
    assert.match(sent.stderr, /only a number/);
    assert.equal(w.events(), count);
  });

  it('takes a note that holds a number among words', async () => {
    await reviewed();

    const sent = await w.cli(['send-back', w.target(), '2 cents are lost', '--points', '1']);

    assert.equal(sent.exitCode, 0, sent.stderr);
  });

  it('a note that is only a number goes back where no point is given', async () => {
    await reviewed();

    const sent = await w.cli(['send-back', w.target(), '404']);

    assert.equal(sent.exitCode, 0, sent.stderr);
  });
});

describe('the shipped brewers after the review', () => {
  it("the Cropper keeps an exception of a person's lesson without a second batch", () => {
    const lines = shippedBrewer('cropper')
      .instructions.split('\n')
      .filter((line) => line.includes('`exception`'));
    const kept = lines.filter((line) => line.includes('at least two distinct batches'));

    assert.equal(kept.length, 1, lines.join('\n'));
    assert.match(kept[0] ?? '', /person's lesson/);
  });

  it("the Cropper holds no rule of a person's lesson to a count of batches", () => {
    const counted = shippedBrewer('cropper')
      .instructions.split('\n')
      .filter((line) => line.includes('enough distinct batches'));

    assert.equal(counted.length, 1, counted.join('\n'));
    assert.match(counted[0] ?? '', /person's lesson/);
  });

  it('the Barkeeper, whose text changed, is past version 4', () => {
    assert.ok(shippedBrewer('barkeeper').brewer.version > 4);
  });
});
