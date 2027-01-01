// Two docs findings no code round may be sent for: those beside a lone Taster's findings in the
// Gauger's tests, once his round succeeds, and those of a group's Taster that approves. Played
// through `decide` and the route input on the shipped recipes; no attempt starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  findingsRouteOf,
  type GroupOf,
  routeInput,
  routeOf,
} from '../../src/brewers/attempt-routes.ts';
import { markDocsFindings } from '../../src/checks/docs-findings.ts';
import type { AttemptEnd } from '../../src/engine/brewer-runner.ts';
import type { Context, Ending } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { z } from '../../src/schemas/zod.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { roundRef, scheduledAttempt, startedAttempt } from '../helpers/commit-round-events.ts';
import {
  findingAt,
  findingsRecorded,
  head,
  pintTastingAfter,
  ran,
  running,
  scheduledOf,
  shipped,
  TIP,
} from '../helpers/docs-round.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { accepted } from '../helpers/gauger-answer-stop.ts';
import { stored } from '../helpers/stored-finding.ts';

const context: Context = {
  now: new Date('2026-10-15T12:00:00.000Z'),
  reminderMs: 48 * 3_600_000,
  routingMs: 3_600_000,
  recipes: shipped,
};

const inTest = findingAt('test/unit/poll.test.ts', 12);
const onPage = findingAt('docs/design/recipes/tasting.md', 26);
const onCode = findingAt('src/poll.ts');
const PAGE_LINE = /- minor in docs\/design\/recipes\/tasting\.md:26: /;

/** A Taster's out doc that approves with `findings`. */
const approving = (findings: (typeof onPage)[]) =>
  z.json().parse({
    status: 'done',
    summary: 'approved',
    assumptions: [],
    verdict: 'approve',
    findings,
  });

const blocked = (findings: (typeof inTest)[], ofGauger: number[], ofDocs: number[]): Ending => ({
  kind: 'blocked',
  blockerKind: 'findings',
  summary: 'The Taster asks for changes',
  findings,
  ofGauger,
  ofDocs,
});

/** The events up to the Gauger's success on the round the lone Taster's end `ending` sent him. */
const gauged = (before: readonly Event[], ending: Ending, on = context): Event[] => {
  const tasted = [
    ...before,
    ...accepted(before, { kind: 'finish', ...roundRef('taste', 1), ending }, on),
  ];
  const running = [...tasted, startedAttempt('gauge', 1, TIP)];
  return [
    ...running,
    ...accepted(
      running,
      { kind: 'finish', ...roundRef('gauge', 1), ending: { kind: 'succeeded', output: null } },
      on,
    ),
  ];
};

const deepBrewTasting: Event[] = [
  ...head('deep-brew'),
  ...ran('implement', 1),
  ...ran('docs', 1),
  ...ran('mutants', 1),
  ...running('taste'),
];

/** The last attempt scheduled in `events`, with its route. */
const lastScheduled = (events: readonly Event[]) => scheduledOf(events).at(-1);

describe('the docs findings beside the Gauger’s, once his round succeeds', () => {
  const events = gauged(deepBrewTasting, blocked([inTest, onPage], [0], [1]));

  it('send no code round: the batch goes on in recipe order, towards the docs step', () => {
    assert.deepStrictEqual(lastScheduled(events), { step: 'red#1', route: undefined });
  });

  it('are what the docs step reads when the batch reaches it', () => {
    const batch = fold([
      ...events,
      ...ran('implement', 2),
      scheduledAttempt('docs', 2),
    ]).batches.get('b1');
    assert.ok(batch !== undefined);
    const planned = routeOf(
      batch,
      roundRef('docs', 2),
      () => undefined,
      () => undefined,
      () => undefined,
      false,
      true,
      (from) => from === 'taste',
    );
    assert.match(planned?.text ?? '', PAGE_LINE);
  });

  it('leave a code finding among them to the code round along the Taster’s route', () => {
    const mixed = gauged(deepBrewTasting, blocked([inTest, onPage, onCode], [0], [1]));
    assert.deepStrictEqual(lastScheduled(mixed), {
      step: 'implement#2',
      route: { from: 'taste', why: 'findings' },
    });
  });

  it('go along the Taster’s route to the docs step when that route goes to the docs step itself: regression test', () => {
    const on: Context = {
      ...context,
      recipes: fakeRecipes({
        stout: {
          ...fakeRecipe({
            steps: ['gauge', 'implement', 'docs', 'taste'],
            routes: { taste: { findings: 'docs' } },
            proven: 'gauge',
            maxRounds: 5,
            pullRequests: [],
          }),
          docs: 'docs',
        },
      }),
    };
    const before = [...head('stout'), ...ran('implement', 1), ...running('taste')];
    const after = gauged(before, blocked([inTest, onPage], [0], [1]), on);
    assert.deepStrictEqual(lastScheduled(after), {
      step: 'docs#1',
      route: { from: 'taste', why: 'findings' },
    });
  });

  it('count a finding that is both the Gauger’s and about a doc once', () => {
    const mixed = gauged(deepBrewTasting, blocked([inTest, onCode], [0], [0]));
    assert.deepStrictEqual(lastScheduled(mixed), {
      step: 'implement#2',
      route: { from: 'taste', why: 'findings' },
    });
  });

  for (const [where, steps] of [
    ['before the route’s step', ['gauge', 'docs', 'implement', 'taste']],
    ['after the Taster', ['gauge', 'implement', 'taste', 'docs']],
  ] as const) {
    it(`go to the code round when the docs step comes ${where}`, () => {
      const on: Context = {
        ...context,
        recipes: fakeRecipes({
          stout: {
            ...fakeRecipe({
              steps,
              routes: { taste: { findings: 'implement' } },
              proven: 'gauge',
              maxRounds: 5,
              pullRequests: [],
            }),
            docs: 'docs',
          },
        }),
      };
      const before = [...head('stout'), ...ran('implement', 1), ...running('taste')];
      const after = gauged(before, blocked([inTest, onPage], [0], [1]), on);
      assert.deepStrictEqual(lastScheduled(after), {
        step: 'implement#2',
        route: { from: 'taste', why: 'findings' },
      });
    });
  }
});

