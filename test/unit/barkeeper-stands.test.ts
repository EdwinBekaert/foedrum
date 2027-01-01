// The one table of what a person's decision refuses the Barkeeper (engine/barkeeper.ts), and each
// of its cells run through runCli on a batch after that decision. No process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { commands } from '../../src/cli/commands.ts';
import { runCli } from '../../src/cli/run.ts';
import { barkeeperClass, standingTable } from '../../src/engine/barkeeper.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { answerForms, answerFormsOf } from '../../src/engine/stuck-text.ts';
import { Event, StuckReason } from '../../src/schemas/events.ts';
import { append, eventsOf } from '../helpers/barkeeper.ts';
import {
  ASSISTANT,
  accepts,
  asks,
  at,
  barkeeper,
  decisions,
  fail,
  findings,
  heldProof,
  history,
  PERSON,
  recipes,
  refuses,
  resolveRewindCommits,
  review,
  reviewStop,
  reviewsRead,
  rewindTo,
  storeOf,
  type Who,
} from '../helpers/barkeeper-stands.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders, recipeChosenBy, rightGrantedEvent } from '../helpers/events.ts';
import { config } from '../helpers/serve-brewery.ts';

/** What each column covers: a command of the Barkeeper, or `answer` with one of its words. */
const COLUMNS = {
  end: ['cancel', 'answer stop', 'answer close', 'answer cancel'],
  recipe: ['recipe'],
  past: ['skip', 'answer ignore', 'rewind'],
  back: ['rewind'],
  retry: ['retry', 'answer again'],
  approve: ['approve'],
  'same answer': ['answer'],
  fix: ['answer fix'],
  ignore: ['answer ignore'],
  pause: ['pause'],
  continue: ['continue'],
  'proof skip': ['answer skip'],
  nip: ['recipe nip'],
  concurrency: ['concurrency'],
  group: ['group'],
  file: ['file'],
  label: ['label'],
  close: ['close'],
  'send-back': ['send-back'],
  'small fix': ['fix'],
  ticket: ['ticket rewrite', 'ticket size', 'ticket milestone'],
  'milestone close': ['milestone close'],
} as const;
const columns = Object.keys(COLUMNS) as (keyof typeof COLUMNS)[];
/** The columns of the commands on GitHub alone, which run on no batch: their cells are the table's own. */
type OfGitHub =
  'group' | 'file' | 'label' | 'close' | 'send-back' | 'small fix' | 'ticket' | 'milestone close';
const OF_GITHUB: ReadonlySet<string> = new Set<OfGitHub>([
  'group',
  'file',
  'label',
  'close',
  'send-back',
  'small fix',
  'ticket',
  'milestone close',
]);
/**
 * The columns with a cell to run on the batch here. A nip is typed on an issue with no batch and
 * reads GitHub, which barkeeper-nipper.test.ts runs; concurrency names no batch and no order, so
 * one test of its own runs it after every row.
 */
type Column = Exclude<keyof typeof COLUMNS, 'nip' | 'concurrency' | OfGitHub>;
const ofBatch = columns.filter(
  (column): column is Column =>
    column !== 'nip' && column !== 'concurrency' && !OF_GITHUB.has(column),
);
/** The rows that refuse a nip: what stands against every new order, or names the issue. */
const HOLDS_NIP: ReadonlySet<string> = new Set(['paused', 'wound down', 'ranked']);

type Stop = (store: EventStore) => void;

interface Row {
  /** The columns the row refuses; every other one it accepts. */
  refused: readonly Column[];
  /** What a refusal says stands. */
  says: RegExp;
  /** Takes the decision, by the person `bea` where the Barkeeper could take it too. */
  decide: (store: EventStore, who?: Who) => void;
  /** Whether the Barkeeper can take this decision itself. */
  own?: true;
  /** The step of the past and back cells; default brew. */
  step?: string;
  /** A step before the one decided at, which a rewind may not go back to either. */
  earlier?: string;
  /** The step an answer that only ignores findings moves past, where not `step`. */
  ignoredAt?: string;
  /** The log it starts from, where not the plain one. */
  log?: () => Event[];
  /** Cells whose stop or command differ from the column's. */
  cells?: Partial<Record<Column, { stop?: Stop | null; args?: string[] }>>;
}

