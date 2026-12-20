// What a pilot's scope must not be taken for: a plan, its approval included, or finished work
// before a person approved it. Loaded recipes and plain events: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { commandLines } from '../../src/cli/serve-lines.ts';
import { boardRow, describeLane } from '../../src/cli/status.ts';
import { check } from '../../src/engine/admit.ts';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { planEffects } from '../../src/engine/plan-comment.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { GATE_OUTPUT } from '../../src/engine/recipes.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import type { Event } from '../../src/schemas/events.ts';
import { PilotScopeOutDoc } from '../../src/schemas/pilot-scope.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { scopeDoc } from '../helpers/pilot-scope.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { plannedOrder } from '../helpers/stocktake-walk.ts';

const brewer = (name: string, fields: Record<string, unknown> = {}) => ({
  path: `brewers/${name}.md`,
  text: brewerText(name, fields),
});
const loaded = loadRecipes({
  recipes: [
    {
      path: 'recipes/spike.jsonc',
      text: recipeText('spike', [
        brewerStep('plan', 'trial'),
        brewerStep('formulate', 'scoper'),
        brewerStep('trial', 'trial'),
      ]),
    },
  ],
  brewers: [
    brewer('scoper', { output: { doc: 'scope.md', schema: 'pilotScope' } }),
    brewer('trial'),
  ],
});
assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));

const context: Context = {
  now: new Date('2026-10-15T12:00:00.000Z'),
  reminderMs: 48 * 3_600_000,
  routingMs: 3_600_000,
  recipes: loaded.recipes,
};
const at = '2026-10-15T12:00:00.000Z';
const by = { by: 'octocat', via: 'comment' } as const;

/** `events` and what the engine records for `command` after them. */
const run = (events: readonly Event[], command: Command, within = context): Event[] => {
  const decision = decide(fold([...events]), command, within);
  assert.ok(decision.kind === 'accepted', JSON.stringify(decision));
  return [...events, ...decision.events];
};
const started = (stepId: string, attempt = 1) =>
  eventBuilders['step.started']({ at, batchId: 'b1', stepId, attempt });
const finish = (stepId: string, attempt: number, output: unknown): Command => ({
  kind: 'finish',
  batchId: 'b1',
  stepId,
  attempt,
  ending: { kind: 'succeeded', output: output as null },
});
const scope = scopeDoc(['Cache the lookup of a route', 'about 40k']);
const plan = {
  status: 'done',
  summary: 'Planned',
  assumptions: [],
  subOrders: [plannedOrder('one', { title: 'Cache the lookup' })],
};

/** Batch b1 with its scope step running, after a plan step that wrote `planned`. */
const scoping = (planned: unknown = { status: 'done', summary: 'Read', assumptions: [] }) => {
  const ordered: Event[] = [
    eventBuilders['batch.ordered']({
      batchId: 'b1',
      order: { issue: 100 },
      routeBy: '2026-12-31T00:00:00.000Z',
    }),
    recipeChosenBy.label({ batchId: 'b1', recipe: 'spike', reason: 'feature label' }),
    eventBuilders['step.scheduled']({
      batchId: 'b1',
      stepId: 'plan',
      attempt: 1,
      deadlineAt: '2026-10-15T12:30:00.000Z',
    }),
    started('plan'),
  ];
  return [...run(ordered, finish('plan', 1, planned)), started('formulate')];
};

/** Batch b1 Stuck for the review of its scope, after a plan step that wrote `planned`. */
const waiting = (planned?: unknown) => run(scoping(planned), finish('formulate', 1, scope));

const blockedTrial: Command = {
  kind: 'finish',
  batchId: 'b1',
  stepId: 'trial',
  attempt: 1,
  ending: { kind: 'blocked', blockerKind: 'environment', summary: 'Nothing to try it on' },
};

