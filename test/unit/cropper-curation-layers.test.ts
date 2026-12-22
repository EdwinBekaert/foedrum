// The edges of the layers a cropper curates: a cropper of a repository's order, which has no
// checkouts; the check of a curation without a repeat setting or without the Brewery's rules; and a
// Brewery folder of a repository spelled in another case. Fake clones, no process.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import type { AttemptPlansOptions } from '../../src/brewers/attempt-plans-options.ts';
import { fold } from '../../src/engine/fold.ts';
import { planLearningChanges } from '../../src/engine/learning-changes.ts';
import { checkLayers } from '../../src/engine/learning-list.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { Lesson } from '../../src/schemas/lesson.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import {
  BASE,
  cropperPlans,
  cropRef,
  cropResumed,
  cropResumedRef,
  cropStarted,
  holding,
  LATER,
  layerOf,
  learningsOf,
  movedSince,
  otherCropRef,
  otherCropStarted,
} from '../helpers/cropper-clones.ts';
import { attemptReadEvent, eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { storeOf } from '../helpers/learning-store.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { ruleText } from '../helpers/rule-file.ts';
import { mapEntryOf } from '../helpers/system-map.ts';

const at = '2026-10-15T12:00:00.000Z';
const deadlineAt = '2026-10-17T13:00:00.000Z';
const sessionId = ['00000000', '0000', '4000', '8000', '000000000004'].join('-');
const worktree = join('/work', 'crop-own');
const OWN = 'An endpoint names its timeout.';

/** A crop step of an order of `acme/api`: it has a worktree of its own and no checkouts. */
const ownStarted = (): Event[] => [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'cropping', reason: 'label' }),
  eventBuilders['step.scheduled']({ ...cropRef, deadlineAt }),
  eventBuilders['step.started']({
    ...cropRef,
    at,
    session: { id: sessionId, agent: 'claude_sub', worktree },
    worktree: {
      repo: 'acme/api',
      path: worktree,
      branch: 'foedrum/12-1/crop/1',
      commit: 'c'.repeat(40),
    },
  }),
];

describe("a cropper of a repository's order, which has no checkouts", () => {
  it("lists a repository's rules as its base holds them", async () => {
    const text = await learningsOf({
      events: ownStarted(),
      repositories: ['acme/api'],
      clones: { 'acme/api': holding({ 'own-rule': ruleText('own-rule', OWN) }) },
    });
    assert.equal(layerOf(text, 'own-rule', OWN), 'acme/api', text);
  });

  it('reads them on a rebuild where its original recorded the base, else says they are left out', async () => {
    const today = 'b'.repeat(40);
    const events: Event[] = [
      eventBuilders['system.mapped']({
        repo: 'acme/api',
        commit: BASE,
        entry: mapEntryOf('acme-api'),
      }),
      ...ownStarted(),
      attemptReadEvent({ ...cropRef, at, maps: [{ repo: 'acme/api', commit: BASE }] }),
      eventBuilders['step.finished']({ ...cropRef, at }),
    ];
    const clone = {
      tip: today,
      at: {
        [BASE]: { 'old-rule': ruleText('old-rule', OWN) },
        [today]: { 'new-rule': ruleText('new-rule', 'A rule the base gained since.') },
      },
    };
    const inputs = await cropperPlans({
      events,
      clones: { 'acme/api': clone, 'acme/web': clone },
    }).rebuildInputs(cropRef);
    const text = inputs.find(({ name }) => name === 'learnings')?.text ?? '';
    assert.equal(layerOf(text, 'old-rule', OWN), 'acme/api', text);
    assert.doesNotMatch(text, /new-rule/);
    assert.match(text, /^Rules of acme\/web are left out: .*no base commit was recorded$/m);
  });
});

/** The status of a cropper's out doc that retires the rule `id` of acme/api, as attempt `ref`'s. */
const retiring = (
  plans: ReturnType<typeof cropperPlans>,
  ref: typeof cropRef,
  id: string,
): string => {
  const retire = {
    id: 'retire-it',
    kind: 'retire',
    text: 'No attempt was given it',
    scope: 'every lens',
    repo: 'acme/api',
    rules: [id],
  };
  const { schema } = plans.limits(ref).outDoc;
  return schema.parse({ status: 'needs_input', summary: 'One', proposals: [retire] }).status;
};

