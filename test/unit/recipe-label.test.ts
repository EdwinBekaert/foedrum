// The recipe label: `recipe:<name>` on the Brewery issue of a batch whose recipe a
// person chose, by an answer or by foedrum recipe, set once per recipe through the ledger, with a
// fake of the labels host. Pure: nothing reaches GitHub.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { recipeLabelEffects } from '../../src/engine/recipe-label.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

const brewery = 'alice/brewery';
const routeBy = '2026-10-28T12:00:00.000Z';
const by = { by: 'ann', via: 'terminal' } as const;
const key = { batchId: '12-1', effect: 'recipe-label:nip' };

const ordered = eventBuilders['batch.ordered']({
  batchId: '12-1',
  order: { issue: 12 },
  routeBy,
});
/** The fields of a person's choice of nip for batch 12-1. */
const nipChoice = {
  batchId: '12-1',
  recipe: 'nip',
  reason: 'the answer at innkeep: nip, as suggested',
  ...by,
};
/** Nip, chosen by the answer to innkeep's question. */
const answered = recipeChosenBy.human({ ...nipChoice, askedBy: 'innkeep' });
/** The fields of the ledger's record of the label `label` under batch 12-1's `effect`. */
const labelApplied = (effect: string, label: string) => ({
  key: effectKey.encode({ batchId: '12-1', effect }),
  result: { label },
});

/** The labels of the Brewery and its issues, and the calls that changed them. */
const fakeHost = (shown: string[] = []) => {
  const calls: string[] = [];
  const onIssue = new Map<number, string[]>([
    [12, [...shown]],
    [40, []],
  ]);
  return {
    calls,
    onIssue,
    host: {
      labels: async (_repo: string, issue: number) => {
        calls.push(`labels #${issue}`);
        return [...(onIssue.get(issue) ?? [])];
      },
      createLabel: async (_repo: string, label: string) => {
        calls.push(`create ${label}`);
      },
      addLabel: async (_repo: string, issue: number, label: string) => {
        calls.push(`add ${label} #${issue}`);
        onIssue.get(issue)?.push(label);
      },
      removeLabel: async (_repo: string, issue: number, label: string) => {
        calls.push(`remove ${label} #${issue}`);
        const labels = onIssue.get(issue) ?? [];
        const at = labels.indexOf(label);
        assert.ok(at >= 0, `${label} is on #${issue} before it is removed`);
        labels.splice(at, 1);
      },
    },
  };
};

