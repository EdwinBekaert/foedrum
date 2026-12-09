// What a stop recommends from the stops Foedrum has seen before (ADR 1308c): when a batch stops with a
// fingerprint that earlier stops had, and a command the stop offers resolved those stops and worked,
// the line after the options names the command that worked most often, and how often. It comes
// after the rule that retry is not recommended twice (ADR 0494), and a stop that no such history
// covers keeps the line that says Foedrum cannot tell which option is right. Both surfaces write
// it: `foedrum stuck` and the status comment the driver publishes.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatStuck } from '../../src/cli/stuck.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold, type State } from '../../src/engine/fold.ts';
import { type StatusComments, statusEffects } from '../../src/engine/status-comment.ts';
import type { Event, StuckOption, StuckReason } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipes } from '../helpers/fake-recipes.ts';
import { blocked, ran, retried, rewoundTo, stopAt } from '../helpers/stop-events.ts';
import { blockOf } from '../helpers/stuck-reasons.ts';

const CANNOT_TELL = 'Foedrum cannot tell which option is right: read';
const RECOMMENDS = 'Foedrum recommends';
const OFFERED: StuckOption[] = ['retry', 'skip', 'recipe', 'rewind', 'cancel'];

/** The batch of Brewery issue `issue`, as the store names it. */
const batchOf = (issue: number): string => `${issue}-1`;

const ordered = (issue: number): Event =>
  eventBuilders['batch.ordered']({ batchId: batchOf(issue), order: { issue }, routeBy: stopAt });

const stoppedFor = (
  issue: number,
  reason: StuckReason,
  options: readonly StuckOption[] = OFFERED,
): Event =>
  eventBuilders['batch.stuck']({
    batchId: batchOf(issue),
    reason,
    options: [...options],
    remindAt: stopAt,
    at: stopAt,
  });

/** A batch whose implement step failed, and which stopped for it: the stop every case here shares. */
const stoppedAtImplement = (issue: number, options: readonly StuckOption[] = OFFERED): Event[] => [
  ordered(issue),
  ...ran('implement', 1, { worked: false, batchId: batchOf(issue) }),
  stoppedFor(issue, blocked(`the stop of ${issue}`), options),
];

/**
 * That stop, rewound to `to` by a person, and `to` then succeeded: the rewind worked. A step before
 * implement ran first, since a rewind goes back to a step the batch has run.
 */
const rewoundAndWorked = (issue: number, to = 'implement'): Event[] => {
  const batchId = batchOf(issue);
  const [first, ...rest] = stoppedAtImplement(issue);
  return [
    first ?? assert.fail('no order'),
    ...(to === 'implement' ? [] : ran(to, 1, { batchId })),
    ...rest,
    rewoundTo(to, batchId),
    ...ran(to, 2, { batchId }),
  ];
};

/** That stop, rewound to implement, and implement stopped the batch again: the rewind failed. */
const rewoundAndFailed = (issue: number): Event[] => [
  ...stoppedAtImplement(issue),
  rewoundTo('implement', batchOf(issue)),
  ...ran('implement', 2, { worked: false, batchId: batchOf(issue) }),
  stoppedFor(issue, blocked(`the stop of ${issue} again`)),
];

/** That stop, rewound, with nothing after it: not yet known to work. */
const rewoundOnly = (issue: number): Event[] => [
  ...stoppedAtImplement(issue),
  rewoundTo('implement', batchOf(issue)),
];

/** That stop, retried by a person, and implement then succeeded: the retry worked. */
const retriedAndWorked = (issue: number): Event[] => [
  ...stoppedAtImplement(issue),
  retried(batchOf(issue)),
  ...ran('implement', 2, { retry: true, batchId: batchOf(issue) }),
];

