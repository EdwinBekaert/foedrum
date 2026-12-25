// A pilot's scope waits for its review (#1981): the step of a `pilotScope` brewer leaves the batch
// Stuck as `plan_review`, approve goes on to the next step, and every surface shows the scope's
// points. Loaded recipes and plain events: no process starts.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { formatStatus } from '../../src/cli/status.ts';
import { formatStuck } from '../../src/cli/stuck.ts';
import { check } from '../../src/engine/admit.ts';
import { batchState } from '../../src/engine/batch-state.ts';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { type Batch, fold } from '../../src/engine/fold.ts';
import { laneLabel } from '../../src/engine/lane-labels.ts';
import { plainWhole } from '../../src/engine/plain-within.ts';
import { knownCommits } from '../../src/engine/pull-request.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import type { Event } from '../../src/schemas/events.ts';
import { MAX_POINT, MAX_TOKEN_HINT, MOST_POINTS } from '../../src/schemas/pilot-scope.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const brewer = (name: string, fields: Record<string, unknown> = {}) => ({
  path: `brewers/${name}.md`,
  text: brewerText(name, fields),
});
const recipe = (name: string, steps: readonly unknown[], fields: Record<string, unknown> = {}) => ({
  path: `recipes/${name}.jsonc`,
  text: recipeText(name, steps, fields),
});
const scoper = brewer('scoper', { output: { doc: 'scope.md', schema: 'pilotScope' } });

const loaded = loadRecipes({
  recipes: [
    recipe('spike', [
      brewerStep('formulate', 'scoper'),
      brewerStep('trial', 'trial'),
      // A lauter step, so only the scope's review can be what refuses a lauter.
      brewerStep('fix', 'scoper', {
        interactive: true,
        prompt: 'Walk through it with me.',
        chosenBy: 'lauter',
      }),
    ]),
  ],
  brewers: [scoper, brewer('trial')],
});
assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));

const context: Context = {
  now: new Date('2026-10-15T12:00:00.000Z'),
  reminderMs: 48 * 3_600_000,
  routingMs: 3_600_000,
  recipes: loaded.recipes,
};
const atNow = '2026-10-15T12:00:00.000Z';
const by = { by: 'octocat', via: 'comment' } as const;

const point = (number: number, text: string, tokenHint: string) => ({ number, text, tokenHint });
const firstPoint = point(1, 'Cache the lookup of a route', 'about 40k');
const secondPoint = point(2, 'Measure the slowest query', 'under 15k');
const scopeOf = (...points: ReturnType<typeof point>[]) => ({
  status: 'done',
  summary: 'Scoped the pilot',
  assumptions: [],
  points,
});
const scope = scopeOf(firstPoint, secondPoint);
const digestOf = (output: unknown): string =>
  createHash('sha256').update(JSON.stringify(output)).digest('hex').slice(0, 16);

const scheduled = (stepId: string, attempt = 1) =>
  eventBuilders['step.scheduled']({
    batchId: 'b1',
    stepId,
    attempt,
    deadlineAt: '2026-10-15T12:30:00.000Z',
  });
const started = (stepId: string, attempt = 1) =>
  eventBuilders['step.started']({ at: atNow, batchId: 'b1', stepId, attempt });

/** `events` and what the engine records for `command` after them. */
const run = (events: readonly Event[], command: Command): Event[] => {
  const decision = decide(fold([...events]), command, context);
  assert.ok(decision.kind === 'accepted', JSON.stringify(decision));
  return [...events, ...decision.events];
};
const finish = (stepId: string, attempt: number, output: unknown): Command => ({
  kind: 'finish',
  batchId: 'b1',
  stepId,
  attempt,
  ending: { kind: 'succeeded', output: output as null },
});
const approve: Command = { kind: 'approve', batchId: 'b1', ...by };
const lauter: Command = { kind: 'lauter', batchId: 'b1', ...by };
const retry: Command = { kind: 'retry', batchId: 'b1', ...by };

const running = (): Event[] => [
  eventBuilders['batch.ordered']({
    batchId: 'b1',
    order: { issue: 100 },
    routeBy: '2026-12-31T00:00:00.000Z',
  }),
  recipeChosenBy.label({ batchId: 'b1', recipe: 'spike', reason: 'feature label' }),
  scheduled('formulate'),
  started('formulate'),
];
const batchOf = (events: readonly Event[]): Batch =>
  fold([...events]).batches.get('b1') ?? assert.fail('no batch b1');
