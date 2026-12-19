// What the driver asks about an attempt's brewer, in the recipe the attempt was scheduled under.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { attemptBrewers } from '../../src/cli/attempt-brewers.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

// Step brew of recipe first is a Maltster-like brewer: resuming, surveying, testMapOnly.
// Step brew of recipe second is a plain brewer that starts fresh, testsUnchanged.
const loaded = loadRecipes({
  recipes: [
    {
      path: 'recipes/first.jsonc',
      text: recipeText('first', [brewerStep('brew', 'maltster', { model: 'strong' })]),
    },
    {
      path: 'recipes/second.jsonc',
      text: recipeText('second', [brewerStep('brew', 'builder')]),
    },
    {
      path: 'recipes/talk.jsonc',
      text: recipeText('talk', [
        brewerStep('brew', 'maltster', {
          model: 'strong',
          interactive: true,
          prompt: 'Talk it over.',
        }),
      ]),
    },
    {
      // An interactive step of a brewer that starts every retry fresh.
      path: 'recipes/talkfresh.jsonc',
      text: recipeText('talkfresh', [
        brewerStep('brew', 'builder', { interactive: true, prompt: 'Talk it over.' }),
      ]),
    },
  ],
  brewers: [
    {
      path: 'brewers/maltster.md',
      text: brewerText('maltster', {
        retryMode: 'resume',
        output: { doc: 'survey.md', schema: 'survey' },
        guards: ['testMapOnly'],
      }),
    },
    {
      path: 'brewers/builder.md',
      text: brewerText('builder', {
        retryMode: 'fresh',
        access: 'write',
        guards: ['testsUnchanged'],
      }),
    },
  ],
});
assert.ok(loaded.valid, JSON.stringify(loaded));

const ref = { batchId: '12-1', stepId: 'brew', attempt: 1 };
const chosen = (recipe: string) =>
  recipeChosenBy.label({ batchId: '12-1', recipe, reason: 'label' });
const ordered = eventBuilders['batch.ordered']({
  batchId: '12-1',
  order: { issue: 12 },
  routeBy: '2026-10-17T13:00:00.000Z',
});
const scheduled = eventBuilders['step.scheduled']({
  ...ref,
  deadlineAt: '2026-10-17T13:00:00.000Z',
});

const lookups = (events: readonly Event[]) => {
  const state = fold(events);
  return attemptBrewers({ state: () => state, brewers: loaded.brewers });
};

// brew#1 is scheduled under first, then a person chooses second before it starts.
const switched = [ordered, chosen('first'), scheduled, chosen('second')];