// The stops of a finding marked fix and of a lauter: the plan written before the decision, and the
// review of the one written after it.
const reviewedAgain =
  (stepId: string): Stop =>
  (store) => {
    const attempt = 1 + eventsOf(store).filter((e) => isScheduled(e, stepId)).length;
    append(store, [
      eventBuilders['step.scheduled']({ batchId: 'b1', stepId, attempt, deadlineAt: at }),
      eventBuilders['step.started']({ batchId: 'b1', stepId, attempt, at }),
      eventBuilders['step.finished']({
        batchId: 'b1',
        stepId,
        attempt,
        at,
        outcome: { kind: 'succeeded', output: null },
      }),
    ]);
    review(store, stepId, attempt);
  };
const isScheduled = (event: Event, stepId: string): boolean =>
  event.type === 'step.scheduled' && event.batchId === 'b1' && event.stepId === stepId;

/** A stop of the batch that no decision of its own takes away: a gate written again. */
const gateAgain = reviewedAgain('gate');

const ROWS: Readonly<Record<string, Row>> = {
  'recipe chosen': {
    refused: ['end', 'recipe'],
    says: /recipe/i,
    decide: decisions.recipeChosen,
    own: true,
  },
  'question answered': {
    refused: ['end', 'recipe', 'back', 'past', 'same answer'],
    says: /answer/i,
    decide: decisions.questionAnswered,
    own: true,
    earlier: 'plan',
  },
  'finding marked fix': {
    refused: ['end', 'recipe', 'back', 'past', 'ignore', 'approve', 'retry'],
    says: /fix/i,
    decide: decisions.markedFix,
    own: true,
    step: 'taste',
    // Not plan, the step the fix went back to.
    earlier: 'brew',
    cells: {
      approve: { stop: (store) => review(store, 'plan') },
      retry: { stop: reviewedAgain('plan') },
    },
  },
  'finding ignored': {
    refused: ['end', 'recipe', 'back', 'past', 'fix', 'ignore'],
    says: /ignor/i,
    decide: decisions.ignored,
    own: true,
    step: 'taste',
    earlier: 'brew',
  },
  'plan, scope or gate approved': {
    refused: ['end', 'recipe', 'back'],
    says: /approv/i,
    decide: decisions.approved,
    own: true,
    step: 'gate',
    earlier: 'plan',
    cells: {
      past: { stop: (store) => fail(store, 'brew') },
      approve: { stop: gateAgain },
    },
  },
  retried: {
    refused: ['end', 'recipe', 'back', 'past', 'approve'],
    says: /retr/i,
    decide: decisions.retried,
    own: true,
    earlier: 'plan',
  },
  skipped: {
    refused: ['end', 'recipe', 'back'],
    says: /skip/i,
    decide: decisions.skipped,
    own: true,
    earlier: 'plan',
  },
  rewound: {
    refused: ['end', 'recipe', 'back', 'past', 'approve'],
    says: /rew(ind|ound)/i,
    decide: decisions.rewound,
    own: true,
    earlier: 'plan',
  },
  'plan corrected with lauter': {
    refused: ['end', 'recipe', 'back', 'past', 'approve', 'retry'],
    says: /lauter|correct/i,
    decide: (store) => decisions.lautered(store),
    step: 'plan',
    ignoredAt: 'lauter',
    cells: {
      past: { stop: (store) => fail(store, 'lauter') },
      approve: { stop: (store) => review(store, 'plan') },
      retry: { stop: reviewedAgain('lauter') },
    },
  },
  'continued at a changed issue': {
    refused: ['end'],
    says: /continu/i,
    decide: (store) => decisions.continuedChanged(store),
  },
  'continued or kept at a sanitize stop': {
    refused: ['end'],
    says: /continu|sanitize/i,
    decide: (store) => decisions.continuedSanitize(store),
  },
  'refused push allowed': {
    refused: ['end', 'recipe', 'back', 'past'],
    says: /allow/i,
    decide: (store) => decisions.allowedPush(store),
    earlier: 'plan',
  },
  'held proof continued': {
    refused: ['end', 'recipe', 'back', 'past', 'proof skip'],
    says: /proof|continu/i,
    decide: (store) => decisions.continuedProof(store),
    step: 'prove',
    cells: { back: { args: rewindTo('crop') } },
  },
  stopped: {
    refused: ['end', 'recipe', 'past', 'ignore', 'back', 'retry'],
    says: /stop/i,
    decide: (store) => decisions.stopped(store),
    earlier: 'plan',
    // The stop the person made is the one the batch waits at.
    cells: {
      end: { stop: null },
      recipe: { stop: null },
      past: { stop: null },
      back: { stop: null },
      retry: { stop: null },
      pause: { stop: null },
    },
  },
  paused: {
    refused: ['end', 'pause', 'continue'],
    says: /paus/i,
    decide: decisions.paused,
    own: true,
  },
  continued: {
    refused: ['end', 'pause'],
    says: /continu|paus/i,
    decide: decisions.continued,
    own: true,
  },
  'continued with --all': {
    refused: ['end', 'pause'],
    says: /continu|paus/i,
    decide: decisions.continuedAll,
    own: true,
  },
  ranked: {
    refused: ['end', 'pause'],
    says: /rank/i,
    decide: (store) => decisions.ranked(store),
  },
  'ordered by hand': {
    refused: ['end'],
    says: /order/i,
    decide: () => {},
    log: () => history({ ordered: PERSON }),
  },
  'taken over': {
    refused: ['end'],
    says: /took|taken|takeover|over/i,
    decide: (store) => decisions.takenOver(store),
  },
  'sub-order merged or dropped': {
    refused: ['end'],
    says: /drop|sub-order/i,
    decide: (store) => decisions.dropped(store),
  },
  'review that asks for changes': {
    refused: ['end', 'recipe', 'past', 'ignore', 'back'],
    says: /review/i,
    decide: (store) => reviewsRead(store),
    step: 'open',
    cells: {
      past: { stop: (store) => fail(store, 'brew') },
      back: { stop: reviewStop, args: rewindTo('brew') },
    },
  },
  // Refused only on a batch with no step yet; here the batch has started.
  'wound down': {
    refused: [],
    says: /wind|wound/i,
    decide: (store) => decisions.windDown(store),
  },
};

