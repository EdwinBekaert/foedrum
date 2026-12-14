// The lasting line `foedrum serve` prints for each command a person typed (#1680): what was done,
// to which batch, by whom and from where, for every event type a person can cause. Pure: states
// folded from events, no store, no process.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { commandLines } from '../../src/cli/serve-lines.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { Event, Surface } from '../../src/schemas/events.ts';
import { eventBuilders, proofApprovedEvent, recipeChosenBy } from '../helpers/events.ts';

const at = '2026-10-17T12:00:00.000Z';

/** A batch of Brewery issue `issue`, ordered and under the recipe stout. */
const ordered = (batchId: string, issue: number): Event[] => [
  eventBuilders['batch.ordered']({ batchId, order: { issue }, routeBy: at }),
  recipeChosenBy.label({ batchId, recipe: 'stout', reason: 'label' }),
];

/** The state the lines name their batch from: the Brewery's issue 12. */
const known = ordered('12-1', 12);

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
    line: /^#13 .*\bordered\b.* by ada via terminal\b/,
  },
  {
    covers: 'batch.recipe_chosen',
    name: 'a recipe a person chose',
    events: [
      recipeChosenBy.human({ batchId: '12-1', recipe: 'porter', reason: 'a person chose it' }),
    ],
    line: /^#12 .*\brecipe\b.*\bporter\b.* by ada via terminal\b/,
  },
  {
    covers: 'batch.recipe_chosen',
    name: 'a recipe a person chose at a Stuck batch, which also resumes it',
    events: [
      recipeChosenBy.human({ batchId: '12-1', recipe: 'porter', reason: 'a person chose it' }),
      resumed({ action: 'recipe' }),
    ],
    line: /^#12 .*\brecipe\b.*\bporter\b.* by ada via terminal\b/,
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
    line: '#12 answered by ada via terminal (2 answers)',
  },
  {
    covers: 'batch.resumed',
    name: 'a retry',
    events: [resumed({ action: 'retry' })],
    line: /^#12 .*\bretried\b.* by ada via terminal\b/,
  },
  {
    covers: 'batch.resumed',
    name: 'a skip',
    events: [resumed({ action: 'skip' })],
    line: /^#12 .*\bskipped\b.* by ada via terminal\b/,
  },
  {
    covers: 'batch.resumed',
    name: "a lauter's correction of the plan",
    events: [resumed({ action: 'lauter' })],
    line: /^#12 .*\blauter\b.* by ada via terminal\b/,
  },
  {
    covers: 'batch.resumed',
    name: 'an answer to the open findings of a findings stop',
    events: [resumed({ action: 'answer', findings: { fix: [1, 3], ignore: [2] } })],
    line: '#12 findings answered by ada via terminal: fix 1,3 ignore 2',
  },
  {
    covers: 'batch.resumed',
    name: 'an answer to a list of proposals',
    events: [
      eventBuilders['input.received']({ batchId: '12-1' }),
      resumed({ action: 'answer', accepted: [2, 4] }),
    ],
    line: /^#12 .*\banswered by ada via terminal\b.*\b2,4\b/,
  },
  {
    covers: 'batch.approved',
    name: 'the approval of a plan',
    events: [eventBuilders['batch.approved']({ batchId: '12-1' })],
    line: '#12 plan approved by ada via terminal',
  },
  {
    covers: 'order.ranked',
    name: 'a rank to the first place',
    events: [eventBuilders['order.ranked']({ order: { issue: 12 }, place: { kind: 'first' } })],
    line: /^#12 .*\branked\b.*\bfirst\b.* by ada via terminal\b/,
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
    line: /^#12 .*\branked\b.*\b3\b.* by ada via terminal\b/,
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
    line: '#12 rewound to gauge by ada via terminal: "test the empty case too"',
  },
  {
    covers: 'batch.rewound',
    name: 'a rewind with no note',
    events: [eventBuilders['batch.rewound']({ batchId: '12-1', toStepId: 'gauge' })],
    line: '#12 rewound to gauge by ada via terminal',
  },
  {
    covers: 'batch.cancelled',
    name: 'a cancel',
    events: [eventBuilders['batch.cancelled']({ batchId: '12-1' })],
    line: /^#12 .*\bcancelled\b.* by ada via terminal\b/,
  },
  {
    covers: 'order.approved',
    name: 'a continue that approves a claimed issue',
    events: [eventBuilders['order.approved']({ batchId: '12-1' })],
    line: /^#12 .*\b(approved|continued)\b.* by ada via terminal\b/,
  },
  {
    // Typed through a string so that the row type-checks before and after the union holds the event.
    covers: 'proof.approved' as string as Event['type'],
    name: 'a continue that approves the source issue of one proof',
    events: [proofApprovedEvent({ batchId: '12-1' })],
    line: /^#12 .*\bproof\b.*\bapproved\b.* by ada via terminal\b/,
  },
  {
    covers: 'push.allowed',
    name: 'a refused push a person let go',
    events: [
      eventBuilders['push.allowed']({ batchId: '12-1', why: 'a build output the scan flagged' }),
    ],
    line: /^#12 .*\bpush\b.* by ada via terminal\b/,
    includes: ['a build output the scan flagged'],
  },
  {
    covers: 'batch.taken_over',
    name: 'a batch a person handed to another driver',
    events: [
      eventBuilders['batch.taken_over']({ batchId: '12-1', from: 'cellar-1', to: 'cellar-2' }),
    ],
    line: /^#12 .*\btaken over\b.* by ada via terminal\b/,
    includes: ['cellar-1', 'cellar-2'],
  },
  {
    covers: 'sub_order.merged',
    name: 'a record that a sub-order merged',
    events: [eventBuilders['sub_order.merged']({ batchId: '12-1', issue: 7 })],
    line: /^#12 .*\bmerged\b.* by ada via terminal\b/,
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
    line: /^#12 .*\bdropped\b.* by ada via terminal\b/,
    includes: ['7', 'measured again first'],
  },
  {
    covers: 'order.paused',
    name: 'a pause of the whole Brewery, with why',
    events: [eventBuilders['order.paused']({ why: 'night: winding down' })],
    line: 'paused all by ada via terminal: night: winding down',
  },
  {
    covers: 'order.paused',
    name: 'a pause of one order',
    events: [eventBuilders['order.paused']({ order: { issue: 12 } })],
    line: '#12 paused by ada via terminal',
  },
  {
    covers: 'order.continued',
    name: 'a continue of the whole Brewery',
    events: [eventBuilders['order.continued']()],
    line: 'continued all by ada via terminal',
  },
  {
    covers: 'order.continued',
    name: 'a continue of one order',
    events: [eventBuilders['order.continued']({ order: { issue: 12 } })],
    line: '#12 continued by ada via terminal',
  },
  {
    covers: 'wind_down.started',
    name: 'a wind-down',
    events: [eventBuilders['wind_down.started']()],
    line: /^(?=.*\bwind)(?=.*\bdown\b).* by ada via terminal\b/i,
  },
];

