// The merge brief's Risk left names each mutant a Gauger's round dismissed as equivalent with the
// round's reason, since red takes that reason on trust (#1965).

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { type MergeBriefHost, mergeBriefEffects } from '../../src/engine/merge-brief-post.ts';
import { pullRequestKey, pushKey } from '../../src/engine/pull-request.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { DISMISSED_AS_EQUIVALENT, dismissedTexts } from '../../src/engine/survivors.ts';
import type { MutantRecord } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';

const url = 'https://github.com/acme/web/pull/12';
const now = new Date('2026-10-26T09:00:00.000Z');
const head = 'a'.repeat(40);
const recipes = fakeRecipes({
  mutated: fakeRecipe({
    steps: ['implement', 'mutants', 'open'],
    actions: { open: 'openPullRequest' },
    pullRequests: [],
  }),
  // The mutant step's findings go back to the Gauger once.
  gauged: fakeRecipe({
    steps: ['gauge', 'implement', 'mutants', 'open'],
    actions: { open: 'openPullRequest' },
    routes: { mutants: { findings: 'gauge' } },
    maxRounds: 1,
    pullRequests: [],
  }),
});
const saying = (summary: string): Ending => ({
  kind: 'succeeded',
  output: { status: 'done', summary, assumptions: [] },
});

const mutantAt = (line: number, reason: string): MutantRecord => ({
  file: 'src/clamp.ts',
  line,
  description: `edit ${line}`,
  original: 'return n > 10 ? 10 : n;',
  replacement: `return n >= ${line} ? 10 : n;`,
  verdict: { kind: 'invalid', reason },
  durationMs: 0,
});