/** Batch b1 once its scope step wrote `output`, which must leave it waiting for a review. */
const waiting = (output: unknown = scope): Event[] => {
  const events = run(running(), finish('formulate', 1, output));
  const { lane } = batchOf(events);
  assert.equal(
    lane.kind === 'stuck' ? lane.reason.kind : lane.kind,
    'plan_review',
    'the scope step does not wait for a review',
  );
  return events;
};
/** What a person reads of the batch on each surface. */
const surfaces = (events: readonly Event[]) => ({
  comment: renderStatus(batchOf(events)),
  status: formatStatus(fold([...events])),
  stuck: formatStuck(fold([...events])),
});
const surfaceNames = ['comment', 'status', 'stuck'] as const;
const commandOf = {
  comment: 'the status comment',
  status: 'foedrum status',
  stuck: 'foedrum stuck',
} as const;
const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

describe("decide: a pilot scope's review (#1981)", () => {
  it('leaves the batch Stuck as plan_review, offering approve, retry, recipe and cancel', () => {
    const events = run(running(), finish('formulate', 1, scope));
    const added = events.slice(running().length);
    assert.deepEqual(
      added.map(({ type }) => type),
      ['step.finished', 'batch.stuck'],
    );
    const stuck = added.at(-1);
    assert.ok(stuck?.type === 'batch.stuck' && stuck.reason.kind === 'plan_review');
    assert.equal(stuck.reason.stepId, 'formulate');
    assert.equal(stuck.reason.attempt, 1);
    assert.deepEqual(stuck.options, ['approve', 'retry', 'recipe', 'cancel']);
  });

  it("records the approval of the scope's digest and runs the next step, not on tap", () => {
    const events = waiting();
    assert.deepEqual(run(events, approve).slice(events.length), [
      eventBuilders['batch.approved']({
        batchId: 'b1',
        stepId: 'formulate',
        attempt: 1,
        plan: digestOf(scope),
        ...by,
        at: atNow,
      }),
      scheduled('trial'),
    ]);
  });

  it('admits a recorded approval only with the digest of its scope', () => {
    const events = waiting();
    const other = digestOf(scopeOf(firstPoint));
    const refused = check(
      fold(events),
      eventBuilders['batch.approved']({
        batchId: 'b1',
        stepId: 'formulate',
        attempt: 1,
        plan: other,
        ...by,
        at: atNow,
      }),
    );
    assert.equal(refused.kind, 'refused');
    const reason = refused.kind === 'refused' ? refused.reason : '';
    assert.ok(reason.includes(digestOf(scope)) && reason.includes(other), reason);
  });

  it('refuses a lauter, though its recipe has a lauter step', () => {
    const decision = decide(fold(waiting()), lauter, context);
    assert.equal(decision.kind, 'refused', JSON.stringify(decision));
    assert.match(decision.kind === 'refused' ? decision.reason : '', /lauter|scope/i);
  });

  it('refuses a recorded lauter of it', () => {
    const resumed = eventBuilders['batch.resumed']({ batchId: 'b1', ...by, action: 'lauter' });
    assert.equal(check(fold(waiting()), resumed).kind, 'refused');
  });

  it('scopes again in the same step on a retry, and approve signs off the new scope', () => {
    const again = scopeOf(point(1, 'Drop the cache and index the table', 'about 25k'));
    const retried = run(waiting(), retry);
    assert.deepEqual(
      retried.slice(-1).map((event) => event.type === 'step.scheduled' && event.stepId),
      ['formulate'],
    );
    const second = run([...retried, started('formulate', 2)], finish('formulate', 2, again));
    for (const name of surfaceNames) {
      const text = surfaces(second)[name];
      assert.ok(text.includes('Drop the cache and index the table'), `${name}:\n${text}`);
      assert.ok(!text.includes(secondPoint.text), `${name} shows the old scope:\n${text}`);
    }
    const approved = run(second, approve).slice(second.length);
    assert.ok(approved[0]?.type === 'batch.approved');
    assert.equal(approved[0].attempt, 2);
    assert.equal(approved[0].plan, digestOf(again));
  });

  it('ends with no pull request after its approval, waiting on no sub-order', () => {
    const approved = run(waiting(), approve);
    const done = run(
      [...approved, started('trial')],
      finish('trial', 1, { status: 'done', summary: 'Tried it', assumptions: [] }),
    );
    const batch = batchOf(done);
    assert.deepEqual(batch.lane, { kind: 'on_tap', pullRequests: [] });
    assert.deepEqual(batchState(batch), { kind: 'done', how: { kind: 'no_pull_request' } });
    assert.equal(laneLabel(batch), undefined);
    const comment = renderStatus(batch);
    assert.match(comment, /no pull request/i);
    assert.doesNotMatch(comment, /plan approved|sub-orders|\bplan\b/i);
  });
});

