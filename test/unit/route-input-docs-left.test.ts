// What the docs step reads of a round the code round left to it, and what each step answers of a
// round that named docs: the docs attempt that no route scheduled reads the docs findings of the
// latest findings round before it, from a lone Taster or from a parallel group, unless an earlier
// round of the docs step answered them already; a docs attempt a docs-only round scheduled reads them
// as its own; the Cellarman reads them as left, and answers none of them; a parallel group's
// section counts them. Folded from events; no attempt starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  findingsRouteOf,
  type GroupOf,
  routeInput,
  routeOf,
} from '../../src/brewers/attempt-routes.ts';
import { MAX_ROUTE_INPUT_BYTES } from '../../src/brewers/input-text.ts';
import { type Batch, fold } from '../../src/engine/fold.ts';
import type { Event, OpenFinding } from '../../src/schemas/events.ts';
import {
  failedBrewerAttempt,
  retriedAttempt,
  roundRef,
  scheduledAttempt,
  startedAttempt,
} from '../helpers/commit-round-events.ts';
import { findingsRecorded, head, ran, running, TIP } from '../helpers/docs-round.ts';
import { eventBuilders } from '../helpers/events.ts';

const onPage: OpenFinding = {
  file: 'docs/design/recipes/tasting.md',
  line: 26,
  severity: 'minor',
  why: 'the page still says every finding goes to implement',
  introduced: true,
};
const onCode: OpenFinding = {
  file: 'src/poll.ts',
  line: 3,
  severity: 'major',
  why: 'the poll has no deadline',
  introduced: true,
};
const PAGE_LINE =
  '- minor in docs/design/recipes/tasting.md:26: the page still says every finding goes to implement';
const ROUTE = { from: 'taste', why: 'findings' } as const;
const FROM_CORRECTNESS = { from: 'correctness', why: 'findings' } as const;
const LEFT =
  'Step taste ended with findings, and the code round after it left these to you, since they are about docs:';
const groupOf: GroupOf = (stepId) =>
  stepId === 'correctness' || stepId === 'security'
    ? { group: 'tasting', lenses: [`diff/${stepId}`] }
    : undefined;

/** `stepId`'s attempt ended blocked on `findings`, of which those numbered `ofDocs` name a doc. */
const blockedWith = (
  stepId: string,
  findings: readonly OpenFinding[],
  ofDocs: readonly number[],
): Event => findingsRecorded(roundRef(stepId, 1), findings, ofDocs);

const batchOf = (events: readonly Event[]): Batch => {
  const batch = fold([...events]).batches.get('b1');
  assert.ok(batch !== undefined);
  return batch;
};

/** The events of a lone Taster whose findings `ofDocs` name docs, and the code round after it. */
const lone = (findings: readonly OpenFinding[], ofDocs: readonly number[]): Event[] => [
  ...head('nip'),
  ...ran('implement', 1),
  ...running('taste'),
  blockedWith('taste', findings, ofDocs),
  ...ran('implement', 2, ROUTE),
];

/**
 * The events of a group whose correctness found `onCode` and whose security found `security`, of
 * which those numbered `ofDocs` name a doc: `onPage` alone, unless a test gives others.
 */
const grouped = (security: readonly OpenFinding[] = [onPage], ofDocs = [0]): Event[] => [
  ...head('nip'),
  ...ran('implement', 1),
  scheduledAttempt('correctness', 1),
  scheduledAttempt('security', 1),
  startedAttempt('correctness', 1, TIP),
  startedAttempt('security', 1, TIP),
  blockedWith('correctness', [onCode], []),
  blockedWith('security', security, ofDocs),
  ...ran('implement', 2, FROM_CORRECTNESS),
];

/** The stop of the group on `onCode` and `onPage`, and a person's answer that fixes `fix`. */
const fixAnswer = (fix: readonly number[]): Event[] => [
  eventBuilders['batch.stuck']({
    batchId: 'b1',
    reason: {
      kind: 'blocked',
      stepId: 'correctness',
      blockerKind: 'findings',
      summary: 'changes',
      roundsOut: { rounds: 1, open: [onCode, onPage], more: 0 },
    },
    options: ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'],
    remindAt: '2026-10-22T13:00:00.000Z',
  }),
  eventBuilders['batch.resumed']({
    batchId: 'b1',
    by: 'octocat',
    via: 'terminal',
    action: 'answer',
    findings: { fix: [...fix], ignore: [1, 2].filter((each) => !fix.includes(each)) },
  }),
];