/** The plan comment due for batch b1 of `events`. */
const planComment = async (events: readonly Event[]): Promise<string> => {
  const bodies: string[] = [];
  const effects = planEffects({
    brewery: 'acme/brewery',
    comments: {
      find: async () => undefined,
      read: async () => undefined,
      create: async (_repo, _issue, body) => bodies.push(String(body)),
      edit: async () => 'edited',
    },
  });
  const [key] = effects.due(fold([...events]), 'b1');
  assert.ok(key !== undefined, 'no plan comment is due');
  await effects.target.apply(effectKey.encode(key));
  return bodies.join('\n');
};

describe("a pilot scope's out doc", () => {
  for (const [what, character] of [
    ['a line separator', '\u2028'],
    ['a paragraph separator', '\u2029'],
    ['a bidirectional override', '\u202e'],
    ['an invisible tag character', '\u{e0041}'],
  ] as const) {
    it(`refuses ${what} in a point`, () => {
      const read = PilotScopeOutDoc.safeParse(scopeDoc([`one${character}two`, 'about 40k']));
      assert.deepEqual(
        read.error?.issues.map(({ path }) => path.join('.')),
        ['points.0.text'],
      );
    });
  }
});

describe("a pilot scope beside a plan's review", () => {
  it('leaves the plan comment waiting for no review', async () => {
    const text = await planComment(waiting(plan));
    assert.match(text, /Cache the lookup/);
    assert.doesNotMatch(text, /Waiting for you|foedrum approve/);
  });

  it("never shows its approval as the plan's in the plan comment", async () => {
    const approved = run(waiting(plan), { kind: 'approve', batchId: 'b1', ...by });
    assert.doesNotMatch(await planComment(approved), /Approved by/);
  });

  it('is on tap with no approved plan in the lane line', () => {
    const approved = run(waiting(), { kind: 'approve', batchId: 'b1', ...by });
    const done = run(
      [...approved, started('trial')],
      finish('trial', 1, { status: 'done', summary: 'Tried it', assumptions: [] }),
    );
    const batch = fold(done).batches.get('b1') ?? assert.fail('no batch b1');
    assert.deepEqual(describeLane(batch, '100'), { lane: 'on tap', detail: '' });
  });

  it('links no plan comment from the status comment, since none shows the scope', () => {
    const batch = fold(waiting(plan)).batches.get('b1') ?? assert.fail('no batch b1');
    const url = 'https://github.com/acme/brewery/issues/100#issuecomment-1';
    const text = renderStatus(
      batch,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      url,
    );
    assert.match(text, /approve the scope: `formulate` #1\n1\. Cache the lookup/);
  });

  it('shows the points on the watch board after the line that says what they belong to', () => {
    const state = fold(waiting());
    const batch = state.batches.get('b1') ?? assert.fail('no batch b1');
    assert.match(
      boardRow(state, batch, context.now).message,
      /the scope of formulate #1 is ready for your review \(foedrum stuck\); 1\. Cache the lookup of a route \(tokens: about 40k\)/,
    );
  });
});

describe('a recorded lauter', () => {
  it('of a batch the log never ordered is refused, as the fold refuses it', () => {
    const resumed = eventBuilders['batch.resumed']({ batchId: 'b2', ...by, action: 'lauter' });
    const checked = check(fold(waiting()), resumed);
    assert.equal(checked.kind, 'refused');
    assert.match(checked.kind === 'refused' ? checked.reason : '', /b2/);
  });
});

describe("serve's line for an approval", () => {
  const who = 'bea as foedrum-consultant';
  const approve: Command = { kind: 'approve', batchId: 'b1', by: who, via: 'terminal' };
  const approvalOf = (stepId: string) =>
    eventBuilders['batch.approved']({ batchId: 'b1', stepId, attempt: 1, by: who });

  it("says a scope was approved, and by whom, for a pilot's scope", () => {
    const before = waiting();
    const approved = run(before, approve);
    assert.deepEqual(commandLines(fold(approved), approved.slice(before.length)), [
      '#100  spike  scope approved by foedrum-consultant',
    ]);
  });

  it('still says a scope was approved once the step that wrote it runs again', () => {
    const before = waiting();
    const approved = run(before, approve);
    const blocked = run([...approved, started('trial')], blockedTrial);
    const again = run(blocked, {
      kind: 'rewind',
      batchId: 'b1',
      toStepId: 'formulate',
      shas: { 'acme/api': 'a'.repeat(40) },
      ...by,
    });
    const approval = approved.slice(before.length).filter(({ type }) => type === 'batch.approved');
    assert.deepEqual(commandLines(fold(again), approval), [
      '#100  spike  scope approved by foedrum-consultant',
    ]);
  });

  it('still says a plan was approved for a plan, in a batch that holds a scope too', () => {
    assert.deepEqual(commandLines(fold(waiting(plan)), [approvalOf('plan')]), [
      '#100  spike  plan approved by foedrum-consultant',
    ]);
  });

  /** The end of attempt 1 of `stepId` as a human gate's, which waits for a go. */
  const gateReached = (stepId: string) =>
    eventBuilders['step.finished']({
      at,
      batchId: 'b1',
      stepId,
      attempt: 1,
      outcome: { kind: 'succeeded', output: { ...GATE_OUTPUT } },
    });

  it('says a go was given at the gate, and by whom, for a human gate', () => {
    assert.deepEqual(commandLines(fold(scoping(GATE_OUTPUT)), [approvalOf('plan')]), [
      '#100  spike  go given at plan by foedrum-consultant',
    ]);
  });

  it('names the step of a later gate, in a batch that planned before it', () => {
    const gated = [...scoping(plan), gateReached('formulate')];
    assert.deepEqual(commandLines(fold(gated), [approvalOf('formulate')]), [
      '#100  spike  go given at formulate by foedrum-consultant',
    ]);
  });

  it('still says a plan was approved for a plan, in a batch that holds a gate too', () => {
    const gated = [...scoping(plan), gateReached('formulate')];
    assert.deepEqual(commandLines(fold(gated), [approvalOf('plan')]), [
      '#100  spike  plan approved by foedrum-consultant',
    ]);
  });
});

describe('a rewind past a pilot scope', () => {
  const rewind: Command = { kind: 'rewind', batchId: 'b1', toStepId: 'trial', shas: {}, ...by };
  /** Batch b1 with its scope approved and then its trial blocked. */
  const blockedPastApproval = (): Event[] => {
    const approved = run(waiting(), { kind: 'approve', batchId: 'b1', ...by });
    return run([...approved, started('trial')], blockedTrial);
  };
  // An accepted rewind needs a commit to go back to.
  const withCommit = { ...rewind, shas: { 'acme/api': 'a'.repeat(40) } };
  const rewoundAndScheduled = (events: readonly Event[]) =>
    events.map((event) =>
      event.type === 'step.scheduled'
        ? `${event.type} ${event.stepId} #${event.attempt}`
        : event.type,
    );

  it('is accepted to a blocked trial once the scope is approved', () => {
    const blocked = blockedPastApproval();
    const added = run(blocked, withCommit).slice(blocked.length);
    assert.deepEqual(rewoundAndScheduled(added), ['batch.rewound', 'step.scheduled trial #2']);
  });

  it('is accepted to a step the batch never reached, past the approved scope', () => {
    // The recipe gained a step after the scope since the batch passed there, so the rewind must
    // read the work before it as finished.
    const edited: Context = {
      ...context,
      recipes: fakeRecipes({ spike: fakeRecipe({ steps: ['plan', 'formulate', 'measure'] }) }),
    };
    const blocked = blockedPastApproval();
    const added = run(blocked, { ...withCommit, toStepId: 'measure' }, edited).slice(
      blocked.length,
    );
    assert.deepEqual(rewoundAndScheduled(added), ['batch.rewound', 'step.scheduled measure #1']);
  });

  it('is refused while no scope of the step is approved, though one succeeded', () => {
    const retried = run(waiting(), { kind: 'retry', batchId: 'b1', ...by });
    const blocked = run([...retried, started('formulate', 2)], {
      kind: 'finish',
      batchId: 'b1',
      stepId: 'formulate',
      attempt: 2,
      ending: { kind: 'blocked', blockerKind: 'environment', summary: 'No order to scope' },
    });
    const decision = decide(fold(blocked), rewind, context);
    assert.equal(decision.kind, 'refused', JSON.stringify(decision));
    assert.match(
      decision.kind === 'refused' ? decision.reason : '',
      /step formulate, before it, is unfinished/,
    );
  });

  it('is refused while the scope a later attempt wrote is not approved, its first having failed', () => {
    const block = (attempt: number): Command => ({
      kind: 'finish',
      batchId: 'b1',
      stepId: 'formulate',
      attempt,
      ending: { kind: 'blocked', blockerKind: 'environment', summary: 'No order to scope' },
    });
    const again: Command = { kind: 'retry', batchId: 'b1', ...by };
    const second = [...run(run(scoping(), block(1)), again), started('formulate', 2)];
    const reviewed = run(second, finish('formulate', 2, scope));
    const third = [...run(reviewed, again), started('formulate', 3)];
    // With a commit to go back to, only the unapproved scope can refuse the rewind.
    const shas = { 'acme/api': 'a'.repeat(40) };
    const decision = decide(fold(run(third, block(3))), { ...rewind, shas }, context);
    assert.equal(decision.kind, 'refused', JSON.stringify(decision));
    assert.match(
      decision.kind === 'refused' ? decision.reason : '',
      /step formulate, before it, is unfinished/,
    );
  });

  it("is refused while the scope of a parallel group's child is not approved", () => {
    // A loaded recipe groups only Tasters, so only the fake puts a scope step in a group.
    const grouped: Context = {
      ...context,
      recipes: fakeRecipes({
        spike: fakeRecipe({
          steps: ['pilots', 'trial'],
          groups: { pilots: ['formulate', 'probe'] },
        }),
      }),
    };
    const children = ['formulate', 'probe'];
    const inGroup: Event[] = [
      eventBuilders['batch.ordered']({
        batchId: 'b1',
        order: { issue: 100 },
        routeBy: '2026-12-31T00:00:00.000Z',
      }),
      recipeChosenBy.label({ batchId: 'b1', recipe: 'spike', reason: 'feature label' }),
      ...children.map((stepId) =>
        eventBuilders['step.scheduled']({
          batchId: 'b1',
          stepId,
          attempt: 1,
          deadlineAt: '2026-10-15T12:30:00.000Z',
        }),
      ),
      ...children.map((stepId) => started(stepId)),
    ];
    const probed = run(
      inGroup,
      finish('probe', 1, { status: 'done', summary: 'Probed', assumptions: [] }),
      grouped,
    );
    const reviewed = run(probed, finish('formulate', 1, scope), grouped);
    // A scope's review offers no rewind, so the batch moves on to a stop that does.
    const retried = run(reviewed, { kind: 'retry', batchId: 'b1', ...by }, grouped);
    const blocked = run(
      [...retried, started('formulate', 2)],
      {
        kind: 'finish',
        batchId: 'b1',
        stepId: 'formulate',
        attempt: 2,
        ending: { kind: 'blocked', blockerKind: 'environment', summary: 'No order to scope' },
      },
      grouped,
    );
    // With a commit to go back to, only the unapproved scope can refuse the rewind.
    const shas = { 'acme/api': 'a'.repeat(40) };
    const decision = decide(fold(blocked), { ...rewind, shas }, grouped);
    assert.equal(decision.kind, 'refused', JSON.stringify(decision));
    assert.match(
      decision.kind === 'refused' ? decision.reason : '',
      /step pilots, before it, is unfinished/,
    );
  });
});
