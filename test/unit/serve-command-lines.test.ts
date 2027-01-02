// The lasting line `foedrum serve` prints for each command a person typed (#1680): what was done,
// to which batch, by whom and from where, for every event type a person can cause. A line about one
// batch leads with the batch and its recipe, as a step line does (#2005). Pure: states folded from
// events, no store, no process.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { commandLines, lastingLines } from '../../src/cli/serve-lines.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { issueKey } from '../../src/engine/issue-ledger.ts';
import { Event, Surface } from '../../src/schemas/events.ts';
import { schemaTakes } from '../helpers/barkeeper.ts';
import {
  barkeeperComparedEvent,
  barkeeperDecidedEvent,
  barkeeperNotedEvent,
  barkeeperPickedEvent,
  commandRefusedEvent,
  eventBuilders,
  handStepAddedEvent,
  handStepDoneEvent,
  helperRanEvent,
  problemDecidedEvent,
  proofApprovedEvent,
  recipeChosenBy,
  rightGrantedEvent,
  rightRevokedEvent,
} from '../helpers/events.ts';
import { checkedAt, issuePart, keptEvent } from '../helpers/order-secrets.ts';

const at = '2026-10-17T12:00:00.000Z';

/** A batch of Brewery issue `issue`, ordered and under the recipe stout. */
const ordered = (batchId: string, issue: number): Event[] => [
  eventBuilders['batch.ordered']({ batchId, order: { issue }, routeBy: at }),
  recipeChosenBy.label({ batchId, recipe: 'stout', reason: 'label' }),
];

/** The state the lines name their batch from: the Brewery's issue 12. */
const known = ordered('12-1', 12);

/** The state once a person chose the recipe porter for batch 12. */
const underPorter = [
  ...known,
  recipeChosenBy.human({ batchId: '12-1', recipe: 'porter', reason: 'a person chose it' }),
];

/** The lines for `typed`, with the batches of `setup` known. */
const said = (typed: Event[], setup: Event[] = known): string[] => commandLines(fold(setup), typed);

/** The one line for `typed`; the test fails when there is not exactly one. */
const oneLine = (typed: Event[], setup: Event[] = known): string => {
  const lines = said(typed, setup);
  assert.equal(lines.length, 1, lines.join('\n'));
  return lines[0] ?? '';
};

const resumed = (over: Partial<Omit<Extract<Event, { type: 'batch.resumed' }>, 'type'>>): Event =>
  eventBuilders['batch.resumed']({ batchId: '12-1', ...over });

/** What a command on issues records of what it did, and of who gave it. */
const onIssue = (
  kind: 'group' | 'file' | 'label' | 'close',
  result: unknown,
  given: { by: string; via: Surface } = { by: 'bea as foedrum-consultant', via: 'terminal' },
): Event => {
  const { batchId, effect } = issueKey(kind);
  return eventBuilders['effect.applied']({
    key: effectKey.encode({ batchId, effect: `${effect}.1` }),
    result,
    ...given,
  });
};

interface Row {
  /** The event type a person causes that the row proves has a line. */
  covers: Event['type'];
  name: string;
  /** What a command writes: one event, or the several events of one command. */
  events: Event[];
  /** The batches the line names its batch from, when the batch is not the Brewery's issue 12. */
  setup?: Event[];
  line: string | RegExp;
  /** Text of the event that the line carries. */
  includes?: string[];
}