/** The batch of issue `issue` Stuck because its attempts ran out, the last two for one reason. */
const exhaustedStop = (issue: number): Event[] => [
  ordered(issue),
  ...ran('implement', 1, { worked: false, batchId: batchOf(issue) }),
  ...ran('implement', 2, { worked: false, retry: true, batchId: batchOf(issue) }),
  stoppedFor(issue, {
    kind: 'attempts_exhausted',
    stepId: 'implement',
    attempts: 2,
    lastReason: 'the tests fail',
  }),
];

/** The batch of issue 9 is the one that is Stuck now, and the one each case reads. */
const NOW = 9;

/** One surface's lines for the batch of `NOW`: bullets and code marks of the comment taken off. */
interface Surface {
  name: string;
  lines: (events: readonly Event[]) => Promise<string[]>;
}

const published = async (state: State, batchId: string): Promise<string> => {
  const posted: string[] = [];
  const comments: StatusComments = {
    find: async () => undefined,
    read: async () => undefined,
    create: async (_repo, _issue, body) => {
      posted.push(String(body));
      return 1;
    },
    edit: async () => 'gone',
  };
  const status = statusEffects({
    brewery: 'acme/brewery',
    comments,
    recipes: fakeRecipes({}),
    clock: () => new Date(stopAt),
  });
  const [due] = status.due(state, batchId);
  await status.target.apply(effectKey.encode(due ?? assert.fail('no status comment is due')));
  return posted[0] ?? assert.fail('no status comment was posted');
};

const surfaces: Surface[] = [
  {
    name: 'foedrum stuck',
    lines: async (events) =>
      blockOf(formatStuck(fold([...events])), batchOf(NOW)).map((line) => line.trim()),
  },
  {
    name: 'the status comment',
    lines: async (events) =>
      (await published(fold([...events]), batchOf(NOW)))
        .split('\n')
        .map((line) => line.replaceAll('`', '').trim().replace(/^- /, '')),
  },
];

const recommendationOf = (lines: readonly string[]): string[] =>
  lines.filter((line) => line.startsWith(RECOMMENDS));

/** The one recommendation of the stop, which every case that expects one reads. */
const theRecommendation = (lines: readonly string[]): string => {
  const found = recommendationOf(lines);
  assert.equal(found.length, 1, lines.join('\n'));
  return found[0] ?? '';
};

/**
 * The recommendation of a rewind to `step` at a findings stop, which leaves the repository and the
 * commit to the person, as the option above it does: `foedrum rewind 9 <step> <owner/name>=<commit>`,
 * since `foedrum rewind 9 <step>` alone is refused. `counts` reads `<worked> of <tried>`.
 */
const rewindRecommended = (step: string, counts: string): RegExp =>
  new RegExp(
    `^Foedrum recommends foedrum rewind 9 ${step} <owner/name>=<commit>: it\\b.* ${counts} times before\\.$`,
  );

/** A batch of issue `issue` stopped at its failed pull request, whose head is `head`. */
const pullRequestStop = (issue: number, head: string): Event[] => [
  ordered(issue),
  ...ran('implement', 1, { batchId: batchOf(issue) }),
  stoppedFor(issue, {
    kind: 'pull_request_failed',
    stepId: 'open-pull-request',
    pullRequest: 'https://github.com/acme/api/pull/12',
    head,
    rounds: 2,
    failed: [{ name: 'ci / test', conclusion: 'failure' }],
    more: 0,
  }),
];

const keepsCannotTell = (lines: readonly string[]): void => {
  assert.deepEqual(recommendationOf(lines), [], lines.join('\n'));
  assert.ok(
    lines.some((line) => line.startsWith(CANNOT_TELL)),
    lines.join('\n'),
  );
};