describe('recipeLabelEffects (ADR 0232, ADR 0240)', () => {
  it('labels the Brewery issue with the recipe the answer chose, made in the Brewery first', async () => {
    const { host, calls, onIssue } = fakeHost();
    const effects = recipeLabelEffects({ brewery, host });
    assert.deepEqual(effects.due(fold([ordered, answered]), '12-1'), [key]);
    const encoded = effectKey.encode(key);
    assert.equal(await effects.target.find(encoded), undefined);
    assert.deepEqual(await effects.target.apply(encoded), { label: 'recipe:nip' });
    assert.deepEqual(calls, [
      'labels #12',
      'labels #12',
      'create recipe:nip',
      'add recipe:nip #12',
    ]);
    assert.deepEqual(onIssue.get(12), ['recipe:nip']);
  });

  it('finds the label a kill left before its record, in any case, and adds nothing twice', async () => {
    const { host, calls } = fakeHost(['Recipe:NIP']);
    const effects = recipeLabelEffects({ brewery, host });
    assert.deepEqual(effects.due(fold([ordered, answered]), '12-1'), [key]);
    assert.deepEqual(await effects.target.find(effectKey.encode(key)), {
      result: { label: 'recipe:nip' },
    });
    assert.deepEqual(calls, ['labels #12']);
  });

  it("takes the issue's other recipe labels off, in any case, so its next order has one to route by", async () => {
    // The labels the issue shows, and those it keeps: never one that only holds `recipe:`.
    for (const [shown, kept] of [
      [
        ['recipe:stuot', 'foedrum:stuck', 'old-recipe:x'],
        ['foedrum:stuck', 'old-recipe:x', 'recipe:nip'],
      ],
      [['Recipe:Stout', 'recipe:nip'], ['recipe:nip']],
    ] as [string[], string[]][]) {
      const { host, onIssue } = fakeHost(shown);
      const effects = recipeLabelEffects({ brewery, host });
      assert.deepEqual(effects.due(fold([ordered, answered]), '12-1'), [key]);
      const encoded = effectKey.encode(key);
      // Not shown while another recipe label is there, even beside its own.
      assert.equal(await effects.target.find(encoded), undefined, shown.join(', '));
      assert.deepEqual(await effects.target.apply(encoded), { label: 'recipe:nip' });
      assert.deepEqual(onIssue.get(12), kept, shown.join(', '));
    }
  });

  it('takes off a label that names the version of a recipe, as a plain one: regression test', async () => {
    const { host, onIssue } = fakeHost(['recipe:default/stout']);
    const effects = recipeLabelEffects({ brewery, host });
    assert.deepEqual(effects.due(fold([ordered, answered]), '12-1'), [key]);

    await effects.target.apply(effectKey.encode(key));

    assert.deepEqual(onIssue.get(12), ['recipe:nip']);
  });

  it('labels nothing yet for a claimed batch whose Brewery issue is not recorded', () => {
    const effects = recipeLabelEffects({ brewery, host: fakeHost().host });
    const claimed: Event[] = [
      eventBuilders['batch.ordered']({
        batchId: 'web-7',
        order: { issue: 7, repo: 'acme/web' },
        routeBy,
      }),
      recipeChosenBy.human({ ...nipChoice, askedBy: 'innkeep', batchId: 'web-7' }),
    ];
    assert.deepEqual(effects.due(fold(claimed), 'web-7'), []);
  });

  const routed = recipeChosenBy.router({
    batchId: '12-1',
    recipe: 'mash-in',
    reason: "the Brewery's default recipe, for an issue with no recipe label",
  });

  it("labels nothing for the Brewery's default recipe the router chose (ADR 0449): regression test", () => {
    const effects = recipeLabelEffects({ brewery, host: fakeHost().host });
    assert.deepEqual(effects.due(fold([ordered, routed]), '12-1'), []);
  });

  it("labels the issue for the answer that follows the router's default, as it does now (ADR 0449): regression test", () => {
    const effects = recipeLabelEffects({ brewery, host: fakeHost().host });
    assert.deepEqual(effects.due(fold([ordered, routed, answered]), '12-1'), [key]);
  });

  it('is due once per recipe: never again after its record, and again for another recipe', () => {
    const effects = recipeLabelEffects({ brewery, host: fakeHost().host });
    const applied = eventBuilders['effect.applied']({
      key: effectKey.encode(key),
      result: { label: 'recipe:nip' },
    });
    assert.deepEqual(effects.due(fold([ordered, answered, applied]), '12-1'), []);
    const stout = recipeChosenBy.human({ ...nipChoice, recipe: 'stout' });
    assert.deepEqual(effects.due(fold([ordered, answered, applied, stout]), '12-1'), [
      { batchId: '12-1', effect: 'recipe-label:stout' },
    ]);
  });

  it("labels nothing for a batch that ended, or that is not its issue's latest", () => {
    const effects = recipeLabelEffects({ brewery, host: fakeHost().host });
    const stout = recipeChosenBy.human({ ...nipChoice, recipe: 'stout' });
    const cancelled = eventBuilders['batch.cancelled']({
      at: '2026-10-15T12:00:00.000Z',
      batchId: '12-1',
      ...by,
    });
    // 12-1 ended; 12-2 of the same issue was routed by the label a person put on since.
    const again: Event[] = [
      eventBuilders['batch.ordered']({ batchId: '12-2', order: { issue: 12 }, routeBy }),
      recipeChosenBy.label({ batchId: '12-2', recipe: 'pint', reason: 'label' }),
    ];
    assert.deepEqual(effects.due(fold([ordered, stout, cancelled]), '12-1'), []);
    assert.deepEqual(effects.due(fold([ordered, stout, ...again]), '12-1'), []);
    // The latest batch, live, is due as before.
    assert.deepEqual(effects.due(fold([ordered, stout]), '12-1'), [
      { batchId: '12-1', effect: 'recipe-label:stout' },
    ]);
  });

  it('labels nothing for the latest batch once it is on tap', () => {
    const effects = recipeLabelEffects({ brewery, host: fakeHost().host });
    const stout = recipeChosenBy.human({ ...nipChoice, recipe: 'stout' });
    const onTap = eventBuilders['batch.on_tap']({ batchId: '12-1', pullRequests: [] });
    assert.deepEqual(effects.due(fold([ordered, stout]), '12-1').length, 1);
    assert.deepEqual(effects.due(fold([ordered, stout, onTap]), '12-1'), []);
  });

  it('counts the label an older Foedrum applied under recipe-label as applied for its recipe', () => {
    const effects = recipeLabelEffects({ brewery, host: fakeHost().host });
    const legacy = eventBuilders['effect.applied']({
      key: effectKey.encode({ batchId: '12-1', effect: 'recipe-label' }),
      result: { label: 'recipe:nip' },
    });
    assert.deepEqual(effects.due(fold([ordered, answered, legacy]), '12-1'), []);
    const stout = recipeChosenBy.human({ ...nipChoice, recipe: 'stout' });
    assert.deepEqual(effects.due(fold([ordered, answered, legacy, stout]), '12-1'), [
      { batchId: '12-1', effect: 'recipe-label:stout' },
    ]);
  });

  it('is due again for a choice back to an earlier recipe, under a key of its own: regression test (ADR 0374)', () => {
    const effects = recipeLabelEffects({ brewery, host: fakeHost().host });
    const stout = recipeChosenBy.human({ ...nipChoice, recipe: 'stout' });
    const back: Event[] = [
      ordered,
      answered,
      eventBuilders['effect.applied'](labelApplied('recipe-label:nip', 'recipe:nip')),
      stout,
      eventBuilders['effect.applied'](labelApplied('recipe-label:stout', 'recipe:stout')),
      answered,
    ];
    assert.deepEqual(effects.due(fold(back), '12-1'), [
      { batchId: '12-1', effect: 'recipe-label:nip#2' },
    ]);
  });

  it('keys a choice back to a recipe named after an object property by its own count (ADR 0374)', () => {
    const effects = recipeLabelEffects({ brewery, host: fakeHost().host });
    const named = recipeChosenBy.human({ ...nipChoice, recipe: 'constructor' });
    const back: Event[] = [
      ordered,
      answered,
      eventBuilders['effect.applied'](labelApplied('recipe-label:nip', 'recipe:nip')),
      named,
      eventBuilders['effect.applied'](
        labelApplied('recipe-label:constructor', 'recipe:constructor'),
      ),
      answered,
      eventBuilders['effect.applied'](labelApplied('recipe-label:nip#2', 'recipe:nip')),
      named,
    ];
    assert.deepEqual(effects.due(fold(back), '12-1'), [
      { batchId: '12-1', effect: 'recipe-label:constructor#2' },
    ]);
  });

  it("counts only a person's choices toward the key, not a label's route: regression test (ADR 0374)", () => {
    const effects = recipeLabelEffects({ brewery, host: fakeHost().host });
    // A label's route of nip before the person's choice leaves that first choice its key.
    const routed = recipeChosenBy.label({ batchId: '12-1', recipe: 'nip', reason: 'label' });
    assert.deepEqual(effects.due(fold([ordered, routed, answered]), '12-1'), [key]);
  });

  it('is due again for a second choice of the recipe an older Foedrum labelled: regression test (ADR 0374)', () => {
    const effects = recipeLabelEffects({ brewery, host: fakeHost().host });
    const legacy = eventBuilders['effect.applied']({
      key: effectKey.encode({ batchId: '12-1', effect: 'recipe-label' }),
      result: { label: 'recipe:nip' },
    });
    const stout = recipeChosenBy.human({ ...nipChoice, recipe: 'stout' });
    const stoutApplied = eventBuilders['effect.applied']({
      key: effectKey.encode({ batchId: '12-1', effect: 'recipe-label:stout' }),
      result: { label: 'recipe:stout' },
    });
    assert.deepEqual(
      effects.due(fold([ordered, answered, legacy, stout, stoutApplied, answered]), '12-1'),
      [{ batchId: '12-1', effect: 'recipe-label:nip#2' }],
    );
  });

  it('labels the recipe a person chose with foedrum recipe, as an answer does (ADR 0240)', () => {
    const effects = recipeLabelEffects({ brewery, host: fakeHost().host });
    assert.deepEqual(effects.due(fold([ordered, recipeChosenBy.human(nipChoice)]), '12-1'), [key]);
  });

  it("labels nothing for a label's or the router's choice, nor for mash-in, which asks for one", () => {
    const effects = recipeLabelEffects({ brewery, host: fakeHost().host });
    // The same choice of nip, but by a label or the router, which record no `by` or `via`.
    const machine = { batchId: '12-1', recipe: 'nip', reason: nipChoice.reason };
    const label = recipeChosenBy.label(machine);
    const router = recipeChosenBy.router(machine);
    const mashIn = recipeChosenBy.human({ ...nipChoice, recipe: 'mash-in' });
    for (const choice of [label, router, mashIn]) {
      assert.deepEqual(effects.due(fold([ordered, choice]), '12-1'), [], JSON.stringify(choice));
    }
  });

  it("labels a claimed order's Brewery issue, never the target issue", async () => {
    const { host, onIssue } = fakeHost();
    const effects = recipeLabelEffects({ brewery, host });
    const claimed: Event[] = [
      eventBuilders['batch.ordered']({
        batchId: 'web-7',
        order: { issue: 7, repo: 'acme/web' },
        routeBy,
      }),
      // The driver opened Brewery issue #40 as the claimed issue's order.
      eventBuilders['effect.applied']({
        key: effectKey.encode({ batchId: 'web-7', effect: 'order.issue' }),
        result: 40,
      }),
      recipeChosenBy.human({ ...nipChoice, askedBy: 'innkeep', batchId: 'web-7' }),
    ];
    const [due] = effects.due(fold(claimed), 'web-7');
    assert.ok(due !== undefined);
    await effects.target.apply(effectKey.encode(due));
    assert.deepEqual(onIssue.get(40), ['recipe:nip']);
  });
});
