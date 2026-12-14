// What a review round and a failing-check round hand their brewer and the Tasters after it
// (ADR 0432): each remark of a review, its body and each line comment, is a finding the
// brewer answers with a disposition at its place; a failing check is one finding about the change as
// a whole; the next round's Tasters read each answer. Pure: the events the engine decided are folded.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { earlierFindingsInput, earlierRoundsOf } from '../../src/brewers/attempt-rounds.ts';
import { findingsRouteOf, routeOf } from '../../src/brewers/attempt-routes.ts';
import { type Batch, fold } from '../../src/engine/fold.ts';
import type { Event, HeadCheck } from '../../src/schemas/events.ts';
import {
  answeredRound,
  askedReview,
  checksRoute,
  doneWith,
  fileComment,
  lineComment,
  reviewBody,
  reviewRoundEvents,
  reviewRoute,
  reviewsRead,
} from '../helpers/answered-round.ts';
import { eventBuilders } from '../helpers/events.ts';
import {
  baseTip,
  checksFinished,
  failedCheck,
  firstHead,
  fixPullRequest,
  OPEN,
  openedOnTap,
  passedCheck,
} from '../helpers/open-pull-request.ts';

const round = { batchId: 'b1', stepId: 'plan', attempt: 2 };
const outDocOf = () => undefined;

const batchOf = (events: readonly Event[]): Batch => {
  const found = fold(events).batches.get('b1');
  assert.ok(found, 'the events fold to no batch b1');
  return found;
};

describe('the findings a review round asks its brewer to answer (#1177, ADR 0432)', () => {
  it('asks for a disposition of the review body at the change as a whole and of each comment at its file and line', () => {
    const batch = batchOf(reviewRoundEvents([]));
    assert.deepStrictEqual(
      findingsRouteOf(batch, round, () => undefined),
      {
        from: OPEN,
        findings: [{}, { file: 'src/cli.ts', line: 12 }, { file: 'src/old.ts' }],
      },
    );
  });

  it('asks for no disposition of an empty review body', () => {
    const empty = { ...askedReview, body: '  ' };
    const batch = batchOf([
      ...openedOnTap(),
      reviewsRead([empty]),
      ...answeredRound(reviewRoute([81]), doneWith([])),
    ]);
    assert.deepStrictEqual(
      findingsRouteOf(batch, round, () => undefined),
      {
        from: OPEN,
        findings: [{ file: 'src/cli.ts', line: 12 }, { file: 'src/old.ts' }],
      },
    );
  });

  it('asks for a disposition of every remark of two reviews, each body at the change as a whole', () => {
    const other = { id: 90, by: 'dave', commit: firstHead, body: 'Also the docs.', comments: [] };
    const batch = batchOf([
      ...openedOnTap(),
      reviewsRead([askedReview, other]),
      ...answeredRound(reviewRoute([81, 90]), doneWith([])),
    ]);
    assert.deepStrictEqual(
      findingsRouteOf(batch, round, () => undefined),
      {
        from: OPEN,
        findings: [{}, { file: 'src/cli.ts', line: 12 }, { file: 'src/old.ts' }, {}],
      },
    );
  });

  it('asks for none when the record left comments of a review out, since the brewer cannot answer what it cannot read', () => {
    const answered = (review: typeof askedReview) =>
      batchOf([
        ...openedOnTap(),
        reviewsRead([review]),
        ...answeredRound(reviewRoute([81]), doneWith([])),
      ]);
    // The same review whole is answerable; with three comments the record left out, it is not.
    assert.notEqual(
      findingsRouteOf(answered(askedReview), round, () => undefined),
      undefined,
    );
    const cut = { ...askedReview, more: 3 };
    assert.equal(
      findingsRouteOf(answered(cut), round, () => undefined),
      undefined,
    );
  });

  it('asks for one disposition of the failure of a round sent back for its failing checks, at the change as a whole', () => {
    const batch = batchOf([
      ...openedOnTap(),
      checksFinished('b1', firstHead),
      ...answeredRound(checksRoute(), doneWith([])),
    ]);
    assert.deepStrictEqual(
      findingsRouteOf(batch, round, () => undefined),
      {
        from: OPEN,
        findings: [{}],
      },
    );
  });

  it('asks for no disposition of a round sent back for a conflict with the base', () => {
    const conflict = {
      from: OPEN,
      why: 'pull_request' as const,
      pullRequest: fixPullRequest,
      head: firstHead,
      cause: 'conflict' as const,
      tip: baseTip,
    };
    const batch = batchOf([...openedOnTap(), ...answeredRound(conflict, doneWith([]))]);
    assert.equal(
      findingsRouteOf(batch, round, () => undefined),
      undefined,
    );
  });
});

describe('the route input of a review round (#1177, ADR 0382, ADR 0432)', () => {
  const textOf = (): string => {
    const planned = routeOf(batchOf(reviewRoundEvents([])), round, outDocOf);
    assert.ok(planned, 'the review round has no route input');
    return planned.text;
  };

  it('keeps the review body and each comment at its place, as the person wrote them', () => {
    const lines = textOf().split('\n');
    assert.ok(lines.includes(`- Review 81 by ada on ${firstHead}:`));
    assert.ok(lines.includes(`    ${reviewBody}`));
    assert.ok(lines.includes('- ada on src/cli.ts line 12:'));
    assert.ok(lines.includes(`    ${lineComment.body}`));
    assert.ok(lines.includes('- ada on src/old.ts:'));
    assert.ok(lines.includes(`    ${fileComment.body}`));
  });

  it('asks for a disposition of each remark, as a Taster’s finding gets one, and no longer says to change the code for each', () => {
    const text = textOf();
    assert.doesNotMatch(text, /change the code for each/);
    assert.match(text, /dispositions/);
    for (const kind of ['fixed', 'dismissed', 'pre-existing', 'needs_input']) {
      assert.ok(text.includes(kind), `${kind} is missing from: ${text}`);
    }
    assert.match(text, /the change as a whole/);
  });
});