/** The stop each column's command answers, and the command. */
const cell = (row: Row, column: Column): { stop: Stop | null; args: string[] } => {
  const step = row.step ?? 'brew';
  const failed: Stop = (store) => fail(store, 'brew');
  const barkeeperPause: Stop = (store) => {
    failed(store);
    append(store, [
      eventBuilders['order.paused']({ order: { issue: 100 }, by: 'ada', via: 'barkeeper' }),
    ]);
  };
  const usual: Record<Column, { stop: Stop; args: string[] }> = {
    end: { stop: failed, args: ['cancel', '100'] },
    recipe: { stop: failed, args: ['recipe', '100', 'nip', 'smaller'] },
    past: { stop: (store) => fail(store, step), args: ['skip', '100'] },
    back: { stop: (store) => fail(store, 'tidy'), args: rewindTo(step) },
    retry: { stop: failed, args: ['retry', '100'] },
    approve: { stop: (store) => review(store, 'gate'), args: ['approve', '100'] },
    'same answer': { stop: (store) => asks(store, 'brew'), args: ['answer', '100', 'sqlite'] },
    fix: { stop: (store) => findings(store), args: ['answer', '100', 'fix', '1,2'] },
    ignore: { stop: (store) => findings(store), args: ['answer', '100', 'ignore', '1,2'] },
    pause: { stop: failed, args: ['pause', '100'] },
    // A pause of the Barkeeper's own, but where a person's stands.
    continue: { stop: barkeeperPause, args: ['continue', '100'] },
    'proof skip': { stop: (store) => heldProof(store), args: ['answer', '100', 'skip'] },
  };
  const own = row.cells?.[column];
  return {
    stop: own?.stop === undefined ? usual[column].stop : own.stop,
    args: own?.args ?? usual[column].args,
  };
};

