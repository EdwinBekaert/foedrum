// A recipe whose Taster sends its findings to the docs step itself: a round it sends there is counted
// once, though a docs-only round is counted as a round of the route too. The recipe also names the
// docs step it finds by the brewer's docsOnly guard.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { roundRef, scheduledAttempt } from '../helpers/commit-round-events.ts';
import { attemptPlansOf } from '../helpers/docs-plans.ts';
import { blockedWith, head, ran, running } from '../helpers/docs-round.ts';
import { eventBuilders } from '../helpers/events.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const brewer = (name: string, guards: string[] = ['requiresOutDoc']) => ({
  path: `brewers/${name}.md`,
  text: brewerText(name, {
    output: { doc: 'brew.md', schema: 'outDoc' },
    tools: { allow: ['read', 'write'] },
    maxTurns: 30,
    guards,
    inputs: [{ name: 'order', from: 'order' }],
  }),
});

const loaded = loadRecipes({
  recipes: [
    {
      path: 'recipes/stout.jsonc',
      text: recipeText(
        'stout',
        [
          brewerStep('implement', 'brewmaster'),
          brewerStep('docs', 'docswriter'),
          brewerStep('taste', 'brewmaster', {
            onBlocked: { findings: { goto: 'docs', maxRounds: 2 } },
          }),
        ],
        { testFirst: false },
      ),
    },
  ],
  brewers: [brewer('brewmaster'), brewer('docswriter', ['requiresOutDoc', 'docsOnly'])],
});
assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
const stout = loaded.recipes.find('stout');
assert.ok(stout !== undefined);

const blocked = (attempt: number): Event =>
  eventBuilders['step.finished']({
    ...roundRef('taste', attempt),
    outcome: { kind: 'failed', retryable: false, reason: 'blocked (findings): changes' },
    findings: { kept: [], more: 0 },
  });

describe('a recipe whose findings route goes to a step after the docs step', () => {
  const later = loadRecipes({
    recipes: [
      {
        path: 'recipes/porter.jsonc',
        text: recipeText(
          'porter',
          [
            brewerStep('implement', 'brewmaster'),
            brewerStep('docs', 'docswriter'),
            brewerStep('polish', 'brewmaster'),
            brewerStep('taste', 'brewmaster', {
              onBlocked: { findings: { goto: 'polish', maxRounds: 2 } },
            }),
          ],
          { testFirst: false },
        ),
      },
    ],
    brewers: [brewer('brewmaster'), brewer('docswriter', ['requiresOutDoc', 'docsOnly'])],
  });
  assert.ok(later.valid, later.valid ? '' : later.problems.join('\n'));

  it('has that step answer the findings about docs with the others: regression test', () => {
    const finding = { severity: 'minor', why: 'out of date', introduced: true } as const;
    const onPage = { ...finding, file: 'docs/design/README.md', line: 3 };
    const onCode = { ...finding, file: 'src/poll.ts', line: 4 };
    const events: Event[] = [
      ...head('porter'),
      ...ran('implement', 1),
      ...ran('docs', 1),
      ...ran('polish', 1),
      ...running('taste'),
      blockedWith('taste', [onPage, onCode], [0]),
      scheduledAttempt('polish', 2, { from: 'taste', why: 'findings' }),
    ];
    const plans = attemptPlansOf(events, later.brewers);
    assert.deepStrictEqual(plans.limits(roundRef('polish', 2)).findingsRoute, {
      from: 'taste',
      findings: [
        { file: onPage.file, line: onPage.line },
        { file: onCode.file, line: onCode.line },
      ],
    });
  });
});

describe('a recipe whose findings route goes to the docs step', () => {
  it('names the docs step by its brewer’s guard', () => {
    assert.equal(stout.docs, 'docs');
  });

  it('counts a round sent to the docs step once', () => {
    const events: Event[] = [
      ...head('stout'),
      ...ran('implement', 1),
      ...ran('docs', 1),
      ...running('taste'),
      blocked(1),
      ...ran('docs', 2, { from: 'taste', why: 'findings' }),
    ];
    const batch = fold(events).batches.get('b1');
    assert.ok(batch !== undefined);
    assert.equal(stout.rounds(batch, 'taste', 'findings'), 1);
  });
});