describe('the route input of a failing-check round (#1177, ADR 0432)', () => {
  it('offers the disposition not-this-changes for a failure no change of this batch causes, with its evidence', () => {
    const batch = batchOf([
      ...openedOnTap(),
      checksFinished('b1', firstHead),
      ...answeredRound(checksRoute(), doneWith([])),
    ]);
    const planned = routeOf(batch, round, outDocOf);
    assert.ok(planned, 'the check round has no route input');
    assert.ok(planned.text.includes('ci / test'), planned.text);
    assert.match(planned.text, /not-this-changes/);
    assert.match(planned.text, /evidence/);
  });

  const status: HeadCheck = { name: 'ci / status', kind: 'status', conclusion: 'failure' };
  const textOfChecks = (checks: readonly HeadCheck[]): string => {
    const batch = batchOf([
      ...openedOnTap(),
      checksFinished('b1', firstHead, checks),
      ...answeredRound(checksRoute(), doneWith([])),
    ]);
    const planned = routeOf(batch, round, outDocOf);
    assert.ok(planned, 'the check round has no route input');
    return planned.text;
  };

  it('still promises a rerun of a failure whose every failed check has an Actions run: regression test', () => {
    const text = textOfChecks([failedCheck, passedCheck]);
    assert.match(text, /^- `not-this-changes`/m);
    assert.match(text, /once more|again|rerun/i);
  });

  it('offers fixed or a question, and no not-this-changes, when a failed check is a commit status no rerun reaches (#1323)', () => {
    const text = textOfChecks([failedCheck, status]);
    assert.ok(text.includes('ci / status'), text);
    assert.match(text, /^- `fixed`/m);
    assert.match(text, /needs_input/);
    assert.doesNotMatch(text, /^- `not-this-changes`/m);
  });

  it('says a failed check without an Actions run cannot run again, and promises no rerun (#1323)', () => {
    const text = textOfChecks([failedCheck, status]);
    assert.match(text, /Actions run/);
    assert.match(
      text,
      /no rerun|not (be )?rerun|cannot (be )?rerun|cannot run again|does not run (it|the (failed )?check) again/i,
    );
    assert.doesNotMatch(text, /once more/);
    assert.doesNotMatch(text, /stops the batch if the same check fails again/);
  });
});

describe('the next round of a Taster after a review round (#1177, ADR 0191, ADR 0432)', () => {
  const later = '2026-10-15T12:30:00.000Z';
  const tasted = (attempt: number, output: unknown): Event[] => [
    eventBuilders['step.scheduled']({
      batchId: 'b1',
      stepId: 'taste',
      attempt,
      deadlineAt: later,
    }),
    eventBuilders['step.started']({ at: later, batchId: 'b1', stepId: 'taste', attempt }),
    eventBuilders['step.finished']({
      at: later,
      batchId: 'b1',
      stepId: 'taste',
      attempt,
      outcome: { kind: 'succeeded', output: output as null },
    }),
  ];
  const approval = {
    status: 'done',
    summary: 'Nothing to change',
    assumptions: [],
    verdict: 'approve',
    findings: [],
  };

  /** The Taster's text for its second round, after review 81 was answered with `dispositions`. */
  const secondRound = (dispositions: readonly unknown[]): string => {
    const opened = openedOnTap();
    const at = opened.findIndex((e) => e.type === 'step.scheduled' && e.stepId === OPEN);
    const events = [
      ...opened.slice(0, at),
      ...tasted(1, approval),
      ...opened.slice(at),
      reviewsRead(),
      ...answeredRound(reviewRoute([81]), doneWith(dispositions)),
      eventBuilders['step.scheduled']({
        batchId: 'b1',
        stepId: 'taste',
        attempt: 2,
        deadlineAt: later,
      }),
    ] as Event[];
    const batch = batchOf(events);
    const rounds = earlierRoundsOf(batch, { batchId: 'b1', stepId: 'taste', attempt: 2 });
    return earlierFindingsInput('taste', rounds).text;
  };
  const why = 'src/old.ts is the demo entry point, see the order’s third sentence';

  it('reads each remark of the review with the disposition and the why its brewer gave it, so it can check the evidence', () => {
    const text = secondRound([
      { file: 'src/old.ts', disposition: 'dismissed', why },
      { file: 'src/cli.ts', line: 12, disposition: 'fixed' },
    ]);
    const own = text.split('\n').findIndex((line) => line.includes('src/old.ts'));
    assert.ok(own >= 0, text);
    const around = text
      .split('\n')
      .slice(own, own + 2)
      .join('\n');
    assert.match(around, /dismissed/);
    assert.ok(around.includes(why), around);
    assert.ok(text.includes(fileComment.body), text);
    assert.ok(text.includes(lineComment.body), text);
  });

  it('reads a remark the brewer did not answer as open', () => {
    const text = secondRound([{ file: 'src/cli.ts', line: 12, disposition: 'fixed' }]);
    const lines = text.split('\n');
    const own = lines.findIndex((line) => line.includes('src/old.ts'));
    assert.ok(own >= 0, text);
    assert.match(lines.slice(own, own + 2).join('\n'), /open/);
  });
});