describe('what a person reads of a pilot scope that waits for its review (#1981)', () => {
  for (const name of surfaceNames) {
    it(`shows each point numbered with its token hint in ${commandOf[name]}`, () => {
      const text = surfaces(waiting())[name];
      let after = 0;
      for (const { number, text: said, tokenHint } of [firstPoint, secondPoint]) {
        const numberedPoint = new RegExp(`\\b${number}[.):]\\s+${escaped(said)}`);
        const found = text.slice(after).search(numberedPoint);
        assert.ok(found >= 0, `point ${number} is missing or out of order:\n${text}`);
        const hint = text.indexOf(tokenHint, after + found);
        assert.ok(hint >= 0, `the token hint of point ${number} is not after it:\n${text}`);
        after = hint + tokenHint.length;
      }
    });

    it(`names the scope, not a plan, and offers no lauter in ${commandOf[name]}`, () => {
      const text = surfaces(waiting())[name];
      assert.match(text, /\bscope\b/i);
      assert.doesNotMatch(text, /\bplan\b/i);
      assert.doesNotMatch(text, /lauter/i);
    });
  }

  const toDecide = 'whether the batch may go on with the scope as it is, or must be scoped again';

  it('asks in the status comment to decide on the scope or have it scoped again', () => {
    const { comment } = surfaces(waiting());
    assert.ok(comment.includes(`\n**You decide**: ${toDecide}\n`), comment);
  });

  it('asks in foedrum stuck to decide on the scope or have it scoped again', () => {
    const { stuck } = surfaces(waiting());
    assert.ok(stuck.includes(`\n  you decide: ${toDecide}\n`), stuck);
  });

  it('lists the points in foedrum status after the line that says what they belong to', () => {
    assert.match(
      surfaces(waiting()).status,
      /the scope of formulate #1 is ready for your review \(foedrum stuck\); 1\. Cache the lookup of a route/,
    );
  });

  it('ends the points with a blank line in the status comment, before the next step', () => {
    assert.match(
      surfaces(waiting()).comment,
      /\n2\. Measure the slowest query \(tokens: under 15k\)\n\nNext: /,
    );
  });

  it("writes the scope review's whole Next line in the status comment", () => {
    const { comment } = surfaces(waiting());
    assert.equal(
      comment.split('\n').find((line) => line.startsWith('Next: ')),
      "Next: read the scope's points; sign it off with `foedrum approve 100`, scope it again with `foedrum retry 100`, or end it with `foedrum cancel 100`. Its other option: `recipe`.",
    );
  });

  // A held proof is the one other stop that names an attempt, as a review does.
  const held = eventBuilders['batch.stuck']({
    batchId: 'b1',
    reason: {
      kind: 'proof_changed',
      stepId: 'formulate',
      attempt: 1,
      repo: 'acme/web',
      issue: 908,
      changes: [{ what: 'body', by: 'stranger', at: atNow }],
      more: 0,
      upTo: atNow,
    },
    options: ['answer', 'cancel'],
  });

  it("asks and offers a held proof's own words, not the scope review's, though it names the scope attempt", () => {
    const { comment, stuck } = surfaces([...waiting(), held]);
    const asked =
      'whether the issue as it is now is still the one to prove, or the proof is left out';
    assert.ok(comment.includes(`\n**You decide**: ${asked}\n`), comment);
    assert.ok(stuck.includes(`\n  you decide: ${asked}\n`), stuck);
    for (const text of [comment, stuck]) {
      assert.match(text, /run the proof on the issue as it is now/);
      assert.match(text, /leave this proof out/);
      assert.doesNotMatch(text, /scoped again|scope it again|sign off the scope/);
    }
  });

  it('lists no points at a stop that is not a review, though it names the scope attempt', () => {
    const texts = surfaces([...waiting(), held]);
    for (const name of surfaceNames) {
      const text = texts[name];
      assert.match(text, /908/, `${name} does not show the stop:\n${text}`);
      assert.ok(!text.includes(firstPoint.text), `${name} lists a point:\n${text}`);
    }
  });

  for (const name of ['comment', 'stuck'] as const) {
    it(`offers approve, retry, recipe and cancel as commands in ${commandOf[name]}`, () => {
      const text = surfaces(waiting())[name];
      for (const option of ['approve', 'retry', 'recipe', 'cancel']) {
        assert.ok(text.includes(`foedrum ${option} 100`), `${option}:\n${text}`);
      }
    });
  }

  for (const name of surfaceNames) {
    it(`shows a point and its token hint as plain text in ${commandOf[name]}`, () => {
      const hostile = point(1, 'Try <!-- marker --> @octocat **now** [x](y)', '<b>@team</b> #3');
      const text = surfaces(waiting(scopeOf(hostile)))[name];
      assert.ok(text.includes(plainWhole(hostile.text)), `${name}:\n${text}`);
      assert.ok(text.includes(plainWhole(hostile.tokenHint)), `${name}:\n${text}`);
      for (const raw of ['<!-- marker', '@octocat', '**now**', '[x](y)', '<b>', '@team']) {
        assert.ok(!text.includes(raw), `${raw} is in ${name}:\n${text}`);
      }
    });

    it(`leaves out a point or a hint that looks like a secret in ${commandOf[name]}`, () => {
      // Built at run time, so no literal here looks like a key.
      const leaked = ['ghp', 'Ab1'.repeat(12)].join('_');
      const output = scopeOf(
        point(1, `Read with ${leaked}`, 'about 40k'),
        point(2, 'Measure the slowest query', `use ${leaked}`),
        point(3, 'Write up what was learned', 'under 5k'),
      );
      const text = surfaces(waiting(output))[name];
      assert.ok(!text.includes(leaked.slice(4)), `${name} shows the key:\n${text}`);
      assert.match(text, /left out: a text of step formulate that looks like a secret/);
      for (const kept of ['about 40k', 'Measure the slowest query', 'Write up what was learned']) {
        assert.ok(text.includes(kept), `${kept} is not in ${name}:\n${text}`);
      }
    });

    it(`shows a commit the batch knows, and no other hex word, in ${commandOf[name]}`, () => {
      const known = '0a'.repeat(20);
      const unknown = '1b'.repeat(20);
      const inWorktree = eventBuilders['step.started']({
        at: atNow,
        batchId: 'b1',
        stepId: 'formulate',
        attempt: 1,
        worktree: { repo: 'acme/api', path: '/work/scope', branch: 'foedrum/scope', commit: known },
      });
      const output = scopeOf(
        point(1, `Start from ${known}`, `as ${known} did`),
        point(2, `Compare with ${unknown}`, 'under 5k'),
      );
      const events = run([...running().slice(0, -1), inWorktree], finish('formulate', 1, output));
      const state = fold(events);
      const text = {
        comment: renderStatus(batchOf(events), undefined, {
          isCommit: knownCommits(state, 'b1'),
        }),
        status: formatStatus(state),
        stuck: formatStuck(state),
      }[name];
      assert.ok(text.includes(`Start from ${known} (tokens: as ${known} did)`), text);
      assert.match(text, /left out: a text of step formulate that looks like a secret/);
      assert.ok(!text.includes(unknown), text);
    });

    it(`shows every point whole at the caps in ${commandOf[name]}`, () => {
      // Characters that escaping makes longer, in words, so no run of them looks like a key.
      const filled = (head: string, length: number): string =>
        `${`${head} ${'<a> & '.repeat(length)}`.slice(0, length - 1)}x`;
      const points = Array.from({ length: MOST_POINTS }, (_, i) =>
        point(
          i + 1,
          filled(`Point ${i + 1}:`, MAX_POINT),
          filled(`Hint ${i + 1}:`, MAX_TOKEN_HINT),
        ),
      );
      const text = surfaces(waiting(scopeOf(...points)))[name];
      for (const { number, text: said, tokenHint } of points) {
        assert.ok(text.includes(plainWhole(said)), `point ${number} is cut or missing in ${name}`);
        assert.ok(text.includes(plainWhole(tokenHint)), `hint ${number} is cut or missing`);
      }
      // GitHub refuses a comment body past 65,536 characters.
      if (name === 'comment') assert.ok(text.length <= 65_536, `${text.length}`);
    });
  }
});