describe('the mutants a round dismissed as equivalent, in the merge brief (#1965)', () => {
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
  const run = (stepId: string, mutants: MutantRecord[], ending = saying('Done')): void => {
    const attempts = log.state().batches.get('web-7')?.steps.get(stepId)?.attempts;
    const attempt = Math.max(...(attempts?.keys() ?? []));
    assert.equal(attempts?.get(attempt)?.phase, 'scheduled', `${stepId} is scheduled`);
    const ref = { batchId: 'web-7', stepId, attempt };
    const worktree = {
      repo: 'acme/web',
      path: `/w/${stepId}/${attempt}`,
      branch: stepId,
      commit: head,
    };
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref, worktree }),
    });
    accept({ kind: 'finish', ...ref, ending, mutants });
  };
  const ordered = (recipe: string): void => {
    accept({ kind: 'order', batchId: 'web-7', order: { issue: 7 } });
    accept({ kind: 'route', batchId: 'web-7', recipe, reason: 'label', source: 'label' });
  };
  /** The brief of a batch whose mutants step ended with `mutants`. */
  const briefOf = async (mutants: MutantRecord[]): Promise<string> => {
    ordered('mutated');
    run('implement', []);
    run('mutants', mutants);
    return posted();
  };
  /** The brief posted once the open step, scheduled, opens the pull request and its checks pass. */
  const posted = async (): Promise<string> => {
    const attempt = 1;
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: 'web-7',
        stepId: 'open',
        attempt,
      }),
    });
    accept({
      kind: 'record',
      event: eventBuilders['effect.applied']({
        key: effectKey.encode(pushKey('web-7', 1)),
        result: { branch: 'foedrum/web-7/acme.web', commit: head, from: 'start' },
      }),
    });
    accept({
      kind: 'record',
      event: eventBuilders['effect.applied']({
        key: effectKey.encode(pullRequestKey('web-7')),
        result: url,
      }),
    });
    accept({ kind: 'finish', batchId: 'web-7', stepId: 'open', attempt, ending: saying('Opened') });
    accept({
      kind: 'record',
      event: eventBuilders['pull_request.checks_finished']({
        batchId: 'web-7',
        pullRequest: url,
        head,
        checks: [{ name: 'ci/build', kind: 'check_run', conclusion: 'success' }],
      }),
    });
    const bodies: string[] = [];
    const host: MergeBriefHost = {
      find: async () => undefined,
      create: async (_repo, _number, body) => bodies.push(body),
      title: async () => 'Add a --json flag',
      hidden: async () => 'gone',
      hide: async () => 'gone',
    };
    const effects = mergeBriefEffects({ host, recipes, redProof: () => undefined });
    for (const key of effects.due(log.state(), 'web-7')) {
      await effects.target.apply(effectKey.encode(key));
    }
    const [body] = bodies;
    assert.ok(body, 'a brief was posted');
    return body;
  };

  it("the brief's risk left names a dismissed mutant with its edit and the round's reason", async () => {
    const body = await briefOf([
      mutantAt(3, `${DISMISSED_AS_EQUIVALENT}the clamp is never above ten`),
    ]);
    assert.match(
      body,
      /- `mutants`: dismissed as equivalent: src\/clamp\.ts:3 return n &gt; 10 \? 10 : n; → return n &gt;= 3 \? 10 : n;: the clamp is never above ten\n/,
    );
  });

  it('names no mutant that is invalid for another reason', async () => {
    const body = await briefOf([mutantAt(3, 'the edit changes no line the batch added')]);
    assert.doesNotMatch(body, /dismissed as equivalent/);
  });

  // The round's dismissal is what red passed the round on, so the brief names it whatever mutants
  // the later attempt of the mutant step proposes (#1992).
  it('names the mutant a round dismissed when the later attempt of the mutant step proposes another', async () => {
    ordered('gauged');
    run('gauge', []);
    run('implement', []);
    const survivor: MutantRecord = { ...mutantAt(3, ''), verdict: { kind: 'survived' } };
    run('mutants', [survivor], {
      kind: 'blocked',
      blockerKind: 'findings',
      summary: 'A mutant survives',
      findings: [
        { severity: 'major', why: 'The mutant is alive', introduced: true, file: 'src/clamp.ts' },
      ],
    });
    run('gauge', [], {
      kind: 'succeeded',
      output: {
        status: 'done',
        summary: 'Answered',
        assumptions: [],
        dispositions: [
          {
            disposition: 'dismissed',
            file: 'src/clamp.ts',
            line: 3,
            why: 'the clamp is never above ten',
          },
        ],
      },
    });
    run('implement', []);
    const other: MutantRecord = {
      ...mutantAt(5, ''),
      verdict: { kind: 'killed', by: 'clamps at ten' },
    };
    run('mutants', [other]);
    const body = await posted();
    assert.match(
      body,
      /- `mutants`: dismissed as equivalent: src\/clamp\.ts:3 return n &gt; 10 \? 10 : n; → return n &gt;= 3 \? 10 : n;: the clamp is never above ten\n/,
    );
  });
});

describe('dismissedTexts', () => {
  const same = (text: string) => text;

  it('names at most ten and counts the rest', () => {
    const mutants = Array.from({ length: 12 }, (_, at) =>
      mutantAt(at + 1, `${DISMISSED_AS_EQUIVALENT}reason ${at + 1}`),
    );
    const texts = dismissedTexts(mutants, same);
    assert.equal(texts.length, 11);
    assert.equal(
      texts[0],
      'dismissed as equivalent: src/clamp.ts:1 return n > 10 ? 10 : n; → return n >= 1 ? 10 : n;: reason 1',
    );
    assert.equal(texts[9]?.endsWith(': reason 10'), true);
    assert.equal(texts[10], 'and 2 more dismissed as equivalent');
  });

  // Since #1988 no dismissal is written without its edit, so the empty `→ :` shape is gone; a
  // record with no edit is named by its place and reason alone (#1992).
  it('names a record that carries no edit by its place and reason alone', () => {
    const { original, replacement, ...plain } = mutantAt(4, `${DISMISSED_AS_EQUIVALENT}no change`);
    assert.deepStrictEqual(dismissedTexts([plain], same), [
      'dismissed as equivalent: src/clamp.ts:4: no change',
    ]);
  });

  it('is empty for no mutants and for a mutant that was not dismissed', () => {
    assert.deepStrictEqual(dismissedTexts(undefined, same), []);
    assert.deepStrictEqual(dismissedTexts([mutantAt(1, 'another reason')], same), []);
  });
});