describe('a resumed cropper', () => {
  const planOf = (plans: ReturnType<typeof cropperPlans>, ref: typeof cropRef) =>
    plans.plan({ ref, limits: plans.limits(ref) });
  const failed = { kind: 'failed', retryable: true, reason: 'claude crashed' } as const;

  /** The first attempt failed, and the second started in its session. */
  const retried = (session: string): Event[] => [
    eventBuilders['step.finished']({ ...cropRef, at, outcome: failed }),
    eventBuilders['step.scheduled']({ ...cropResumedRef, deadlineAt, retry: true }),
    eventBuilders['step.started']({
      ...cropResumedRef,
      at,
      session: { id: sessionId, agent: 'claude_sub', resumes: sessionId, worktree: session },
    }),
  ];

  /** The system map holds both repositories at `commit`. */
  const mappedAt = (commit: string): Event[] =>
    ['acme/api', 'acme/web'].map((repo) =>
      eventBuilders['system.mapped']({ repo, commit, entry: mapEntryOf(repo.replace('/', '-')) }),
    );

  /**
   * The plans, and the plan, of a cropper without checkouts resumed after the base moved and renamed
   * `old-rule` to `new-rule`; its first attempt recorded each repository as `spelled` writes it.
   */
  const resumedAfterMove = async (spelled = (repo: string) => repo) => {
    const clone = {
      tip: BASE,
      at: {
        [BASE]: { 'old-rule': ruleText('old-rule', OWN) },
        [LATER]: { 'new-rule': ruleText('new-rule', OWN) },
      },
    };
    const events: Event[] = [...mappedAt(BASE), ...ownStarted()];
    const plansNow = () =>
      cropperPlans({ events, clones: { 'acme/api': clone, 'acme/web': clone } });
    const { read } = await planOf(plansNow(), cropRef);
    assert.ok(read?.maps, 'the plan records no map it read');
    const maps = read.maps.map(({ repo, commit }) => ({ repo: spelled(repo), commit }));
    events.push(attemptReadEvent({ ...cropRef, at, ...read, maps }), ...retried(worktree));
    // The base moves, and the system map with it, before the attempt is resumed.
    clone.tip = LATER;
    events.push(...mappedAt(LATER));
    // The serve restarted in between, so only the store still knows what the first attempt read.
    const restarted = plansNow();
    return { restarted, plan: await planOf(restarted, cropResumedRef) };
  };

  it('a resumed cropper without checkouts checks its curations against the rules it was shown', async () => {
    const { restarted, plan } = await resumedAfterMove();
    assert.equal(plan.call.session.kind, 'resume');
    assert.equal(retiring(restarted, cropResumedRef, 'old-rule'), 'needs_input');
    assert.equal(retiring(restarted, cropResumedRef, 'new-rule'), 'done');
  });

  it('finds the commit its session read where the record spells the repository in another case', async () => {
    const { restarted } = await resumedAfterMove((repo) => repo.toUpperCase());
    assert.equal(retiring(restarted, cropResumedRef, 'old-rule'), 'needs_input');
    assert.equal(retiring(restarted, cropResumedRef, 'new-rule'), 'done');
  });

  it('a resumed cropper with checkouts checks its curations against the rules of its checkouts, not of the map it read', async () => {
    const clone = movedSince(
      { 'old-rule': ruleText('old-rule', OWN) },
      { 'new-rule': ruleText('new-rule', OWN) },
    );
    // The base moved past the commit of the checkouts before the map was read.
    const events: Event[] = [...cropStarted(), ...mappedAt(LATER)];
    const plansNow = () =>
      cropperPlans({ events, clones: { 'acme/api': clone, 'acme/web': clone } });
    const { read } = await planOf(plansNow(), cropRef);
    assert.deepEqual(
      read?.maps?.map(({ commit }) => commit),
      [LATER, LATER],
    );
    events.push(
      attemptReadEvent({ ...cropRef, at, ...read }),
      ...cropResumed().slice(cropStarted().length),
    );
    const restarted = plansNow();
    const plan = await planOf(restarted, cropResumedRef);
    assert.equal(plan.call.session.kind, 'resume');
    assert.equal(retiring(restarted, cropResumedRef, 'old-rule'), 'needs_input');
    assert.equal(retiring(restarted, cropResumedRef, 'new-rule'), 'done');
  });

  // What each attempt listed is kept only while it runs, so a serve does not grow by one list per
  // attempt for as long as it lives.
  it('keeps the rules an attempt listed until that attempt ends, and no longer', async () => {
    // Another batch's cropper is planned first and still runs at the end.
    const events = [...cropStarted(), ...otherCropStarted()];
    const plans = cropperPlans({
      events,
      clones: { 'acme/api': holding({ 'own-rule': ruleText('own-rule', OWN) }) },
    });
    await planOf(plans, otherCropRef);
    await planOf(plans, cropRef);
    // Its out doc may be read more than once while it runs.
    assert.equal(retiring(plans, cropRef, 'own-rule'), 'needs_input');
    assert.equal(retiring(plans, cropRef, 'own-rule'), 'needs_input');
    events.push(...cropResumed().slice(cropStarted().length));
    await planOf(plans, cropResumedRef);
    assert.equal(retiring(plans, cropResumedRef, 'own-rule'), 'needs_input');
    assert.equal(retiring(plans, otherCropRef, 'own-rule'), 'needs_input');
    // With its list gone, only the layers the Brewery's files hold are left to it.
    assert.equal(retiring(plans, cropRef, 'own-rule'), 'done');
  });
});