const rows: Row[] = [
  {
    covers: 'batch.ordered',
    name: 'an order a person gave by hand',
    setup: ordered('13-1', 13),
    events: [
      eventBuilders['batch.ordered']({
        batchId: '13-1',
        order: { issue: 13 },
        routeBy: at,
        by: 'ada',
        via: 'terminal',
      }),
    ],
    line: /^#13 {2}stout {2}ordered\b/,
  },
  {
    covers: 'batch.recipe_chosen',
    name: 'a recipe a person chose',
    setup: underPorter,
    events: [
      recipeChosenBy.human({ batchId: '12-1', recipe: 'porter', reason: 'a person chose it' }),
    ],
    line: /^#12 {2}porter {2}recipe set to porter\b/,
  },
  {
    covers: 'batch.recipe_chosen',
    name: 'a recipe a person chose at a Stuck batch, which also resumes it',
    setup: underPorter,
    events: [
      recipeChosenBy.human({ batchId: '12-1', recipe: 'porter', reason: 'a person chose it' }),
      resumed({ action: 'recipe' }),
    ],
    line: /^#12 {2}porter {2}recipe set to porter\b/,
  },
  {
    covers: 'input.received',
    name: 'an answer to the questions of a step, which also resumes the batch',
    events: [
      eventBuilders['input.received']({
        batchId: '12-1',
        answers: [
          { q: 'Ship it?', answer: 'yes' },
          { q: 'Which branch?', answer: 'main' },
        ],
      }),
      resumed({ action: 'answer' }),
    ],
    line: '#12  stout  answered (2 answers)',
  },
  {
    covers: 'batch.resumed',
    name: 'a retry',
    events: [resumed({ action: 'retry' })],
    line: /^#12 {2}stout {2}retried\b/,
  },
  {
    covers: 'batch.resumed',
    name: 'a skip',
    events: [resumed({ action: 'skip' })],
    line: /^#12 {2}stout {2}skipped\b/,
  },
  {
    covers: 'batch.resumed',
    name: "a lauter's correction of the plan",
    events: [resumed({ action: 'lauter' })],
    line: /^#12 {2}stout {2}lauter\b/,
  },
  {
    covers: 'batch.resumed',
    name: 'an answer to the open findings of a findings stop',
    events: [resumed({ action: 'answer', findings: { fix: [1, 3], ignore: [2] } })],
    line: '#12  stout  findings answered: fix 1,3 ignore 2',
  },
  {
    covers: 'batch.resumed',
    name: 'an answer to a list of proposals',
    events: [
      eventBuilders['input.received']({ batchId: '12-1' }),
      resumed({ action: 'answer', accepted: [2, 4] }),
    ],
    line: /^#12 {2}stout {2}answered\b.*\b2,4\b/,
  },
  {
    covers: 'batch.approved',
    name: 'the approval of a plan',
    events: [eventBuilders['batch.approved']({ batchId: '12-1' })],
    line: '#12  stout  plan approved',
  },
  {
    covers: 'order.ranked',
    name: 'a rank to the first place',
    events: [eventBuilders['order.ranked']({ order: { issue: 12 }, place: { kind: 'first' } })],
    line: /^#12 {2}stout {2}ranked\b.*\bfirst\b/,
  },
  {
    covers: 'order.ranked',
    name: 'a rank to a position',
    events: [
      eventBuilders['order.ranked']({
        order: { issue: 12 },
        place: { kind: 'position', position: 3, arrival: at, tie: 0.5 },
      }),
    ],
    line: /^#12 {2}stout {2}ranked\b.*\b3\b/,
  },
  {
    covers: 'batch.rewound',
    name: 'a rewind with its note',
    events: [
      eventBuilders['batch.rewound']({
        batchId: '12-1',
        toStepId: 'gauge',
        note: 'test the empty case too',
      }),
    ],
    line: '#12  stout  rewound to gauge: "test the empty case too"',
  },
  {
    covers: 'batch.rewound',
    name: 'a rewind with no note',
    events: [eventBuilders['batch.rewound']({ batchId: '12-1', toStepId: 'gauge' })],
    line: '#12  stout  rewound to gauge',
  },
  {
    covers: 'batch.cancelled',
    name: 'a cancel',
    events: [eventBuilders['batch.cancelled']({ batchId: '12-1' })],
    line: /^#12 {2}stout {2}cancelled\b/,
  },
  {
    covers: 'order.approved',
    name: 'a continue that approves a claimed issue',
    events: [eventBuilders['order.approved']({ batchId: '12-1' })],
    line: /^#12 {2}stout {2}changes to its issue (approved|continued)\b/,
  },
  {
    // Typed through a string so that the row type-checks before and after the union holds the event.
    covers: 'proof.approved' as string as Event['type'],
    name: 'a continue that approves the source issue of one proof',
    events: [proofApprovedEvent({ batchId: '12-1' })],
    line: /^#12 {2}stout {2}changes to the source issue of proof\b.*\bapproved\b/,
  },
  {
    covers: 'push.allowed',
    name: 'a refused push a person let go',
    events: [
      eventBuilders['push.allowed']({ batchId: '12-1', why: 'a build output the scan flagged' }),
    ],
    line: /^#12 {2}stout {2}refused push\b/,
    includes: ['a build output the scan flagged'],
  },
  {
    covers: 'batch.taken_over',
    name: 'a batch a person handed to another driver',
    events: [
      eventBuilders['batch.taken_over']({ batchId: '12-1', from: 'cellar-1', to: 'cellar-2' }),
    ],
    line: /^#12 {2}stout {2}taken over\b/,
    includes: ['cellar-1', 'cellar-2'],
  },
  {
    covers: 'sub_order.merged',
    name: 'a record that a sub-order merged',
    events: [eventBuilders['sub_order.merged']({ batchId: '12-1', issue: 7 })],
    line: /^#12 {2}stout {2}sub-order\b.*\bmerged\b/,
    includes: ['7'],
  },
  {
    covers: 'sub_order.dropped',
    name: 'a drop of a sub-order, with its reason',
    events: [
      eventBuilders['sub_order.dropped']({
        batchId: '12-1',
        issue: 7,
        reason: 'measured again first',
      }),
    ],
    line: /^#12 {2}stout {2}sub-order\b.*\bdropped\b/,
    includes: ['7', 'measured again first'],
  },
  {
    covers: 'order.paused',
    name: 'a pause of the whole Brewery, with why',
    events: [eventBuilders['order.paused']({ why: 'night: winding down' })],
    line: 'paused all: night: winding down',
  },
  {
    covers: 'order.paused',
    name: 'a pause of one order',
    events: [eventBuilders['order.paused']({ order: { issue: 12 } })],
    line: '#12  stout  paused',
  },
  {
    covers: 'order.continued',
    name: 'a continue of the whole Brewery',
    events: [eventBuilders['order.continued']()],
    line: 'continued all',
  },
  {
    covers: 'order.continued',
    name: 'a continue of one order',
    events: [eventBuilders['order.continued']({ order: { issue: 12 } })],
    line: '#12  stout  continued',
  },
  {
    covers: 'wind_down.started',
    name: 'a wind-down',
    events: [eventBuilders['wind_down.started']()],
    line: /^(?=.*\bwind)(?=.*\bdown\b)/i,
  },
  {
    covers: 'right.granted' as string as Event['type'],
    name: 'a right handed to the Barkeeper',
    events: [rightGrantedEvent({ kind: 'rewind' })],
    line: /\bgrant|\bhand/i,
    includes: ['rewind'],
  },
  {
    covers: 'right.revoked' as string as Event['type'],
    name: 'a right taken back from the Barkeeper',
    events: [rightRevokedEvent({ kind: 'rewind' })],
    line: /\brevok|\b(taken|took) back\b/i,
    includes: ['rewind'],
  },
  {
    covers: 'barkeeper.decided' as string as Event['type'],
    name: 'a decision of the Barkeeper, with its reason',
    events: [barkeeperDecidedEvent({ order: { issue: 12 }, reason: 'the runner was down' })],
    line: /barkeeper|decid/i,
    includes: ['#12', 'the runner was down'],
  },
  {
    covers: 'barkeeper.noted' as string as Event['type'],
    name: 'a note of the Barkeeper, its text kept on the line',
    events: [barkeeperNotedEvent({ text: 'the runner was down\nforged\u2028line' })],
    line: /^(?=.*\bnote)[^\n\r\u2028\u2029]* by barkeeper$/i,
    includes: ['the runner was down', 'forged'],
  },
  {
    covers: 'hand_step.added',
    name: 'a hand step added to the list, its text kept on the line',
    events: [handStepAddedEvent({ number: 3, text: 'log in to npm\nforged\u2028line' })],
    line: /^(?=.*\bhand step 3 added\b)[^\n\r\u2028\u2029]* by barkeeper$/,
    includes: ['log in to npm', 'forged'],
  },
  {
    covers: 'hand_step.done',
    name: 'a hand step taken off the list',
    events: [handStepDoneEvent({ number: 3 })],
    line: 'hand step 3 done',
  },
  {
    covers: 'helper.ran',
    name: 'a run of a helper',
    events: [helperRanEvent()],
    line: 'a helper ran by barkeeper',
  },
  {
    covers: 'barkeeper.picked' as string as Event['type'],
    name: 'a pick of the Barkeeper, with its reason',
    events: [
      barkeeperPickedEvent({
        batchId: '12-1',
        kind: 'recipe',
        command: 'recipe',
        answer: ['porter'],
        reason: 'the runner was down',
      }),
    ],
    line: /\bpick/i,
    includes: ['#12', 'recipe porter', 'the runner was down'],
  },
  {
    covers: 'pull_request.verdict_given',
    name: 'a verdict that a pull request is ready to merge, with who gave it',
    events: [eventBuilders['pull_request.verdict_given']({ batchId: '12-1' })],
    line: /^#12 {2}stout {2}.*\b(ready|verdict)\b/i,
    includes: ['ada'],
  },
  {
    covers: 'pull_request.review_asked',
    name: 'a review a person asked for, with who asked',
    events: [eventBuilders['pull_request.review_asked']({ batchId: '12-1' })],
    line: /^#12 {2}stout {2}.*\breview\b/i,
    includes: ['ada'],
  },
  {
    covers: 'pull_request.problem_decided' as string as Event['type'],
    name: 'an outcome of a problem of a review, with who gave it and why',
    events: [
      problemDecidedEvent({ batchId: '12-1', number: 4, why: 'the order\nallows\u2028that' }),
    ],
    line: /^#12 {2}stout {2}(?=.*\bproblem 4\b)[^\n\r\u2028\u2029]*$/i,
    includes: ['ada', 'allows'],
  },
  {
    covers: 'pull_request.merge_after_set',
    name: 'a wait for another pull request, with who set it',
    events: [eventBuilders['pull_request.merge_after_set']({ batchId: '12-1' })],
    line: /^#12 {2}stout {2}.*\bwaits for\b/i,
    includes: ['https://github.com/acme/web/pull/2', 'ada'],
  },
  {
    covers: 'pull_request.merge_after_cleared',
    name: 'a wait taken back, with who took it back',
    events: [eventBuilders['pull_request.merge_after_cleared']({ batchId: '12-1' })],
    line: /^#12 {2}stout {2}.*\btaken back\b/i,
    includes: ['https://github.com/acme/web/pull/2', 'ada'],
  },
  {
    covers: 'effect.applied',
    name: 'a group of issues a person made, ending with who typed it',
    events: [onIssue('group', { ticket: { issue: 9 }, originals: [3, 5] })],
    line: /(\bgrouped\b|\btakes over\b).* by foedrum-consultant$/i,
    includes: ['#3', '#5', '#9'],
  },
  {
    covers: 'effect.applied',
    name: 'an issue a person filed, ending with who typed it',
    events: [onIssue('file', { ticket: { issue: 9 }, originals: [] })],
    line: /\bfiled\b.* by foedrum-consultant$/i,
    includes: ['#9'],
  },
  {
    covers: 'effect.applied',
    name: 'the labels a person added to an issue, ending with who typed it',
    events: [onIssue('label', { order: { issue: 3 } })],
    line: /\blabell?ed\b.* by foedrum-consultant$/i,
    includes: ['#3'],
  },
  {
    covers: 'effect.applied',
    name: 'an issue a person closed, ending with who typed it',
    events: [onIssue('close', { order: { issue: 3 } })],
    line: /\bclosed\b.* by foedrum-consultant$/i,
    includes: ['#3'],
  },
  {
    covers: 'effect.applied',
    name: "a close of a target repository's issue, which it names with its repository",
    events: [onIssue('close', { order: { issue: 3, repo: 'acme/web' } })],
    line: /\bclosed\b/i,
    includes: ['web#3'],
  },
];