/** What the docs attempt `attempt` reads as its route input. */
const docsRead = (events: readonly Event[], attempt = 1) =>
  routeOf(
    batchOf(events),
    roundRef('docs', attempt),
    () => undefined,
    () => undefined,
    groupOf,
    false,
    true,
  );

describe('the docs attempt no route scheduled, after a code round that left docs findings to it', () => {
  it('reads the docs findings of a lone Taster’s round', () => {
    const read = docsRead([...lone([onPage, onCode], [0]), ...running('docs')]);
    assert.deepEqual(read?.source, { kind: 'route', step: 'docs', from: 'taste', why: 'findings' });
    assert.equal(read?.text, [LEFT, PAGE_LINE].join('\n'));
  });

  it('reads the docs findings of a parallel group’s child, not those of the other child', () => {
    const read = docsRead([...grouped(), ...running('docs')]);
    assert.equal(
      read?.text,
      [
        'Step correctness ended with findings, and the code round after it left these to you, since they are about docs:',
        PAGE_LINE,
      ].join('\n'),
    );
  });

  it('reads them again in the retry of the attempt', () => {
    const read = docsRead(
      [
        ...lone([onPage], [0]),
        ...running('docs'),
        failedBrewerAttempt('docs', 1),
        retriedAttempt('docs', 2),
        startedAttempt('docs', 2, TIP),
      ],
      2,
    );
    assert.equal(read?.text, [LEFT, PAGE_LINE].join('\n'));
  });

  it('reads none once an earlier round of the docs step ran', () => {
    const events = [
      ...lone([onPage], [0]),
      ...ran('docs', 1),
      scheduledAttempt('docs', 2),
      startedAttempt('docs', 2, TIP),
    ];
    assert.equal(docsRead(events, 2), undefined);
  });

  it('reads them past a later findings round that named no doc', () => {
    const read = docsRead([
      ...lone([onPage, onCode], [0]),
      ...running('mutants'),
      blockedWith('mutants', [onCode], []),
      ...ran('gauge', 1, { from: 'mutants', why: 'findings' }),
      ...running('docs'),
    ]);
    assert.equal(read?.text, [LEFT, PAGE_LINE].join('\n'));
  });

  it('reads none after a person’s fix answer chose what the code round takes', () => {
    const events: Event[] = [
      ...grouped().slice(0, -3),
      ...fixAnswer([1]),
      ...ran('implement', 2, FROM_CORRECTNESS),
      ...running('docs'),
    ];
    assert.equal(docsRead(events), undefined);
  });

  it('reads none of a findings round from before a rewind ran the change again', () => {
    const before = lone([onPage], [0]);
    // Without the rewind, the round's docs finding is left to the docs step.
    assert.equal(docsRead([...before, ...running('docs')])?.text, [LEFT, PAGE_LINE].join('\n'));
    const rewound = eventBuilders['batch.rewound']({
      batchId: 'b1',
      toStepId: 'implement',
      by: 'octocat',
      via: 'terminal',
      shas: { 'acme/api': TIP },
    });
    assert.equal(
      docsRead([...before, rewound, ...ran('implement', 3), ...running('docs')]),
      undefined,
    );
  });

  it('reads none when the findings round named no doc', () => {
    assert.equal(docsRead([...lone([onCode], []), ...running('docs')]), undefined);
  });

  it('reads none when no findings round sent the batch back', () => {
    assert.equal(docsRead([...head('nip'), ...ran('implement', 1), ...running('docs')]), undefined);
  });

  it('reads none when the step that sent the batch back has no ended attempt', () => {
    const events = [
      ...head('nip'),
      ...ran('implement', 1),
      ...ran('implement', 2, { from: 'ghost', why: 'findings' }),
      ...running('docs'),
    ];
    assert.equal(docsRead(events), undefined);
  });

  it('is read by the docs step alone: another step with no route reads none', () => {
    const batch = batchOf([...lone([onPage], [0]), ...running('docs')]);
    assert.equal(
      routeOf(batch, roundRef('docs', 1), () => undefined),
      undefined,
    );
  });
});

