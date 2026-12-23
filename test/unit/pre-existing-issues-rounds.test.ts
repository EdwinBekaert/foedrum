// Which round of a Taster's step files a finding its approval marked as there before the change, and
// what the issue's body says of where the mark came from: only the round the pull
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
  // The same, each sending its findings back twice.
  twice: fakeRecipe({
    steps: ['implement', 'taste', 'audit'],
    routes: { taste: { findings: 'implement' }, audit: { findings: 'implement' } },
    maxRounds: 2,
    pullRequests: [web],
  }),
});

const old: TastingFinding = {
  file: 'src/old.ts',
  line: 9,
  severity: 'minor',
  lens: 'diff/security',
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
 * Batch 12-1 of `recipe`, which `play` runs through the attempts it ends; its pull request merged.
 * The issues the effects open for it, by key.
 */
const issuesOf = async (
  recipe: string,
  play: (end: (stepId: string, ending: Ending) => void) => void,
): Promise<{ key: string; body: string }[]> => {
  const store = openSqliteEventStore(':memory:');
  try {
    const log = createCommandLog({ store, recipes });
    const accept = (command: Parameters<CommandLog['issue']>[0]): void => {
      assert.equal(log.issue(command, now).kind, 'accepted');
    };
    accept({ kind: 'order', batchId: '12-1', order: { issue: 12 } });
    accept({ kind: 'route', batchId: '12-1', recipe, reason: 'label', source: 'label' });
    play((stepId, ending) => run(log, stepId, ending));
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
    const effects = preExistingIssueEffects({ host, brewery, recipes });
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

/**
 * Batch 12-1 whose Taster `taste` approved with `first`, whose Taster `audit` asked for changes,
 * with implement answering with `dispositions`, and whose Tasters approved again, `taste` with
 * `second`; its pull request merged. The issues the effects open for it, by key.
 */
const issuesAfter = (
  first: TastingFinding[],
  dispositions: Disposition[],
  second: TastingFinding[],
): Promise<{ key: string; body: string }[]> =>
  issuesOf('pair', (end) => {
    end('implement', done());
    end('taste', approvedWith(first));
    end('audit', blocked([made]));
    end('implement', done(dispositions));
    end('taste', approvedWith(second));
    end('audit', approvedWith([]));
  });

/**
 * Batch 12-1 whose `taste` approved with `first`, whose `audit` asked for changes, whose `taste`
 * then asked for changes with `raised`, with implement answering that with `dispositions`, and
 * whose Tasters approved with none; its pull request merged. The issues the effects open for it.
 */
const issuesAfterRaisedAgain = (
  first: TastingFinding[],
  raised: TastingFinding[],
  dispositions: Disposition[],
): Promise<{ key: string; body: string }[]> =>
  issuesOf('twice', (end) => {
    end('implement', done());
    end('taste', approvedWith(first));
    end('audit', blocked([made]));
    end('implement', done());
    end('taste', blocked(raised));
    end('implement', done(dispositions));
    end('taste', approvedWith([]));
    end('audit', approvedWith([]));
  });

/**
 * Batch 12-1 whose `taste` raised `old` in two rounds, which implement answered with `leftAsIt` and
 * then with `answer`, and approved in a third with `last`; its pull request merged. The keys of the
 * issues the effects open for it.
 */
const keysAfterAnswers = async (answer: Disposition, last: TastingFinding[]): Promise<string[]> => {
  const opened = await issuesOf('twice', (end) => {
    end('implement', done());
    end('taste', blocked([old]));
    end('implement', done([leftAsIt]));
    end('taste', blocked([{ ...old, introduced: true }]));
    end('implement', done([answer]));
    end('taste', approvedWith(last));
    end('audit', approvedWith([]));
  });
  return opened.map(({ key }) => key);
};

describe('a finding left as pre-existing that later rounds raised again (#2214)', () => {
  const place = { step: 'taste', file: 'src/old.ts', line: 9 };
  const again: TastingFinding = { ...old, introduced: true };
  const answers: Disposition[] = [
    { ...place, disposition: 'fixed' },
    { ...place, disposition: 'dismissed', why: 'The caller waits' },
    { ...place, disposition: 'not-this-changes', why: 'Another order holds it' },
  ];
  for (const answer of answers) {
    it(`is filed when a round after the one answered ${answer.disposition} raised it again`, async () => {
      assert.deepEqual(await keysAfterAnswers(answer, [again]), ['pre-existing.taste.1.1']);
    });

    it(`is not filed when it was answered ${answer.disposition} and only another finding was raised after`, async () => {
      assert.deepEqual(await keysAfterAnswers(answer, [{ ...again, line: 10 }]), []);
    });
  }

  it('is filed once, from the latest round that left it as pre-existing, when raised again after', async () => {
    assert.deepEqual(await keysAfterAnswers(leftAsIt, [again]), ['pre-existing.taste.2.1']);
  });
});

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

  it('files a finding a later round raised again and the brewer left as pre-existing once, from that round, beside one only the first round marked', async () => {
    const other: TastingFinding = { ...old, file: 'src/other.ts', why: 'Another old defect' };
    const raised: TastingFinding = { ...old, introduced: true };
    const opened = await issuesAfterRaisedAgain([old, other], [raised], [leftAsIt]);
    assert.deepEqual(opened.map(({ key }) => key).sort(), [
      'pre-existing.taste.1.2',
      'pre-existing.taste.2.1',
    ]);
    const later = opened.find(({ key }) => key === 'pre-existing.taste.2.1');
    assert.match(later?.body ?? '', /- Left as pre-existing: The loop is on main as it was/);
    const first = opened.find(({ key }) => key === 'pre-existing.taste.1.2');
    assert.match(first?.body ?? '', /Another old defect/);
  });

  it('files nothing for a finding an earlier round marked that a later round raised as introduced and the brewer fixed: regression test', async () => {
    const raised: TastingFinding = { ...old, introduced: true };
    const opened = await issuesAfterRaisedAgain([old], [raised], []);
    assert.deepEqual(opened, []);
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

  it('cuts a why the brewer left as pre-existing at 2,000 characters, the last an ellipsis, and shows a short one whole', async () => {
    const lineOfLeft = async (why: string): Promise<string | undefined> => {
      const [issue] = await issuesAfter([old], [{ ...leftAsIt, why }], []);
      return issue?.body.split('\n').find((each) => each.startsWith('- Left as pre-existing: '));
    };
    // The longest `why` an out doc takes; its `_` is escaped, so it is shown as 2,001 characters.
    // Words, since one long run of a letter is left out as a secret.
    const words = 'word '.repeat(399);
    const why = `${words}a_bcd`;
    assert.equal(why.length, 2_000);
    assert.equal(await lineOfLeft(why), `- Left as pre-existing: ${words}a\\_b…`);
    assert.equal(
      await lineOfLeft('The loop is on main as it was'),
      '- Left as pre-existing: The loop is on main as it was',
    );
  });
});