/** The event types a person can cause: those whose events take `by` and `via`. */
const commandTypes = (Object.keys(eventBuilders) as (keyof typeof eventBuilders)[]).filter(
  (type) => {
    const built: object =
      type === 'batch.recipe_chosen' ? recipeChosenBy.human() : eventBuilders[type]();
    return Event.safeParse({ ...built, by: 'ada', via: 'terminal' }).success;
  },
);

describe('commandLines', () => {
  describe('a line for each command a person can cause (#1680)', () => {
    for (const row of rows) {
      it(`says ${row.name} as one line with who did it and from where`, () => {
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

  describe('who and from where', () => {
    for (const via of Surface.options) {
      it(`names the person and the surface the event holds: ${via}`, () => {
        const line = oneLine([
          eventBuilders['batch.cancelled']({ batchId: '12-1', by: 'bea', via }),
        ]);
        assert.match(line, new RegExp(` by bea via ${via}\\b`));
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
      assert.equal(line, '#254 (foedrum#1667) rewound to gauge by ada via terminal: "again"');
    });

    it('names an order a rank or a pause names, by its Brewery issue', () => {
      const lines = said([
        eventBuilders['order.ranked']({ order: { issue: 12 }, place: { kind: 'first' } }),
        eventBuilders['order.paused']({ order: { issue: 12 }, why: 'review first' }),
      ]);
      assert.equal(lines.length, 2, lines.join('\n'));
      for (const line of lines) assert.match(line, /^#12 /);
    });
  });

  describe('one line for one command', () => {
    it('says the answer to the questions of a step once, though the command writes two events', () => {
      const lines = said([
        eventBuilders['input.received']({ batchId: '12-1' }),
        resumed({ action: 'answer' }),
      ]);
      assert.deepStrictEqual(lines, ['#12 answered by ada via terminal (1 answer)']);
    });

    it('says the answer that chose a recipe once, though the command writes three events', () => {
      const lines = said([
        eventBuilders['input.received']({ batchId: '12-1' }),
        recipeChosenBy.human({
          batchId: '12-1',
          recipe: 'porter',
          askedBy: 'route',
          suggested: 'stout',
        }),
        resumed({ action: 'answer' }),
      ]);
      assert.equal(lines.length, 1, lines.join('\n'));
      assert.match(lines[0] ?? '', /^#12 .* by ada via terminal\b/);
      assert.match(lines[0] ?? '', /\bporter\b/);
    });

    it('says each of the commands that were typed, in the order they were written', () => {
      const lines = said([
        eventBuilders['batch.rewound']({ batchId: '12-1', toStepId: 'gauge' }),
        eventBuilders['batch.cancelled']({ batchId: '12-1', by: 'bea' }),
        eventBuilders['order.continued'](),
      ]);
      assert.deepStrictEqual(lines, [
        '#12 rewound to gauge by ada via terminal',
        lines[1] ?? '',
        'continued all by ada via terminal',
      ]);
      assert.match(lines[1] ?? '', /^#12 .*\bcancelled\b.* by bea via terminal\b/);
    });
  });

  describe('events no person typed', () => {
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
      assert.match(lines[0] ?? '', /^#12 .*\bcancelled\b/);
    });
  });

  describe("a person's text", () => {
    const rewind = (note: string): string =>
      oneLine([eventBuilders['batch.rewound']({ batchId: '12-1', toStepId: 'gauge', note })]);

    it('keeps a note that is short as it is, in quotes', () => {
      assert.equal(
        rewind('cover the empty case'),
        '#12 rewound to gauge by ada via terminal: "cover the empty case"',
      );
    });

    it('puts a note of several lines on one line', () => {
      const line = rewind('first line\nsecond line\r\n\n  third\tline');
      assert.ok(!/[\r\n]/.test(line), JSON.stringify(line));
      assert.equal(
        line,
        '#12 rewound to gauge by ada via terminal: "first line second line third line"',
      );
    });

    it('cuts a long note to 120 characters, ellipsis included, as a Stuck sentence is cut', () => {
      assert.equal(
        rewind('x'.repeat(300)),
        `#12 rewound to gauge by ada via terminal: "${'x'.repeat(119)}…"`,
      );
    });

    it('keeps a note of exactly 120 characters whole', () => {
      const note = 'y'.repeat(120);
      assert.equal(rewind(note), `#12 rewound to gauge by ada via terminal: "${note}"`);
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
      assert.ok(line.startsWith('paused all by ada via terminal: night shift zzz'), line);
      assert.ok(line.endsWith('…'), line);
      assert.equal(Array.from(line.slice(line.indexOf(': ') + 2)).length, 120, line);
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
      assert.match(line, /^#12 findings answered by ada via terminal: /);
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