describe('the findings a docs-only round sends the docs step, and those the Cellarman leaves', () => {
  const docsOnly = [
    ...head('nip'),
    ...ran('implement', 1),
    ...running('taste'),
    blockedWith('taste', [onPage], [0]),
    scheduledAttempt('docs', 1, ROUTE),
    startedAttempt('docs', 1, TIP),
  ];

  it('tells the docs attempt that the findings of the round are its own', () => {
    const route = routeOf(
      batchOf(docsOnly),
      roundRef('docs', 1),
      () => undefined,
      () => undefined,
      groupOf,
      false,
      true,
    );
    assert.equal(
      route?.text,
      [
        'Step taste ended: blocked (findings): the Taster asks for changes',
        ['Of its findings, these are about docs, so they are yours:', PAGE_LINE].join('\n'),
      ].join('\n\n'),
    );
  });

  it('tells any other step that they are left for the docs step', () => {
    const route = routeOf(batchOf(docsOnly), roundRef('docs', 1), () => undefined);
    assert.match(
      route?.text ?? '',
      /You leave the docs, so they are left as they are, for the docs step:/,
    );
  });

  it('has the docs attempt answer the docs findings, and no other step answer them', () => {
    const batch = batchOf(docsOnly);
    assert.deepStrictEqual(findingsRouteOf(batch, roundRef('docs', 1), groupOf, true), {
      from: 'taste',
      findings: [{ file: 'docs/design/recipes/tasting.md', line: 26 }],
    });
    assert.deepStrictEqual(findingsRouteOf(batch, roundRef('docs', 1), groupOf), {
      from: 'taste',
      findings: [],
    });
  });

  it('has the docs attempt of a group’s round answer the docs findings of its children', () => {
    const batch = batchOf([
      ...grouped().slice(0, -3),
      scheduledAttempt('docs', 1, FROM_CORRECTNESS),
      startedAttempt('docs', 1, TIP),
    ]);
    assert.deepStrictEqual(findingsRouteOf(batch, roundRef('docs', 1), groupOf, true), {
      from: 'correctness',
      findings: [{ step: 'security', file: 'docs/design/recipes/tasting.md', line: 26 }],
    });
  });
});

describe('a parallel group’s section for a child whose findings name docs', () => {
  it('counts the findings about docs apart, for the docs step', () => {
    const planned = routeOf(
      batchOf(grouped()),
      roundRef('implement', 2),
      () => undefined,
      () => undefined,
      groupOf,
    );
    assert.ok(planned !== undefined);
    assert.match(routeInput(planned).text, /- and 1 about docs, listed apart for the docs step/);
    // The line itself is the head's: the Cellarman leaves it.
    assert.match(
      planned.text,
      /for the docs step:\n- minor in docs\/design\/recipes\/tasting\.md:26/,
    );
  });

  it('counts no finding about docs among those a cut of the group’s findings left out', () => {
    const planned = routeOf(
      batchOf(grouped([onCode, onPage], [1])),
      roundRef('implement', 2),
      () => undefined,
      () => undefined,
      groupOf,
    );
    assert.ok(planned !== undefined);
    // An out doc as long as the limit leaves no room for any line of the other child's section.
    const doc = 'd'.repeat(MAX_ROUTE_INPUT_BYTES);
    const { text } = routeInput(planned, { kind: 'text', text: doc });
    assert.ok(
      text.endsWith(
        `\n[cut: past the route input's limit of ${MAX_ROUTE_INPUT_BYTES} bytes, left out: 1 finding of security]`,
      ),
      text.slice(-200),
    );
  });
});

describe('the round a person’s fix answer sends back when a group child raised a docs finding', () => {
  const answered = (fix: readonly number[]): Batch =>
    batchOf([
      ...grouped().slice(0, -3),
      ...fixAnswer(fix),
      scheduledAttempt('implement', 2, FROM_CORRECTNESS),
    ]);

  it('names the child that raised the docs finding marked fix', () => {
    assert.deepStrictEqual(findingsRouteOf(answered([2]), roundRef('implement', 2), groupOf), {
      from: 'correctness',
      findings: [{ step: 'security', file: 'docs/design/recipes/tasting.md', line: 26 }],
    });
  });
});