/**
 * The event types a person can cause: those whose events take `by` and `via`, but the record of a
 * refused command, which did nothing, and the comparison with the Barkeeper's pick, which the
 * engineer's command already says. Neither gets a line.
 */
const commandTypes = (Object.keys(eventBuilders) as (keyof typeof eventBuilders)[]).filter(
  (type) => {
    if (['command.refused', 'barkeeper.compared'].includes(String(type))) return false;
    const built: object =
      type === 'batch.recipe_chosen' ? recipeChosenBy.human() : eventBuilders[type]();
    return Event.safeParse({ ...built, by: 'ada', via: 'terminal' }).success;
  },
);

describe('commandLines', () => {
  it('prints no line of its own for the comparison of a pick with the command beside it', () => {
    const typed = [resumed({}), barkeeperComparedEvent({ order: { issue: 12 } })];
    schemaTakes(typed);
    assert.deepEqual(said(typed), said([resumed({})]));
  });

  describe('a line for each command a person can cause (#1680)', () => {
    for (const row of rows) {
      it(`says ${row.name} as one line`, () => {
        schemaTakes(row.events);
        const line = oneLine(row.events, row.setup);
        if (typeof row.line === 'string') assert.equal(line, row.line);
        else assert.match(line, row.line);
        for (const text of row.includes ?? []) assert.ok(line.includes(text), line);
      });
    }

    it('has a line for every event type a person can cause: a new type fails here until it has one', () => {
      assert.ok(commandTypes.length >= 15, commandTypes.join(', '));
      for (const type of commandTypes) {
        const mine = rows.filter((row) => row.covers === type);
        assert.ok(mine.length > 0, `no row proves a line for ${type}`);
        for (const row of mine) {
          assert.ok(said(row.events, row.setup).length > 0, `${type} has no line: ${row.name}`);
        }
      }
    });
  });

  it('says nothing of an order that is over: what ended it has its own line', () => {
    const ended = eventBuilders['order.ended']({ order: { issue: 12 } });
    schemaTakes([ended]);
    assert.deepEqual(said([ended]), []);
  });

  describe('who (#1908)', () => {
    const cancelled = (via: Surface): string =>
      oneLine([eventBuilders['batch.cancelled']({ batchId: '12-1', by: 'bea', via })]);

    for (const via of Surface.options.filter((each) => each !== 'once')) {
      it(`names neither the user nor the surface the event holds: ${via}`, () => {
        // `by barkeeper` says who typed the command, not where it came from.
        const who = via === 'barkeeper' ? ' by barkeeper' : '';
        assert.equal(cancelled(via), `#12  stout  cancelled${who}`);
      });
    }

    it('names the user, and that the Barkeeper typed it, for a command through once', () => {
      assert.equal(cancelled('once'), '#12  stout  cancelled by bea, typed by barkeeper');
    });
  });

  describe('the by-name of a command typed with --as (#2005)', () => {
    const by = 'bea as foedrum-consultant';
    const order = { issue: 12 };
    const named: { name: string; events: Event[]; setup?: Event[]; line: string }[] = [
      {
        name: 'an order given by hand',
        events: [
          eventBuilders['batch.ordered']({
            batchId: '12-1',
            order,
            routeBy: at,
            by,
            via: 'terminal',
          }),
        ],
        line: '#12  stout  ordered by foedrum-consultant',
      },
      {
        name: 'a chosen recipe',
        setup: underPorter,
        events: [recipeChosenBy.human({ batchId: '12-1', recipe: 'porter', by })],
        line: '#12  porter  recipe set to porter by foedrum-consultant',
      },
      {
        name: 'a retry',
        events: [resumed({ action: 'retry', by })],
        line: '#12  stout  retried by foedrum-consultant',
      },
      {
        name: 'a skip',
        events: [resumed({ action: 'skip', by })],
        line: '#12  stout  skipped by foedrum-consultant',
      },
      {
        name: "a lauter's correction",
        events: [resumed({ action: 'lauter', by })],
        line: "#12  stout  lauter's correction of the plan applied by foedrum-consultant",
      },
      {
        name: 'an answer to findings',
        events: [resumed({ action: 'answer', findings: { fix: [1], ignore: [] }, by })],
        line: '#12  stout  findings answered by foedrum-consultant: fix 1',
      },
      {
        name: 'an answer to questions',
        events: [
          eventBuilders['input.received']({ batchId: '12-1', by }),
          resumed({ action: 'answer', by }),
        ],
        line: '#12  stout  answered by foedrum-consultant (1 answer)',
      },
      {
        name: 'an answer with no other event',
        events: [resumed({ action: 'answer', by })],
        line: '#12  stout  answered by foedrum-consultant',
      },
      {
        name: 'a plan approval',
        events: [eventBuilders['batch.approved']({ batchId: '12-1', by })],
        line: '#12  stout  plan approved by foedrum-consultant',
      },
      {
        name: 'a rank',
        events: [eventBuilders['order.ranked']({ order, by })],
        line: '#12  stout  ranked first by foedrum-consultant',
      },
      {
        name: 'a rewind',
        events: [eventBuilders['batch.rewound']({ batchId: '12-1', toStepId: 'gauge', by })],
        line: '#12  stout  rewound to gauge by foedrum-consultant',
      },
      {
        name: 'a cancel',
        events: [eventBuilders['batch.cancelled']({ batchId: '12-1', by })],
        line: '#12  stout  cancelled by foedrum-consultant',
      },
      {
        name: 'an approval of issue changes',
        events: [eventBuilders['order.approved']({ batchId: '12-1', by })],
        line: '#12  stout  changes to its issue approved by foedrum-consultant',
      },
      {
        name: 'a keep of what the scan found',
        events: [{ ...keptEvent('12-1', [checkedAt(issuePart, at)]), by }],
        line: '#12  stout  what the scan found in its issue kept as no secret by foedrum-consultant',
      },
      {
        name: "the approval of a proof's third attempt",
        events: [proofApprovedEvent({ batchId: '12-1', attempt: 3, by })],
        line: '#12  stout  changes to the source issue of proof prove #3 approved by foedrum-consultant',
      },
      {
        name: 'a push let go',
        events: [eventBuilders['push.allowed']({ batchId: '12-1', why: 'a build output', by })],
        line: '#12  stout  refused push allowed by foedrum-consultant: a build output',
      },
      {
        name: 'a takeover',
        events: [eventBuilders['batch.taken_over']({ batchId: '12-1', by })],
        line: '#12  stout  taken over from cellar-1 to cellar-2 by foedrum-consultant',
      },
      {
        name: 'a sub-order recorded as merged',
        events: [eventBuilders['sub_order.merged']({ batchId: '12-1', issue: 7, by })],
        line: '#12  stout  sub-order #7 recorded as merged by foedrum-consultant',
      },
      {
        name: 'a dropped sub-order',
        events: [
          eventBuilders['sub_order.dropped']({ batchId: '12-1', issue: 7, reason: 'late', by }),
        ],
        line: '#12  stout  sub-order #7 dropped by foedrum-consultant: late',
      },
      {
        name: 'a pause of one order',
        events: [eventBuilders['order.paused']({ order, by })],
        line: '#12  stout  paused by foedrum-consultant',
      },
      {
        name: 'a continue of one order',
        events: [eventBuilders['order.continued']({ order, by })],
        line: '#12  stout  continued by foedrum-consultant',
      },
      {
        name: 'a wind-down',
        events: [eventBuilders['wind_down.started']({ by })],
        line: 'wind-down started by foedrum-consultant',
      },
    ];
    for (const row of named) {
      it(`ends the line of ${row.name} with who typed it`, () => {
        assert.equal(oneLine(row.events, row.setup), row.line);
      });
    }
  });

  describe('the batch', () => {
    it("names a claimed batch as the other lines do: its Brewery issue and the target's issue", () => {
      const claimed = [
        eventBuilders['batch.ordered']({
          batchId: 'foedrum-1667',
          order: { issue: 1667, repo: 'acme/foedrum' },
          routeBy: at,
        }),
        eventBuilders['effect.applied']({
          key: effectKey.encode({ batchId: 'foedrum-1667', effect: 'order.issue' }),
          result: 254,
        }),
        recipeChosenBy.label({ batchId: 'foedrum-1667', recipe: 'stout', reason: 'label' }),
      ];
      const line = oneLine(
        [
          eventBuilders['batch.rewound']({
            batchId: 'foedrum-1667',
            toStepId: 'gauge',
            note: 'again',
          }),
        ],
        claimed,
      );
      assert.equal(line, '#254 (foedrum#1667)  stout  rewound to gauge: "again"');
    });

    it('names an order a rank or a pause names, by its Brewery issue', () => {
      const lines = said([
        eventBuilders['order.ranked']({ order: { issue: 12 }, place: { kind: 'first' } }),
        eventBuilders['order.paused']({ order: { issue: 12 }, why: 'review first' }),
      ]);
      assert.equal(lines.length, 2, lines.join('\n'));
      for (const line of lines) assert.match(line, /^#12 {2}stout {2}(ranked|paused)\b/);
    });
  });

  describe('the lead of a command line (#2005)', () => {
    /** Batch `issue`, ordered and routed to `recipe` by its label. */
    const under = (issue: number, recipe: string): Event[] => {
      const batchId = `${issue}-1`;
      return [
        eventBuilders['batch.ordered']({ batchId, order: { issue }, routeBy: at }),
        recipeChosenBy.label({ batchId, recipe, reason: 'label' }),
      ];
    };

    it('has the column widths of a step line of the same tick', () => {
      const before = fold([
        ...under(12, 'stout'),
        ...under(1234, 'deep-brew'),
        eventBuilders['step.scheduled']({
          batchId: '1234-1',
          stepId: 'brew',
          attempt: 1,
          deadlineAt: at,
        }),
        eventBuilders['step.started']({ at, batchId: '1234-1', stepId: 'brew', attempt: 1 }),
      ]);
      const after = fold(
        [
          eventBuilders['step.finished']({
            at,
            batchId: '1234-1',
            stepId: 'brew',
            attempt: 1,
            outcome: { kind: 'succeeded', output: { status: 'done', summary: 'Brewed' } },
          }),
        ],
        before,
      );
      const command = commandLines(after, [eventBuilders['batch.cancelled']({ batchId: '12-1' })]);
      assert.deepStrictEqual(lastingLines(before, after), ['#1234  deep-brew  brew #1 succeeded']);
      assert.deepStrictEqual(command, ['#12    stout      cancelled']);
    });

    it('leads a pause of a claimed order with its Brewery number, its target issue and its recipe', () => {
      const claimed = [
        eventBuilders['batch.ordered']({
          batchId: 'foedrum-1667',
          order: { issue: 1667, repo: 'acme/foedrum' },
          routeBy: at,
        }),
        eventBuilders['effect.applied']({
          key: effectKey.encode({ batchId: 'foedrum-1667', effect: 'order.issue' }),
          result: 254,
        }),
        recipeChosenBy.label({ batchId: 'foedrum-1667', recipe: 'stout', reason: 'label' }),
      ];
      const order = { issue: 1667, repo: 'acme/foedrum' };
      const line = oneLine([eventBuilders['order.paused']({ order })], claimed);
      assert.equal(line, '#254 (foedrum#1667)  stout  paused');
    });

    it('leads a pause of one order with the recipe of its live batch, not of an ended one', () => {
      const again = [
        ...under(12, 'porter'),
        eventBuilders['batch.cancelled']({ batchId: '12-1' }),
        eventBuilders['batch.ordered']({ batchId: '12-2', order: { issue: 12 }, routeBy: at }),
        recipeChosenBy.label({ batchId: '12-2', recipe: 'stout', reason: 'label' }),
      ];
      const line = oneLine([eventBuilders['order.paused']({ order: { issue: 12 } })], again);
      assert.equal(line, '#12  stout   paused');
    });

    it('keeps the shape of a rank of an order that has no batch: regression test', () => {
      const line = oneLine([
        eventBuilders['order.ranked']({ order: { issue: 31 }, place: { kind: 'first' } }),
      ]);
      assert.equal(line, '#31 ranked first');
    });
  });

  describe('one line for one command', () => {
    it('says the answer to the questions of a step once, though the command writes two events', () => {
      const lines = said([
        eventBuilders['input.received']({ batchId: '12-1' }),
        resumed({ action: 'answer' }),
      ]);
      assert.deepStrictEqual(lines, ['#12  stout  answered (1 answer)']);
    });

    it('says the answer that chose a recipe once, though the command writes three events', () => {
      const lines = said(
        [
          eventBuilders['input.received']({ batchId: '12-1' }),
          recipeChosenBy.human({
            batchId: '12-1',
            recipe: 'porter',
            askedBy: 'route',
            suggested: 'stout',
          }),
          resumed({ action: 'answer' }),
        ],
        underPorter,
      );
      assert.equal(lines.length, 1, lines.join('\n'));
      assert.match(lines[0] ?? '', /^#12 {2}porter {2}recipe set to porter\b/);
    });

    it('says each of the commands that were typed, in the order they were written', () => {
      const lines = said([
        eventBuilders['batch.rewound']({ batchId: '12-1', toStepId: 'gauge' }),
        eventBuilders['batch.cancelled']({ batchId: '12-1', by: 'bea' }),
        eventBuilders['order.continued'](),
      ]);
      assert.deepStrictEqual(lines, [
        '#12  stout  rewound to gauge',
        '#12  stout  cancelled',
        'continued all',
      ]);
    });
  });

  describe('the Barkeeper', () => {
    for (const via of ['barkeeper', 'once'] as const) {
      it(`says its command on an issue once, by the line of its decision: ${via}`, () => {
        const events = [
          onIssue('close', { order: { issue: 3 } }, { by: 'ada', via }),
          barkeeperDecidedEvent({
            kind: 'close',
            command: 'close',
            order: { issue: 3 },
            ...(via === 'once' ? { engineerAsked: true } : {}),
          }),
        ];
        schemaTakes(events);
        const lines = said(events);
        assert.equal(lines.length, 1, lines.join('\n'));
        assert.match(lines[0] ?? '', /^#3 the Barkeeper's close\b/);
      });
    }

    it('prints no line for a refusal, of a batch or of none, and still the command beside it', () => {
      const { batchId, ...ofNoBatch } = commandRefusedEvent({
        kind: 'pause',
        command: 'pause',
      }) as Event & { batchId?: string };
      assert.equal(batchId, 'b1');
      const events = [
        commandRefusedEvent({ batchId: '12-1' }),
        ofNoBatch as Event,
        eventBuilders['batch.cancelled']({ batchId: '12-1' }),
      ];
      schemaTakes(events);
      assert.deepStrictEqual(said(events), ['#12  stout  cancelled']);
    });

    it('ends the line of a grant and of a revoke with who typed it', () => {
      for (const build of [rightGrantedEvent, rightRevokedEvent]) {
        const event = build({ by: 'bea as foedrum-consultant' });
        schemaTakes([event]);
        const line = oneLine([event]);
        assert.match(line, / by foedrum-consultant$/);
      }
    });
  });

  describe("a small fix's records", () => {
    it('get no line of their own, and the command beside them keeps its line', () => {
      const record = eventBuilders['effect.applied']({
        key: effectKey.encode({ batchId: '12-1', effect: 'fix.1' }),
        result: {
          pullRequest: 'https://github.com/acme/web/pull/1',
          head: '12'.repeat(20),
          brewer: 'nipper',
          order: 'one sentence',
        },
        by: 'bea',
        via: 'terminal',
      });
      schemaTakes([record]);

      const line = oneLine([record, onIssue('close', { order: { issue: 3 } })]);
      assert.match(line, /\bclosed\b/);
    });
  });

  describe('events no person typed', () => {
    it('prints nothing for an effect the engine applied by itself, which names no giver', () => {
      const applied = eventBuilders['effect.applied']();
      schemaTakes([applied]);
      assert.deepEqual(said([applied]), []);
    });

    it('prints nothing for what serve and the engine wrote, and still prints the command beside them', () => {
      const lines = said([
        eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: at }),
        recipeChosenBy.label({ batchId: '12-1', recipe: 'stout', reason: 'label' }),
        recipeChosenBy.router({ batchId: '12-1', recipe: 'stout', reason: 'the router chose it' }),
        eventBuilders['step.scheduled']({ batchId: '12-1', stepId: 'brew', attempt: 1 }),
        eventBuilders['step.finished']({ batchId: '12-1', stepId: 'brew', attempt: 1 }),
        eventBuilders['batch.stuck']({ batchId: '12-1' }),
        eventBuilders['batch.on_tap']({ batchId: '12-1' }),
        eventBuilders['pull_request.ended']({ batchId: '12-1' }),
        eventBuilders['wind_down.ended'](),
        eventBuilders['batch.cancelled']({ batchId: '12-1' }),
      ]);
      assert.equal(lines.length, 1, lines.join('\n'));
      assert.match(lines[0] ?? '', /^#12 {2}stout {2}cancelled\b/);
    });
  });

  describe("a person's text", () => {
    const rewind = (note: string): string =>
      oneLine([eventBuilders['batch.rewound']({ batchId: '12-1', toStepId: 'gauge', note })]);

    it('keeps a note that is short as it is, in quotes', () => {
      assert.equal(
        rewind('cover the empty case'),
        '#12  stout  rewound to gauge: "cover the empty case"',
      );
    });

    it('puts a note of several lines on one line', () => {
      const line = rewind('first line\nsecond line\r\n\n  third\tline');
      assert.ok(!/[\r\n]/.test(line), JSON.stringify(line));
      assert.equal(line, '#12  stout  rewound to gauge: "first line second line third line"');
    });

    it('cuts a long note to 120 characters, ellipsis included, as a Stuck sentence is cut', () => {
      assert.equal(rewind('x'.repeat(300)), `#12  stout  rewound to gauge: "${'x'.repeat(119)}…"`);
    });

    it('keeps a note of exactly 120 characters whole', () => {
      const note = 'y'.repeat(120);
      assert.equal(rewind(note), `#12  stout  rewound to gauge: "${note}"`);
    });

    it('never cuts inside a character outside the BMP', () => {
      const line = rewind('😀'.repeat(200));
      assert.equal(line, line.toWellFormed());
      assert.ok(line.endsWith('…"'), line);
      const noted = line.slice(line.indexOf('"') + 1, -1);
      assert.equal(Array.from(noted).length, 120, noted);
    });

    it("puts a pause's reason on one line and cuts it as a note is cut", () => {
      const why = `night\nshift ${'z'.repeat(300)}`;
      const line = oneLine([eventBuilders['order.paused']({ why })]);
      assert.ok(!line.includes('\n'), JSON.stringify(line));
      assert.ok(line.startsWith('paused all: night shift zzz'), line);
      assert.ok(line.endsWith('…'), line);
      assert.equal(Array.from(line.slice(line.indexOf(': ') + 2)).length, 120, line);
    });

    it('puts the reason typed with a rank after who typed it, on one line', () => {
      const line = oneLine([
        eventBuilders['order.ranked']({
          order: { issue: 12 },
          place: { kind: 'first' },
          why: 'ahead of\nthe release',
          by: 'bea as foedrum-consultant',
        }),
      ]);
      assert.equal(line, '#12  stout  ranked first by foedrum-consultant: ahead of the release');
    });

    it('puts the note of a findings answer on the line, on one line', () => {
      const line = oneLine([
        resumed({
          action: 'answer',
          findings: { fix: [1], ignore: [] },
          note: 'keep\nit tidy',
        }),
      ]);
      assert.ok(!line.includes('\n'), JSON.stringify(line));
      assert.match(line, /^#12 {2}stout {2}findings answered: /);
      assert.ok(line.includes('keep it tidy'), line);
    });

    it('puts the reason of a drop on one line', () => {
      const line = oneLine([
        eventBuilders['sub_order.dropped']({ batchId: '12-1', reason: 'not\nneeded' }),
      ]);
      assert.ok(!line.includes('\n'), JSON.stringify(line));
      assert.ok(line.includes('not needed'), line);
    });
  });
});
