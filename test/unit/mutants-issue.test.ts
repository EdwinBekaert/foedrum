// Which survivors reach the mutants issue and the pull request's note beyond the plain cap: each
// blocking step of a batch, the recipe an attempt ran under, an open issue GitHub could not take more
// in, and a batch that gets no note. The command log is the real one on a store in memory, the code
// host a fake GitHub API, and no process starts.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import type { State } from '../../src/engine/fold.ts';
import { mutantsCapEffects } from '../../src/engine/mutants-cap.ts';
import { pullRequestKey } from '../../src/engine/pull-request.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { MutantRecord } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { done } from '../helpers/follow-on-endings.ts';
import { LEFTOVERS_ISSUE, mutantsHost } from '../helpers/mutants-host.ts';
import { mutantRecord } from '../helpers/readings.ts';
import { blockedOn, clampSurvivor as clamp } from '../helpers/survivor-rounds.ts';

const batchId = '12-1';
const now = new Date('2026-12-22T09:00:00.000Z');
const web = 'https://github.com/acme/web/pull/31';

const swapped = mutantRecord({
  file: 'src/add.ts',
  line: 2,
  original: 'return a + b;',
  replacement: 'return b + a;',
  description: 'swap the sum',
});

const recipes = fakeRecipes({
  two: fakeRecipe({
    steps: ['implement', 'brett', 'second', 'taste'],
    blockingBrett: ['brett', 'second'],
    routes: { brett: { findings: 'implement' }, second: { findings: 'implement' } },
    maxRounds: 1,
    pullRequests: [web],
  }),
  other: fakeRecipe({ steps: ['implement'], pullRequests: [web] }),
});

const lived = (survivor: MutantRecord): Ending =>
  blockedOn(survivor.file, survivor.line, 'the tests let a mutant survive');

