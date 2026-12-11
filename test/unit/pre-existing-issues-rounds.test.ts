// Which round of a Taster's step files a finding its approval marked as there before the change, and
// what the issue's body says of where the mark came from (ADR 1434): only the round the pull
// request's leftovers list, so no issue opens for a finding the pull request never named. Pure: the
// effects' `due` and `target` are called on the folded state.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import {
  type PreExistingHost,
  preExistingIssueEffects,
} from '../../src/engine/pre-existing-issues.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Disposition, TastingFinding } from '../../src/schemas/out-doc.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';

const brewery = 'alice/brewery';
const web = 'https://github.com/acme/web/pull/31';
const now = new Date('2026-11-08T09:00:00.000Z');
const recipes = fakeRecipes({
  // Two Tasters in a line, each sending its findings back to implement once.
  pair: fakeRecipe({
    steps: ['implement', 'taste', 'audit'],
    routes: { taste: { findings: 'implement' }, audit: { findings: 'implement' } },
    maxRounds: 1,
    pullRequests: [web],
  }),
});

const old: TastingFinding = {
  file: 'src/old.ts',
  line: 9,
  severity: 'minor',
  why: 'The retry loop sleeps without a jitter',
  introduced: false,
  confidence: 0.5,
};
const made: TastingFinding = {
  file: 'src/new.ts',
  line: 3,
  severity: 'major',
  why: 'The flag is read twice',
  introduced: true,
  confidence: 0.9,
};
const leftAsIt: Disposition = {
  step: 'taste',
  file: 'src/old.ts',
  line: 9,
  disposition: 'pre-existing',
  why: 'The loop is on main as it was',
};

const done = (dispositions: Disposition[] = []): Ending => ({
  kind: 'succeeded',
  output: { status: 'done', summary: 'Done', assumptions: [], dispositions },
});
const blocked = (findings: TastingFinding[]): Ending => ({
  kind: 'blocked',
  blockerKind: 'findings',
  summary: 'Changes asked',
  findings,
});
const approvedWith = (findings: TastingFinding[]): Ending => ({
  kind: 'succeeded',
  // The round trip leaves an out doc's JSON: the findings' optional keys are not `undefined` there.
  output: {
    status: 'done',
    summary: 'Tasted',
    assumptions: [],
    verdict: 'approve',
    findings: JSON.parse(JSON.stringify(findings)),
  },
});

/** The scheduled attempt of `stepId` of batch 12-1, started and ended with `ending`. */
const run = (log: CommandLog, stepId: string, ending: Ending): void => {
  const attempts = log.state().batches.get('12-1')?.steps.get(stepId)?.attempts;
  const ref = { batchId: '12-1', stepId, attempt: Math.max(...(attempts?.keys() ?? [])) };
  const started = eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref });
  assert.equal(log.issue({ kind: 'record', event: started }, now).kind, 'accepted');
  const finished = log.issue({ kind: 'finish', ...ref, ending }, now);
  assert.equal(finished.kind, 'accepted', JSON.stringify(finished));
};

/**
 * Batch 12-1 whose Taster `taste` approved with `first`, whose Taster `audit` asked for changes,
 * with implement answering with `dispositions`, and whose Tasters approved again, `taste` with
 * `second`; its pull request merged. The issues the effects open for it, by key.
 */
const issuesAfter = async (
  first: TastingFinding[],
  dispositions: Disposition[],
  second: TastingFinding[],
): Promise<{ key: string; body: string }[]> => {
  const store = openSqliteEventStore(':memory:');
  try {
    const log = createCommandLog({ store, recipes });
    const accept = (command: Parameters<CommandLog['issue']>[0]): void => {
      assert.equal(log.issue(command, now).kind, 'accepted');
    };
    accept({ kind: 'order', batchId: '12-1', order: { issue: 12 } });
    accept({ kind: 'route', batchId: '12-1', recipe: 'pair', reason: 'label', source: 'label' });
    run(log, 'implement', done());
    run(log, 'taste', approvedWith(first));
    run(log, 'audit', blocked([made]));
    run(log, 'implement', done(dispositions));
    run(log, 'taste', approvedWith(second));
    run(log, 'audit', approvedWith([]));
    accept({
      kind: 'record',
      event: eventBuilders['pull_request.ended']({
        batchId: '12-1',
        pullRequest: web,
        state: 'merged',
      }),
    });
    const opened: { key: string; body: string }[] = [];
    const host: PreExistingHost = {
      findIssue: async () => undefined,
      openIssue: async (_title, body) => {
        opened.push({ key: '', body });
        return { number: 40 + opened.length, id: 1 };
      },
      createLabel: async () => undefined,
    };
    const effects = preExistingIssueEffects({ host, brewery });
    for (const key of effects.due(log.state(), '12-1')) {
      const encoded = effectKey.encode(key);
      await effects.target.apply(encoded);
      const [issue] = opened.slice(-1);
      assert.ok(issue !== undefined);
      issue.key = key.effect;
    }
    return opened;
  } finally {
    store.close();
  }
};

describe('the rounds a Taster approval marks as there before the change files (#1434)', () => {
  it('files the finding an earlier approving round marked, though the Taster approved again with none', async () => {
    const opened = await issuesAfter([old], [], []);
    assert.deepEqual(
      opened.map(({ key }) => key),
      ['pre-existing.taste.1.1'],
    );
    assert.match(opened[0]?.body ?? '', /The retry loop sleeps without a jitter/);
  });

  it('files a finding that two approving rounds both marked once: regression test', async () => {
    const opened = await issuesAfter([old], [], [old]);
    assert.equal(opened.length, 1);
    assert.match(opened[0]?.body ?? '', /The retry loop sleeps without a jitter/);
  });

  it('files one issue each for findings two approving rounds marked at different places', async () => {
    const other: TastingFinding = { ...old, file: 'src/other.ts', why: 'Another old defect' };
    const opened = await issuesAfter([old], [], [other]);
    assert.deepEqual(opened.map(({ key }) => key).sort(), [
      'pre-existing.taste.1.1',
      'pre-existing.taste.2.1',
    ]);
  });

  it('files the finding both approving rounds marked once, beside one only the first marked', async () => {
    const other: TastingFinding = { ...old, file: 'src/other.ts', why: 'Another old defect' };
    const opened = await issuesAfter([old, other], [], [old]);
    assert.equal(opened.length, 2);
    const bodies = opened.map(({ body }) => body).join('\n');
    assert.equal(bodies.match(/The retry loop sleeps without a jitter/g)?.length, 1);
    assert.match(bodies, /Another old defect/);
  });

  it('files a finding the brewer left as pre-existing in an earlier round, as before', async () => {
    const opened = await issuesAfter([old], [leftAsIt], []);
    assert.deepEqual(
      opened.map(({ key }) => key),
      ['pre-existing.taste.1.1'],
    );
  });

  it('says in the body that the Taster marked it when no brewer did, and that the brewer did when one did', async () => {
    const [marked] = await issuesAfter([], [], [old]);
    assert.match(
      marked?.body ?? '',
      /- Marked by the Taster as there before the change, so it sent no round/,
    );
    assert.doesNotMatch(marked?.body ?? '', /- Left as pre-existing/);
    const [left] = await issuesAfter([old], [leftAsIt], []);
    assert.match(left?.body ?? '', /- Left as pre-existing: The loop is on main as it was/);
    assert.doesNotMatch(left?.body ?? '', /Marked by the Taster/);
  });
});