/** The store at the cell's stop, after the row's decision. */
const atStop = (row: Row, stop: Stop | null): EventStore => {
  const store = storeOf(row.log?.() ?? history());
  row.decide(store);
  stop?.(store);
  return store;
};

/** The command of the row's first refused column, for showing that its decision still stands. */
const stillStands = async (row: Row, store: EventStore): Promise<void> => {
  const [first] = row.refused;
  if (first === undefined) return;
  const { stop, args } = cell(row, first);
  stop?.(store);
  await refuses(store, args, row.says);
};

describe('the table of what stands', () => {
  it('has each row with its refused and accepted cells, one table', () => {
    const table = standingTable();
    assert.deepEqual(table.columns, COLUMNS);
    const found = new Map(table.rows.map((row) => [row.decision, row]));
    assert.equal(found.size, table.rows.length, 'a row is there twice');
    for (const { decision, cells } of table.rows) {
      assert.deepEqual(Object.keys(cells).sort(), [...columns].sort(), decision);
      // Whether another row refuses a nip is the table's own: an issue with a batch gets none.
      const pinned = columns.filter(
        (column) => !OF_GITHUB.has(column) && (column !== 'nip' || HOLDS_NIP.has(decision)),
      );
      const refused = pinned.filter((column) => 'refused' in (cells[column] ?? {}));
      const expected: string[] = [
        ...(decision === 'wound down' ? ['recipe'] : (ROWS[decision]?.refused ?? [])),
        ...(HOLDS_NIP.has(decision) ? ['nip'] : []),
      ];
      assert.deepEqual(
        refused,
        pinned.filter((column) => expected.includes(column)),
        decision,
      );
      for (const [column, standing] of Object.entries(cells)) {
        const text = 'refused' in standing ? standing.refused : standing.accepted;
        assert.match(text, /\S/, `${decision}, ${column}`);
      }
    }
    for (const decision of Object.keys(ROWS)) assert.ok(found.has(decision), `no row ${decision}`);
    // The cells of the commands on an issue or a pull request that a command's test runs.
    const refuses = (column: OfGitHub, decision: string): boolean =>
      'refused' in (found.get(decision)?.cells[column] ?? {});
    for (const column of ['group', 'close'] as const) {
      for (const decision of ['ordered by hand', 'ranked']) {
        assert.ok(refuses(column, decision), `${decision}, ${column}`);
      }
    }
    for (const decision of ['stopped', 'taken over']) {
      assert.ok(refuses('send-back', decision), `${decision}, send-back`);
      assert.ok(refuses('small fix', decision), `${decision}, small fix`);
    }
    for (const decision of ['paused', 'review that asks for changes']) {
      assert.ok(!refuses('send-back', decision), `${decision}, send-back`);
    }
  });

  it('has a column for each command and answer word of the Barkeeper', () => {
    const moves = Object.values(standingTable().columns).flat();
    for (const { name } of commands.filter((each) => barkeeperClass(each.name) === 'kind')) {
      assert.ok(
        moves.some((move) => move === name || move.startsWith(`${name} `)),
        `no column for ${name}`,
      );
    }
    // Every word of every form of `answer`: the listed ones, and those of each kind of stop.
    const forms = [
      ...Object.values(answerForms).flatMap((form) => (typeof form === 'function' ? [] : form)),
      ...StuckReason.options.flatMap((option) =>
        answerFormsOf({
          kind: option.shape.kind.value,
          questions: [],
          // A broken file with another version, so the stop of broken files offers every word.
          files: [{ path: '.foedrum/lenses/a.md', problem: 'no heading', instead: 'default' }],
          more: 0,
        } as unknown as StuckReason),
      ),
    ];
    const words = new Set(
      forms.flatMap((form) => form.split(' ')).filter((word) => /^[a-z]+$/.test(word)),
    );
    // The words no column covers. The engineer alone types continue, keep, allow, replace and none
    // (which answers a list of proposals); brew and post are in no column; all stands for numbers.
    const without = ['continue', 'keep', 'allow', 'replace', 'none', 'brew', 'post', 'all'];
    for (const word of ['stop', 'close', 'skip', 'fix', 'ignore', 'again', 'replace']) {
      assert.ok(words.has(word), `the forms of answer lack ${word}`);
    }
    for (const word of [...words].filter((each) => !without.includes(each))) {
      assert.ok(moves.includes(`answer ${word}`), `no column for answer ${word}`);
    }
  });

  it('has a row for each event that names who decided', () => {
    type Variant = {
      options?: readonly Variant[];
      shape: { by?: unknown; type: { value: string } };
    };
    const variants = (schema: Variant): Variant[] => schema.options?.flatMap(variants) ?? [schema];
    const naming = new Set(
      variants(Event as unknown as Variant)
        .filter((variant) => 'by' in variant.shape)
        .map((variant) => variant.shape.type.value),
    );
    // A person's stop and a review name who inside their event.
    naming.add('batch.stuck');
    naming.add('pull_request.reviews_read');
    assert.ok(naming.has('batch.ordered') && naming.has('batch.recipe_chosen'));
    const covered = new Set(standingTable().rows.flatMap((row) => row.events));
    assert.deepEqual(
      [...naming].filter((type) => !covered.has(type)),
      [],
    );
  });
});