describe('attemptBrewers (ADR 0310)', () => {
  it('whether an attempt resumes comes from the recipe it was scheduled under after the batch switched recipes', () => {
    assert.equal(lookups(switched).resumes(ref), true);
  });

  it('whether an attempt surveys comes from the recipe it was scheduled under after the batch switched recipes', () => {
    assert.equal(lookups(switched).surveys(ref), true);
  });

  it("an attempt's guards come from the recipe it was scheduled under after the batch switched recipes", () => {
    const brewers = lookups(switched);
    assert.equal(brewers.guarded(ref, 'testMapOnly'), true);
    assert.equal(brewers.guarded(ref, 'testsUnchanged'), false);
  });

  it('whether an attempt only reads comes from the recipe it was scheduled under: regression test', () => {
    assert.equal(lookups(switched).reads(ref), true);
  });

  it("an attempt of a batch that never switched recipes answers by its batch's recipe: regression test", () => {
    const brewers = lookups([ordered, chosen('second'), scheduled]);
    assert.equal(brewers.resumes(ref), false);
    assert.equal(brewers.surveys(ref), false);
    assert.equal(brewers.guarded(ref, 'testMapOnly'), false);
    assert.equal(brewers.guarded(ref, 'testsUnchanged'), true);
    assert.equal(brewers.reads(ref), false);
  });

  it("an attempt that recorded no recipe reads its batch's: regression test", () => {
    // The step is scheduled before any recipe is chosen, so the attempt records none.
    const brewers = lookups([ordered, scheduled, chosen('first')]);
    assert.equal(brewers.resumes(ref), true);
    assert.equal(brewers.surveys(ref), true);
    assert.equal(brewers.guarded(ref, 'testMapOnly'), true);
    assert.equal(brewers.reads(ref), true);
  });

  it('an interactive step never resumes, though its brewer does (ADR 0222): regression test', () => {
    assert.equal(lookups([ordered, chosen('talk'), scheduled]).resumes(ref), false);
  });

  // The retry of an interactive attempt whose session ended normally but left an out doc that was
  // refused continues that session (#1977); every other retry of an interactive step opens anew.
  describe('the retry of an interactive attempt (#1977)', () => {
    const refusal =
      'the out doc brew.md is invalid: Unrecognized key: alternatives at subOrders[0]';
    const retry = { ...ref, attempt: 2 };
    const session = {
      id: '0f8fad5b-d9cb-469f-a165-70867728950e',
      agent: 'claude_sub',
      worktree: 'work/12-1/brew/1',
    } as const;
    /** Attempt 1 ran a session and ended with `reason`; attempt 2 is its retry. */
    const retried = (recipe: string, reason: string): Event[] => [
      ordered,
      chosen(recipe),
      scheduled,
      eventBuilders['step.started']({ ...ref, session }),
      eventBuilders['step.finished']({
        ...ref,
        outcome: { kind: 'failed', retryable: true, reason },
      }),
      eventBuilders['step.scheduled']({
        ...retry,
        deadlineAt: '2026-10-17T13:00:00.000Z',
        retry: true,
      }),
    ];

    for (const [what, reason] of [
      ['missing', 'the out doc brew.md is missing'],
      ['invalid', refusal],
    ] as const) {
      it(`resumes when the out doc of the attempt before was ${what}`, () => {
        assert.equal(lookups(retried('talk', reason)).resumes(retry), true);
      });
    }

    it('resumes after a refusal also for a brewer that starts its retries fresh', () => {
      assert.equal(lookups(retried('talkfresh', refusal)).resumes(retry), true);
    });

    it('resumes again when the attempt that continued the session was refused too, judging by the attempt right before it', () => {
      const third = { ...ref, attempt: 3 };
      const events = [
        ...retried('talk', 'the brewer process exited with code 3'),
        eventBuilders['step.started']({ ...retry, session: { ...session, resumes: session.id } }),
        eventBuilders['step.finished']({
          ...retry,
          outcome: { kind: 'failed', retryable: true, reason: refusal },
        }),
        eventBuilders['step.scheduled']({
          ...third,
          deadlineAt: '2026-10-17T13:00:00.000Z',
          retry: true,
        }),
      ];
      assert.equal(lookups(events).resumes(third), true);
    });

    it('opens anew when the attempt before refused its out doc but the one right before this retry failed otherwise: regression test', () => {
      const third = { ...ref, attempt: 3 };
      const events = [
        ...retried('talk', refusal),
        eventBuilders['step.started']({ ...retry, session: { ...session, resumes: session.id } }),
        eventBuilders['step.finished']({
          ...retry,
          outcome: {
            kind: 'failed',
            retryable: true,
            reason: 'the brewer process exited with code 3',
          },
        }),
        eventBuilders['step.scheduled']({
          ...third,
          deadlineAt: '2026-10-17T13:00:00.000Z',
          retry: true,
        }),
      ];
      assert.equal(lookups(events).resumes(third), false);
    });

    for (const reason of [
      'the brewer could not start: claude was not found on PATH',
      'the brewer process exited with code 3',
      'the brewer failed: The migration does not apply',
      'the brewer process was killed by SIGSEGV',
    ]) {
      it(`opens anew after "${reason}", though its brewer resumes: regression test`, () => {
        assert.equal(lookups(retried('talk', reason)).resumes(retry), false);
      });
    }

    it('opens anew after a failure that quotes the words of a refusal in the middle: regression test', () => {
      const quoted = 'crashed while reading: the out doc brew.md is missing';
      assert.equal(lookups(retried('talk', quoted)).resumes(retry), false);
    });

    it('still resumes the retry of a step that is not interactive, by its brewer, after a refusal: regression test', () => {
      assert.equal(lookups(retried('first', refusal)).resumes(retry), true);
      assert.equal(lookups(retried('second', refusal)).resumes(retry), false);
    });
  });

  it('an attempt of a step its recipe does not have answers nothing: regression test', () => {
    const brewers = lookups([ordered, chosen('first'), scheduled]);
    const other = { ...ref, stepId: 'taste' };
    assert.equal(brewers.resumes(other), false);
    assert.equal(brewers.surveys(other), false);
    assert.equal(brewers.guarded(other, 'testMapOnly'), false);
    assert.equal(brewers.reads(other), false);
  });
});