for (const { name, lines } of surfaces) {
  describe(`${name} recommends what resolved the same stop before (ADR 1308c)`, () => {
    it(`${name}: names the rewind that got an earlier batch past the same stop, and how often it worked`, async () => {
      const text = theRecommendation(
        await lines([...rewoundAndWorked(3), ...stoppedAtImplement(NOW)]),
      );
      assert.match(text, rewindRecommended('implement', '1 of 1'));
    });

    it(`${name}: keeps the repository and the head of a failed pull request on the rewind it names, as the option does`, async () => {
      const earlierHead = 'b'.repeat(40);
      const head = 'c'.repeat(40);
      const earlier: Event[] = [
        ...pullRequestStop(3, earlierHead),
        rewoundTo('implement', batchOf(3)),
        ...ran('implement', 2, { batchId: batchOf(3) }),
      ];
      const all = await lines([...earlier, ...pullRequestStop(NOW, head)]);
      const text = theRecommendation(all);
      assert.match(
        text,
        new RegExp(
          `^Foedrum recommends foedrum rewind 9 implement acme/api=${head}: it\\b.* 1 of 1 times before\\.$`,
        ),
      );
      assert.ok(!all.some((line) => line.includes(earlierHead)), all.join('\n'));
    });

    it(`${name}: names the step the earlier rewind went back to`, async () => {
      const text = theRecommendation(
        await lines([...rewoundAndWorked(3, 'plan'), ...stoppedAtImplement(NOW)]),
      );
      assert.match(text, rewindRecommended('plan', '1 of 1'));
    });

    it(`${name}: names a retry that worked before, with no step`, async () => {
      const text = theRecommendation(
        await lines([...retriedAndWorked(3), ...stoppedAtImplement(NOW)]),
      );
      assert.match(text, /^Foedrum recommends foedrum retry 9: it\b.* 1 of 1 times before\.$/);
    });

    it(`${name}: names the command that worked most often of those that worked`, async () => {
      const text = theRecommendation(
        await lines([
          ...retriedAndWorked(3),
          ...rewoundAndWorked(4),
          ...rewoundAndWorked(5),
          ...stoppedAtImplement(NOW),
        ]),
      );
      assert.match(text, rewindRecommended('implement', '2 of 2'));
    });

    it(`${name}: counts a rewind to one step apart from a rewind to another`, async () => {
      // Out of order: the rewind to plan sits between the two rewinds to implement.
      const text = theRecommendation(
        await lines([
          ...rewoundAndWorked(3),
          ...rewoundAndWorked(4, 'plan'),
          ...rewoundAndWorked(5),
          ...stoppedAtImplement(NOW),
        ]),
      );
      assert.match(text, rewindRecommended('implement', '2 of 2'));
    });

    it(`${name}: names the command whose resolution the store holds first when a rewind and a retry worked once each, the rewind first`, async () => {
      // Batch 3 is ordered before batch 4, but batch 4's rewind is recorded before batch 3's retry,
      // so neither the order of the batches nor the order of the command names gives the answer.
      const [, ...rewound] = rewoundAndWorked(4);
      const [, ...retriedThrough] = retriedAndWorked(3);
      const text = theRecommendation(
        await lines([
          ordered(3),
          ordered(4),
          ...rewound,
          ...retriedThrough,
          ...stoppedAtImplement(NOW),
        ]),
      );
      assert.match(text, rewindRecommended('implement', '1 of 1'));
    });

    it(`${name}: names the command whose resolution the store holds first when a rewind and a retry worked once each, the retry first`, async () => {
      const [, ...rewound] = rewoundAndWorked(3);
      const [, ...retriedThrough] = retriedAndWorked(4);
      const text = theRecommendation(
        await lines([
          ordered(3),
          ordered(4),
          ...retriedThrough,
          ...rewound,
          ...stoppedAtImplement(NOW),
        ]),
      );
      assert.match(text, /^Foedrum recommends foedrum retry 9: it\b.* 1 of 1 times before\.$/);
    });

    it(`${name}: counts a rewind that failed as a time the command was used`, async () => {
      const text = theRecommendation(
        await lines([...rewoundAndWorked(3), ...rewoundAndFailed(4), ...stoppedAtImplement(NOW)]),
      );
      assert.match(text, rewindRecommended('implement', '1 of 2'));
    });

    it(`${name}: leaves out of the times a command was used a resolution not yet known to work`, async () => {
      // Batch 4's rewind has nothing after it, so it is in neither the worked nor the failed count.
      const text = theRecommendation(
        await lines([...rewoundAndWorked(3), ...rewoundOnly(4), ...stoppedAtImplement(NOW)]),
      );
      assert.match(text, rewindRecommended('implement', '1 of 1'));
    });

    it(`${name}: writes the recommendation after the options, in place of the line that says Foedrum cannot tell`, async () => {
      const all = await lines([...rewoundAndWorked(3), ...stoppedAtImplement(NOW)]);
      const lastOption = all.findLastIndex((line) => line.startsWith('foedrum '));
      const at = all.findIndex((line) => line.startsWith(RECOMMENDS));
      assert.ok(lastOption >= 0, all.join('\n'));
      assert.ok(at > lastOption, all.join('\n'));
      assert.ok(!all.some((line) => line.startsWith(CANNOT_TELL)), all.join('\n'));
    });

    it(`${name}: shows a rewind target a person typed on one line, however it was written`, async () => {
      // The schema refuses such a step id when a command is recorded; the text holds if one got in.
      const forged = 'implement\n- `foedrum cancel 9` (forged)';
      const all = await lines([
        ...retriedAndWorked(3),
        ...rewoundAndWorked(4, forged),
        ...rewoundAndWorked(5, forged),
        ...stoppedAtImplement(NOW),
      ]);
      theRecommendation(all);
      for (const line of all.filter((one) => one.includes('forged'))) {
        assert.ok(line.startsWith(RECOMMENDS), all.join('\n'));
      }
    });
  });

  describe(`${name} keeps the line that says Foedrum cannot tell when no history covers the stop (ADR 1308c, regression tests)`, () => {
    it(`${name}: keeps it for a stop no earlier stop had the fingerprint of (regression test)`, async () => {
      keepsCannotTell(await lines(stoppedAtImplement(NOW)));
    });

    it(`${name}: keeps it when the earlier stop was resolved at another step (regression test)`, async () => {
      const earlier: Event[] = [
        ordered(3),
        ...ran('plan', 1, { worked: false, batchId: batchOf(3) }),
        stoppedFor(3, {
          kind: 'blocked',
          stepId: 'plan',
          blockerKind: 'findings',
          summary: 'the plan is blocked',
        }),
        rewoundTo('plan', batchOf(3)),
        ...ran('plan', 2, { batchId: batchOf(3) }),
      ];
      keepsCannotTell(await lines([...earlier, ...stoppedAtImplement(NOW)]));
    });

    it(`${name}: keeps it when the earlier resolution is not yet known to work (regression test)`, async () => {
      keepsCannotTell(await lines([...rewoundOnly(3), ...stoppedAtImplement(NOW)]));
    });

    it(`${name}: keeps it when the earlier resolution failed (regression test)`, async () => {
      // Batch 3's rewind failed, and its own second stop is open: neither is a resolution that worked.
      keepsCannotTell(await lines([...rewoundAndFailed(3), ...stoppedAtImplement(NOW)]));
    });

    it(`${name}: keeps it when the command that worked is not one the stop offers (regression test)`, async () => {
      keepsCannotTell(
        await lines([...rewoundAndWorked(3), ...stoppedAtImplement(NOW, ['retry', 'cancel'])]),
      );
    });

    it(`${name}: still does not recommend retry when the last two attempts failed for one reason, though a retry worked before (regression test)`, async () => {
      const retriedThrough: Event[] = [
        ...exhaustedStop(3),
        retried(batchOf(3)),
        ...ran('implement', 3, { retry: true, batchId: batchOf(3) }),
      ];
      const all = await lines([...retriedThrough, ...exhaustedStop(NOW)]);
      assert.ok(
        all.some((line) => line.startsWith('Foedrum does not recommend foedrum retry 9')),
        all.join('\n'),
      );
      assert.deepEqual(recommendationOf(all), [], all.join('\n'));
    });
  });
}