describe("plans and a pilot scope's recipe (#1981)", () => {
  const offered = loadRecipes({
    recipes: [
      recipe('nip', [brewerStep('patch', 'trial')]),
      recipe('spike', [brewerStep('formulate', 'scoper'), brewerStep('trial', 'trial')]),
      recipe('mash', [brewerStep('plan', 'planner')], { type: 'mash' }),
      recipe('mash-in', [brewerStep('innkeep', 'innkeeper', { chooses: 'recipe' })]),
    ],
    brewers: [
      scoper,
      brewer('trial'),
      brewer('planner', { output: { doc: 'plan.md', schema: 'plan' } }),
      brewer('innkeeper', { output: { doc: 'mash-in.md', schema: 'recipeChoice' } }),
    ],
  });
  const choicesOf = (name: string, step: string): string[] => {
    assert.ok(offered.valid, offered.valid ? '' : offered.problems.join('\n'));
    return offered.brewers.find(name, step)?.choices?.map((choice) => choice.name) ?? [];
  };

  it('offers a plan no recipe with a pilotScope step for its sub-orders', () => {
    assert.deepEqual(choicesOf('mash', 'plan'), ['nip']);
  });

  it('still offers that recipe to a step that chooses a recipe for an order: regression test', () => {
    assert.deepEqual(choicesOf('mash-in', 'innkeep'), ['nip', 'spike', 'mash']);
  });
});