describe("what a person's decision refuses the Barkeeper, cell by cell", () => {
  for (const [name, row] of Object.entries(ROWS)) {
    if (row.refused.length > 0) {
      it(`refuses after "${name}" each cell of its row, saying who decided and what`, async () => {
        for (const column of row.refused) {
          const { stop, args } = cell(row, column);
          // Where a person's pause stands, a continue would lift that one: no other is added.
          const held = name === 'paused' && column === 'continue' ? null : stop;
          await refuses(atStop(row, held), args, row.says);
          if (column === 'back' && row.earlier !== undefined) {
            await refuses(atStop(row, stop), rewindTo(row.earlier), row.says);
          }
          // Ignoring every finding moves past the step as a skip does. A row that refuses any
          // ignore has its own cell for it.
          if (column === 'past' && !row.refused.includes('ignore')) {
            const step = row.ignoredAt ?? row.step ?? 'brew';
            const ignoring = atStop(row, (store) => findings(store, step));
            await refuses(ignoring, ['answer', '100', 'ignore', '1,2'], row.says);
          }
        }
      });
    }

    it(`accepts after "${name}" what its row does not name, and keeps the decision`, async () => {
      for (const column of ofBatch.filter((each) => !row.refused.includes(each))) {
        const { stop, args } = cell(row, column);
        const store = atStop(row, stop);
        await accepts(store, args);
        await stillStands(row, store);
      }
    });
  }

  for (const [name, row] of Object.entries(ROWS).filter(([, each]) => each.own)) {
    it(`accepts after the Barkeeper's own "${name}" what a person's refuses, until a person decides after it`, async () => {
      const barkeeperDecided = (): EventStore => {
        const store = storeOf();
        row.decide(store, ASSISTANT);
        return store;
      };
      for (const column of row.refused) {
        const { stop, args } = cell(row, column);
        // Where the pause stands, a continue lifts that one: no other is added.
        const held = name === 'paused' && column === 'continue' ? null : stop;
        const own = barkeeperDecided();
        held?.(own);
        await accepts(own, args);
        const after = barkeeperDecided();
        row.decide(after, PERSON);
        held?.(after);
        await refuses(after, args, row.says);
      }
    });

    it(`leaves a person every command after the Barkeeper's "${name}": regression test`, async () => {
      for (const args of [
        ['retry', '100'],
        ['skip', '100'],
        rewindTo('plan'),
        ['recipe', '100', 'nip', 'smaller'],
        ['cancel', '100'],
        ['pause', '--all'],
      ]) {
        const store = storeOf();
        row.decide(store, ASSISTANT);
        fail(store, 'brew');
        const result = await runCli(
          args,
          storeCliContext(store, recipes, { user: () => 'bea', resolveRewindCommits }),
        );
        assert.equal(result.exitCode, 0, `${args.join(' ')}: ${result.stderr}`);
      }
    });
  }

  it('accepts the Barkeeper’s concurrency after every decision of a person, which it undoes none of', async () => {
    const file = config({ concurrency: 2 });
    for (const row of Object.values(ROWS)) {
      const store = atStop(row, null);
      append(store, [rightGrantedEvent({ kind: 'settings' })]);
      let written = 0;
      const configFile = { read: () => file, write: (): void => void written++ };
      await accepts(store, ['concurrency', '3'], { configFile });
      assert.equal(written, 1);
      await stillStands(row, store);
    }
  });

  it('accepts after what Foedrum signed itself: it counts as no person', async () => {
    for (const args of [
      ['cancel', '100'],
      ['pause', '100'],
    ]) {
      const store = storeOf();
      append(store, [
        eventBuilders['order.ranked']({ order: { issue: 100 }, by: 'foedrum', via: 'terminal' }),
      ]);
      fail(store, 'brew');
      await accepts(store, args);
    }
  });

  it('refuses another recipe on a batch with no step yet while the Brewery winds down', async () => {
    const ordered = eventBuilders['batch.ordered']({
      batchId: 'b1',
      order: { issue: 100 },
      routeBy: at,
    });
    const noStep: Readonly<Record<string, Event[]>> = {
      Ordered: [ordered],
      Conditioning: [ordered, eventBuilders['batch.waiting']({ batchId: 'b1' })],
      'Stuck at routing': [
        ordered,
        eventBuilders['batch.stuck']({
          batchId: 'b1',
          reason: { kind: 'routing', deadlineAt: at },
          options: ['retry', 'recipe', 'cancel'],
          at,
        }),
      ],
    };
    const unlabelled = { orderLabels: async () => [] };
    for (const events of Object.values(noStep)) {
      const store = storeOf(events);
      decisions.windDown(store);
      await refuses(store, ['recipe', '100', 'nip', 'smaller'], /wind|wound/i, unlabelled);
      await accepts(store, ['cancel', '100'], unlabelled);
    }
  });

  it('accepts another recipe on a batch that has run one step while the Brewery winds down', async () => {
    const store = storeOf([
      eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100 }, routeBy: at }),
      recipeChosenBy.router({ batchId: 'b1', recipe: 'all' }),
    ]);
    fail(store, 'brew');
    decisions.windDown(store);
    await accepts(store, ['recipe', '100', 'nip', 'smaller'], { orderLabels: async () => [] });
  });

  it('accepts another recipe once the wind-down has ended', async () => {
    const store = storeOf([
      eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100 }, routeBy: at }),
    ]);
    decisions.windDown(store);
    append(store, [eventBuilders['wind_down.ended']()]);
    await accepts(store, ['recipe', '100', 'nip', 'smaller'], { orderLabels: async () => [] });
  });

  it('refuses end after a sanitize stop a person kept', async () => {
    const store = storeOf();
    decisions.keptSanitize(store);
    fail(store, 'brew');
    await refuses(store, ['cancel', '100'], /keep|kept|sanitize/i);
  });

  it('refuses end after a sub-order recorded as merged', async () => {
    const store = storeOf();
    decisions.merged(store);
    fail(store, 'brew');
    await refuses(store, ['cancel', '100'], /merge|sub-order/i);
  });

  it('refuses end after a recipe label: a label on the issue counts as a person', async () => {
    const store = storeOf(history({ chosen: recipeChosenBy.label({ recipe: 'all' }) }));
    fail(store, 'brew');
    const count = eventsOf(store).length;
    for (const args of [
      ['cancel', '100'],
      ['recipe', '100', 'nip', 'smaller'],
    ]) {
      const result = await barkeeper(store, args);
      assert.notEqual(result.exitCode, 0, result.stdout);
      assert.match(result.stderr, /label|recipe/i);
    }
    assert.equal(eventsOf(store).length, count);
    await accepts(store, ['retry', '100']);
  });
});