describe('mutantsCapEffects beyond the plain cap', () => {
  let store: EventStore;
  let log: CommandLog;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
  });
  afterEach(() => store.close());

  const accept = (command: Parameters<CommandLog['issue']>[0]): void => {
    const decision = log.issue(command, now);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  const run = (
    stepId: string,
    ending: Ending,
    mutants?: readonly MutantRecord[],
    repo = 'acme/web',
  ): void => {
    const attempts = log.state().batches.get(batchId)?.steps.get(stepId)?.attempts;
    const ref = { batchId, stepId, attempt: Math.max(...(attempts?.keys() ?? [])) };
    const worktree = { repo, path: `/w/${stepId}`, branch: stepId };
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({
        at: '2026-12-22T08:00:00.000Z',
        ...ref,
        worktree: { ...worktree, commit: 'c'.repeat(40) },
      }),
    });
    accept({ kind: 'finish', ...ref, ending, ...(mutants === undefined ? {} : { mutants }) });
  };
  /** Both blocking steps reach their cap with one survivor each, `second` in `secondRepo`. */
  const atCaps = (secondRepo = 'acme/web'): void => {
    accept({ kind: 'order', batchId, order: { issue: 12 } });
    accept({ kind: 'route', batchId, recipe: 'two', reason: 'label', source: 'label' });
    run('implement', done());
    run('brett', lived(clamp), [clamp]);
    run('implement', done());
    run('brett', lived(clamp), [clamp]);
    run('second', lived(swapped), [swapped], secondRepo);
    run('implement', done());
    run('brett', done(), []);
    run('second', lived(swapped), [swapped], secondRepo);
  };
  const opened = (): void => {
    const key = effectKey.encode(pullRequestKey(batchId));
    accept({ kind: 'record', event: eventBuilders['effect.applied']({ key, result: web }) });
  };
  const ship = (): void => {
    run('taste', done());
    opened();
    accept({
      kind: 'record',
      event: eventBuilders['pull_request.ended']({ batchId, pullRequest: web, state: 'merged' }),
    });
  };
  /** Each effect due from `state`, applied over `host`. */
  const post = async (
    host: ReturnType<typeof mutantsHost>['host'],
    state: State = log.state(),
  ): Promise<void> => {
    const effects = mutantsCapEffects({ host, recipes, subOrderLines: 1500 });
    for (const key of effects.due(state, batchId)) {
      const encoded = effectKey.encode(key);
      await effects.target.find(encoded);
      await effects.target.apply(encoded);
    }
  };

  it("lists each blocking step's survivors under that step, in one section", async () => {
    atCaps();
    ship();
    const { host, issues } = mutantsHost();
    await post(host);
    assert.equal(issues().length, 1);
    const body = issues()[0]?.body ?? '';
    assert.equal(body.split('### Batch `12-1`').length - 1, 1, body);
    assert.match(body, /Step `brett`:\n\n```text\nsrc\/clamp\.ts:7: [^\n]*clamp at ten\n```/);
    assert.match(body, /Step `second`:\n\n```text\nsrc\/add\.ts:2: [^\n]*swap the sum\n```/);
  });

  it("files each repository's survivors in a mutants issue of that repository", async () => {
    atCaps('acme/lib');
    ship();
    const { host, api } = mutantsHost();
    await post(host);
    const bodiesIn = (repo: string): string =>
      (api.issues[repo] ?? []).map(({ body }) => body).join('\n');
    assert.match(bodiesIn('acme/web'), /clamp at ten/);
    assert.doesNotMatch(bodiesIn('acme/web'), /swap the sum/);
    assert.match(bodiesIn('acme/lib'), /swap the sum/);
    assert.doesNotMatch(bodiesIn('acme/lib'), /clamp at ten/);
  });

  it('files the survivors by the recipe their attempt ran under, not one chosen since', async () => {
    atCaps();
    ship();
    const state = log.state();
    const batch = state.batches.get(batchId);
    assert.ok(batch?.recipe);
    const rechosen = { ...batch, recipe: { ...batch.recipe, name: 'other' } };
    const { host, issues } = mutantsHost();
    await post(host, { ...state, batches: new Map(state.batches).set(batchId, rechosen) });
    assert.match(issues()[0]?.body ?? '', /clamp at ten/);
  });

  it('opens a new mutants issue when the open one has no room left in its body', async () => {
    atCaps();
    ship();
    const body = `${LEFTOVERS_ISSUE}\n\n${'a person wrote much. '.repeat(3_120)}`;
    const full = { number: 7, labels: [], author: 'ann', title: 'Mutants', body };
    const { host, issues } = mutantsHost({ issues: [full] });
    await post(host);
    assert.equal(issues().length, 2);
    assert.equal(issues()[0]?.body, body);
    assert.match(issues()[1]?.body ?? '', /clamp at ten/);
  });

  it("adds to an open issue whose body is then exactly GitHub's longest", async () => {
    atCaps();
    ship();
    const open = (body: string) =>
      mutantsHost({ issues: [{ number: 7, labels: [], author: 'ann', title: 'Mutants', body }] });
    // What the batch adds to a body, measured on a short one.
    const short = open(LEFTOVERS_ISSUE);
    await post(short.host);
    const added = (short.issues()[0]?.body ?? '').length - LEFTOVERS_ISSUE.length;
    const longest = 65_536;
    const { host, issues } = open(LEFTOVERS_ISSUE.padEnd(longest - added, 'x'));
    await post(host);
    assert.equal(issues().length, 1);
    assert.equal(issues()[0]?.body?.length, longest);
  });

  it('posts no note on the pull request of a cancelled batch', async () => {
    atCaps();
    accept({ kind: 'cancel', batchId, by: 'ann', via: 'terminal' });
    opened();
    const { host, comments } = mutantsHost();
    await post(host);
    assert.deepStrictEqual(comments, []);
  });

  it('posts no note once the status comment showed the end of the batch', async () => {
    atCaps();
    ship();
    const key = effectKey.encode({ batchId, effect: 'status.1' });
    const result = { comment: 1, digest: '0123456789abcdef' };
    accept({ kind: 'record', event: eventBuilders['effect.applied']({ key, result }) });
    const { host, comments } = mutantsHost();
    await post(host);
    assert.deepStrictEqual(comments, []);
  });
});