describe('the docs findings of a group’s Taster that approves', () => {
  const groupOf: GroupOf = (stepId) =>
    ['correctness', 'acceptance', 'security', 'design-conformance'].includes(stepId)
      ? { group: 'tasting', lenses: [`diff/${stepId}`] }
      : undefined;
  const approval: Ending = { kind: 'succeeded', output: approving([{ ...onPage }]) };
  /** pint's batch once security approves with a docs finding, correctness having blocked on `file`. */
  const approvedBeside = (file: typeof onCode, ofDocs: number[]): Event[] => {
    const before = pintTastingAfter(
      findingsRecorded(roundRef('correctness', 1), [stored(file)], ofDocs),
    );
    const ended = accepted(
      before,
      { kind: 'finish', ...roundRef('security', 1), ending: approval, ofDocs: [0] },
      context,
    );
    return [...before, ...ended];
  };
  const batchOf = (events: Event[]) => {
    const batch = fold(events).batches.get('b1');
    assert.ok(batch !== undefined);
    return batch;
  };

  it('are listed apart from the Cellarman’s, who is asked no disposition of them', () => {
    const batch = batchOf(approvedBeside(onCode, []));
    const planned = routeOf(
      batch,
      roundRef('implement', 2),
      () => undefined,
      () => undefined,
      groupOf,
    );
    assert.ok(planned !== undefined);
    const { text } = routeInput(planned);
    assert.match(text, /these are about docs\. You leave the docs[^\n]*\n- minor in docs\//);
    assert.match(text, /\nStep security, through diff\/security, approves with findings:\n/);
    assert.deepStrictEqual(findingsRouteOf(batch, roundRef('implement', 2), groupOf), {
      from: 'correctness',
      findings: [{ file: 'src/poll.ts', line: 3 }],
    });
  });

  it('are the docs step’s to answer in a round about docs alone', () => {
    const events = approvedBeside(findingAt('docs/adr/0528-a-gauger-round.md'), [0]);
    assert.deepStrictEqual(lastScheduled(events)?.step, 'docs#2');
    const answers = findingsRouteOf(batchOf(events), roundRef('docs', 2), groupOf, true);
    assert.deepStrictEqual(answers?.findings.at(-1), {
      step: 'security',
      file: 'docs/design/recipes/tasting.md',
      line: 26,
    });
  });

  it('leave an approval with no finding about a doc with no findings recorded: regression test', () => {
    const [finished] = accepted(
      deepBrewTasting,
      {
        kind: 'finish',
        ...roundRef('taste', 1),
        ending: { kind: 'succeeded', output: approving([{ ...onCode }]) },
        ofDocs: [],
      },
      context,
    );
    assert.ok(finished?.type === 'step.finished');
    assert.equal(finished.outcome.kind, 'succeeded');
    assert.equal(finished.findings, undefined);
  });

  it('are not recorded for an attempt that did not succeed', () => {
    const [finished] = accepted(
      deepBrewTasting,
      {
        kind: 'finish',
        ...roundRef('taste', 1),
        ending: { kind: 'failed', retryable: true, reason: 'the worktree is gone' },
        ofDocs: [0],
      },
      context,
    );
    assert.ok(finished?.type === 'step.finished');
    assert.equal(finished.findings, undefined);
  });

  const marked = async (end: AttemptEnd) => {
    let reads = 0;
    const runner = markDocsFindings({
      runner: {
        start: () => ({ ended: Promise.resolve(end), stop: () => {} }),
        progress: () => undefined,
      },
      docsOf: async () => {
        reads++;
        return { pages: [{ paths: ['docs/design/**/*.md'], describes: ['src/**'] }] };
      },
      platform: 'linux',
    });
    const ended = await runner.start({ ref: roundRef('taste', 1), limits: defaultLimits }).ended;
    return { ended, reads };
  };

  it('are named by the runner beside the end, which it leaves as it was', async () => {
    const end: AttemptEnd = {
      ending: { kind: 'succeeded', output: approving([{ ...onCode }, { ...onPage }]) },
    };
    assert.deepStrictEqual((await marked(end)).ended, { ...end, ofDocs: [1] });
  });

  it('are not looked for when the approval has no finding', async () => {
    const end: AttemptEnd = { ending: { kind: 'succeeded', output: approving([]) } };
    assert.deepStrictEqual(await marked(end), { ended: end, reads: 0 });
  });
});