describe('the check of a curation, in plans without a repeat setting', () => {
  const loaded = loadRecipes({
    recipes: [
      {
        path: 'recipes/cropping.jsonc',
        text: recipeText('cropping', [brewerStep('crop', 'cropper', { chooses: 'proposals' })]),
      },
    ],
    brewers: [
      {
        path: 'brewers/cropper.md',
        text: brewerText('cropper', {
          output: { doc: 'crop.md', schema: 'learningList' },
          inputs: [{ name: 'learnings', from: 'learnings' }],
        }),
      },
    ],
  });

  /** Plans with no repository listed, given the rules `given`. */
  const plansOf = (given?: AttemptPlansOptions['houseYeast']) => {
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    return createAttemptPlans({
      state: () => fold(ownStarted()),
      brewers: loaded.brewers,
      models: claudeModels({ standard: 'claude-sonnet-5-5' }),
      repoTools: () => [],
      clone: (repo) => join('/clones', repo),
      sandbox: false,
      workRoot: join('/root'),
      env: { base: {}, forced: {} },
      platform: 'linux',
      orderText: async () => 'Propose what the Brewery learned.',
      orderComments: async () => [],
      files: { read: () => ({ kind: 'missing' }), makeFolder: () => {} },
      ...(given === undefined ? {} : { houseYeast: given }),
    });
  };

  /** The status of an out doc that retires `id` of the Brewery, read with the rules `given`. */
  const readRetire = (id: string, given?: AttemptPlansOptions['houseYeast']) => {
    const retire = {
      id: 'retire-it',
      kind: 'retire',
      text: 'No attempt was given it',
      scope: 'every lens',
      repo: 'brewery',
      rules: [id],
    };
    const { schema } = plansOf(given).limits(cropRef).outDoc;
    return schema.parse({ status: 'needs_input', summary: 'One', proposals: [retire] }).status;
  };

  const files = [{ path: 'house-yeast/held.md', text: ruleText('held', OWN) }];

  it("lists the Brewery's rules where no repository is listed", async () => {
    const plans = plansOf({ files, keptIn: () => 'repo' });
    const { prompt } = await plans.plan({ ref: cropRef, limits: plans.limits(cropRef) });
    assert.match(prompt, /^Layer brewery:\n- held: An endpoint names its timeout\.$/m);
  });

  it('still holds it to the rules of its layer', () => {
    const given = { files, keptIn: () => 'repo' as const };
    assert.equal(readRetire('held', given), 'needs_input');
    assert.equal(readRetire('lacking', given), 'done');
  });

  it('offers none where the plans are given no rules, as their input lists none', () => {
    assert.equal(readRetire('held'), 'done');
  });
});

describe('a curation whose layer is named in another case', () => {
  it('refuses a curation whose layer is named in another case than it is listed in', () => {
    const retire = {
      id: 'drop-old',
      kind: 'retire' as const,
      text: 'old',
      scope: 'every lens',
      repo: 'Acme/Web',
      rules: ['old-rule'],
    };
    const { kept, refused } = checkLayers(
      [retire],
      [{ layer: 'acme/web', rule: { id: 'old-rule' } }],
    );
    assert.deepEqual(kept, []);
    assert.deepEqual(refused, [
      { id: 'drop-old', why: 'the input lists no rule old-rule of Acme/Web' },
    ]);
  });
});

describe('a curation of a repository whose Brewery folder is spelled in another case', () => {
  it('changes the file the Brewery holds', () => {
    const path = 'house-yeast/Acme/Web/old-rule.md';
    const { changes, leftOut } = planLearningChanges({
      lessons: [
        Lesson.parse({
          id: 'drop-old',
          kind: 'retire',
          text: 'old',
          repo: 'acme/web',
          rules: ['old-rule'],
        }),
      ],
      accepted: [1],
      state: storeOf([]),
      today: '2026-12-20',
      brewery: { [path]: ruleText('old-rule', OWN) },
      repositories: [{ repo: 'acme/web', houseYeast: 'brewery', files: undefined }],
    });
    assert.deepEqual(leftOut, []);
    assert.deepEqual(
      changes.map(({ repo, files }) => ({ repo, paths: files.map((file) => file.path) })),
      [{ repo: 'brewery', paths: [path] }],
    );
  });
});
