// What a command of the Barkeeper records as its own decision, the reason it must give, and how
// `foedrum decisions` lists them. Through runCli on an in-memory event store: no process starts.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { type CliContext, type CliResult, runCli } from '../../src/cli/run.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { mergeLogs, planFlush } from '../../src/engine/state-branch.ts';
import type { Event } from '../../src/schemas/events.ts';
import { append, BARKEEPER, eventsOf, REASON, schemaTakes } from '../helpers/barkeeper.ts';
import {
  asks,
  at,
  attemptEvents,
  fail,
  findings,
  history,
  lineInClone,
  PLAN_TIP,
  QUESTION,
  ran,
  recipes,
  resolveRewindCommits,
  review,
  rewindTo,
  START,
  stick,
  storeOf,
} from '../helpers/barkeeper-stands.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { barkeeperDecidedEvent, eventBuilders, recipeChosenBy } from '../helpers/events.ts';

const context = (store: EventStore, overrides: Partial<CliContext> = {}): CliContext =>
  storeCliContext(store, recipes, {
    resolveRewindCommits,
    firstParentLine: lineInClone,
    ...overrides,
  });

/** `foedrum <args>` from the Barkeeper, as typed. */
const typed = (store: EventStore, args: readonly string[]): Promise<CliResult> =>
  runCli([...args], context(store, { surface: BARKEEPER }));

/** `foedrum <args> --reason <reason>` from the Barkeeper, which is accepted. */
const decides = async (
  store: EventStore,
  args: readonly string[],
  reason = REASON,
): Promise<void> => {
  const result = await typed(store, [...args, '--reason', reason]);
  assert.equal(result.exitCode, 0, `${args.join(' ')}: ${result.stderr}`);
};

/** The decisions of the Barkeeper in `store`, as recorded. */
const decided = (store: EventStore): unknown[] =>
  eventsOf(store).filter((event) => (event.type as string) === 'barkeeper.decided');

/** A record of `ada`'s Barkeeper about issue 100, with `more` of what it was. */
const record = (more: Record<string, unknown>) =>
  barkeeperDecidedEvent({
    order: { issue: 100 },
    answer: [],
    reason: REASON,
    by: 'ada',
    via: 'barkeeper',
    at,
    ...more,
  });

const atStop = (stepId: string) => ({ stop: 'attempts_exhausted', stepId });

/** A batch Stuck at brew once its attempts are used up. */
const failed = (): EventStore => {
  const store = storeOf();
  fail(store, 'brew');
  return store;
};
const asking = (): EventStore => {
  const store = storeOf();
  asks(store, 'brew');
  return store;
};

/** `foedrum decisions`, which exits 0. */
const list = async (store: EventStore, overrides: Partial<CliContext> = {}): Promise<string> => {
  const result = await runCli(['decisions'], context(store, overrides));
  assert.equal(result.exitCode, 0, result.stderr);
  return result.stdout;
};

/** The one line of `out` that holds `text`. */
const lineWith = (out: string, text: string): string => {
  const lines = out.split('\n').filter((line) => line.includes(text));
  assert.equal(lines.length, 1, `one line with ${text} in:\n${out}`);
  return lines[0] ?? '';
};

describe('a decision of the Barkeeper', () => {
  it('is recorded as its own, with its reason', async () => {
    const store = asking();
    await decides(store, ['answer', '100', 'redis']);
    assert.deepEqual(decided(store), [
      record({
        kind: 'questions',
        command: 'answer',
        asked: { questions: [QUESTION] },
        suggested: { answers: ['sqlite'] },
        answer: ['redis'],
      }),
    ]);
  });

  it('suggests each question’s recommended option when several are asked', async () => {
    const store = storeOf();
    const questions = [
      { q: QUESTION, options: ['sqlite', 'redis'], recommended: 'redis', whyBlocking: 'why' },
      { q: 'Which queue?', options: ['one', 'two'], recommended: 'two', whyBlocking: 'why' },
    ];
    ran(store, 'brew', { kind: 'needs_input', questions });
    stick(store, { kind: 'needs_input', stepId: 'brew', questions });
    await decides(store, ['answer', '100', 'redis', 'one']);
    assert.deepEqual(decided(store), [
      record({
        kind: 'questions',
        command: 'answer',
        asked: { questions: [QUESTION, 'Which queue?'] },
        suggested: { answers: ['redis', 'two'] },
        answer: ['redis', 'one'],
      }),
    ]);
  });

  it('holds the kind of the stop and its step where no question is asked, and no suggestion', async () => {
    const store = failed();
    await decides(store, ['retry', '100']);
    assert.deepEqual(decided(store), [
      record({ kind: 'retry', command: 'retry', asked: atStop('brew') }),
    ]);
    const line = lineWith(await list(store), REASON);
    assert.match(line, /attempts[ _]exhausted/);
    assert.match(line, /\bbrew\b/);
  });

  it('of findings answered holds which were marked fix and which ignored', async () => {
    const store = storeOf();
    findings(store);
    await decides(store, ['answer', '100', 'fix', '2', 'ignore', '1']);
    assert.deepEqual(decided(store), [
      record({
        kind: 'findings',
        command: 'answer',
        asked: { stop: 'blocked', stepId: 'taste' },
        answer: ['fix 2', 'ignore 1'],
      }),
    ]);
  });

  it('of findings all marked one way holds no entry for the other', async () => {
    const store = storeOf();
    findings(store);
    await decides(store, ['answer', '100', 'fix', 'all']);
    assert.deepEqual(decided(store), [
      record({
        kind: 'findings',
        command: 'answer',
        asked: { stop: 'blocked', stepId: 'taste' },
        answer: ['fix 1,2'],
      }),
    ]);
  });

  it('of an approve or a skip holds the stop it answered', async () => {
    const approved = storeOf();
    review(approved, 'gate');
    await decides(approved, ['approve', '100']);
    assert.deepEqual(decided(approved), [
      record({ kind: 'gate', command: 'approve', asked: { stop: 'plan_review', stepId: 'gate' } }),
    ]);
    const skipped = failed();
    await decides(skipped, ['skip', '100']);
    assert.deepEqual(decided(skipped), [
      record({ kind: 'skip', command: 'skip', asked: atStop('brew') }),
    ]);
  });

  it('holds the recipe chosen and the step rewound to as the answer', async () => {
    const chosen = failed();
    await decides(chosen, ['recipe', '100', 'nip', 'smaller']);
    assert.deepEqual(decided(chosen), [
      record({ kind: 'recipe', command: 'recipe', asked: atStop('brew'), answer: ['nip'] }),
    ]);
    const rewound = failed();
    await decides(rewound, rewindTo('plan'));
    assert.deepEqual(decided(rewound), [
      record({ kind: 'rewind', command: 'rewind', asked: atStop('brew'), answer: ['plan'] }),
    ]);
  });

  it('of a pause or continue has no question and no stop, and of the whole Brewery names all', async () => {
    const store = failed();
    await decides(store, ['pause', '100']);
    await decides(store, ['continue', '100']);
    await decides(store, ['pause', '--all']);
    await decides(store, ['continue', '--all']);
    assert.deepEqual(decided(store), [
      record({ kind: 'pause', command: 'pause' }),
      record({ kind: 'pause', command: 'continue' }),
      record({ kind: 'pause', command: 'pause', order: 'all' }),
      record({ kind: 'pause', command: 'continue', order: 'all' }),
    ]);
  });
});

/** Each command of the Barkeeper that changes something, on a batch that takes it. */
const changing: readonly (readonly [() => EventStore, readonly string[]])[] = [
  [asking, ['answer', '100', 'sqlite']],
  [
    () => {
      const store = storeOf();
      review(store, 'gate');
      return store;
    },
    ['approve', '100'],
  ],
  [failed, ['cancel', '100']],
  [
    () => {
      const store = storeOf();
      append(store, [
        eventBuilders['order.paused']({ order: { issue: 100 }, by: 'ada', via: 'barkeeper' }),
      ]);
      return store;
    },
    ['continue', '100'],
  ],
  [failed, ['pause', '100']],
  [failed, ['recipe', '100', 'nip', 'smaller']],
  [failed, ['retry', '100']],
  [failed, rewindTo('plan')],
  [failed, ['skip', '100']],
];

describe('the reason of a command of the Barkeeper', () => {
  it('is needed by every command that changes something, which records nothing without', async () => {
    for (const [setup, args] of changing) {
      for (const reason of [[], ['--reason', '  ']]) {
        const store = setup();
        const count = eventsOf(store).length;
        const result = await typed(store, [...args, ...reason]);
        assert.notEqual(result.exitCode, 0, `${args.join(' ')}: ${result.stdout}`);
        assert.match(result.stderr, /--reason/, args.join(' '));
        assert.equal(eventsOf(store).length, count, args.join(' '));
      }
    }
  });

  it('is asked before the right, so nothing is recorded without either', async () => {
    const store = openSqliteEventStore(':memory:');
    append(store, history());
    fail(store, 'brew');
    const count = eventsOf(store).length;
    const result = await typed(store, ['retry', '100']);
    assert.match(result.stderr, /--reason/);
    assert.equal(eventsOf(store).length, count);
  });

  it('is an unknown option from the terminal and the plugin: regression test', async () => {
    for (const [, args] of changing) {
      for (const via of [[], ['--via', 'plugin']]) {
        const result = await runCli([...args, '--reason', REASON, ...via], context(storeOf()));
        assert.notEqual(result.exitCode, 0, args.join(' '));
        assert.match(result.stderr, /unknown option "--reason"/, args.join(' '));
      }
    }
  });
});

// Built at run time: written out, it would be refused by the commit secret scan.
const shaped = ['ghp', 'a1B2'.repeat(9)].join('_');

describe('a secret-shaped word typed to the Barkeeper', () => {
  const reason = ['--reason', REASON];
  const places: readonly (readonly [string, () => EventStore, readonly string[]])[] = [
    ['an answer', asking, ['answer', '100', shaped, ...reason]],
    ['--reason', failed, ['retry', '100', '--reason', `use ${shaped}`]],
    ['--note', asking, ['answer', '100', 'sqlite', '--note', shaped, ...reason]],
    ['the reason of a recipe', failed, ['recipe', '100', 'nip', shaped, ...reason]],
    ['the issue', failed, ['cancel', shaped, ...reason]],
    ['--why', failed, ['pause', '100', '--why', shaped, ...reason]],
    ['an unknown option', failed, ['retry', '100', `--${shaped}`, ...reason]],
    ['the value of an unknown option', failed, ['retry', '100', `--x=${shaped}`, ...reason]],
    ['a command that only reads', failed, ['replay', shaped]],
  ];

  /** Each command is refused as one that holds a secret, `word`, which no output repeats. */
  const refusedUnrepeated = async (word: string, typedAt: typeof places): Promise<void> => {
    for (const [place, setup, args] of typedAt) {
      const store = setup();
      const count = eventsOf(store).length;
      const result = await typed(store, args);
      assert.notEqual(result.exitCode, 0, place);
      assert.ok(!`${result.stdout}${result.stderr}`.includes(word), `${place} repeats it`);
      assert.match(result.stderr, /secret/i, place);
      assert.equal(eventsOf(store).length, count, place);
    }
  };

  it('refuses the command without repeating it, wherever it stands', async () => {
    await refusedUnrepeated(shaped, places);
  });

  it('is a long hex string too, where a rewind takes it as no commit', async () => {
    // The shape of a commit hash, built at run time as the token above is.
    const hexed = 'c0de'.repeat(10);
    await refusedUnrepeated(hexed, [
      ['an answer', asking, ['answer', '100', hexed, ...reason]],
      ['--reason', failed, ['retry', '100', '--reason', hexed]],
      ['--reason= of another command', failed, ['retry', '100', `--reason=${hexed}`]],
      ['--note of a rewind', failed, [...rewindTo('plan'), '--note', hexed, ...reason]],
      ['--reason of a rewind', failed, [...rewindTo('plan'), '--reason', hexed]],
      // None of these words is a commit of the rewind, though each ends as one does.
      ['--note= of a rewind', failed, [...rewindTo('plan'), `--note=${hexed}`, ...reason]],
      ['--reason= of a rewind', failed, [...rewindTo('plan'), `--reason=${hexed}`]],
      ['a note with =', failed, [...rewindTo('plan'), '--note', `see=${hexed}`, ...reason]],
    ]);
  });

  it('is not seen in the commit hash of a rewind', async () => {
    await decides(failed(), rewindTo('plan', PLAN_TIP));
  });

  it('is taken from a person at the terminal: regression test', async () => {
    const result = await runCli(['answer', '100', shaped], context(asking()));
    assert.equal(result.exitCode, 0, result.stderr);
  });
});

/**
 * A batch Stuck at brew after `b0` stopped there too, and got past it by `resolved`: then Foedrum
 * recommends that command.
 */
const recommended = (resolved: 'retry' | 'rewind'): EventStore => {
  const before = { batchId: 'b0', by: 'ada', via: 'terminal' } as const;
  const after = resolved === 'retry' ? 'brew' : 'plan';
  const store = storeOf([
    eventBuilders['batch.ordered']({ batchId: 'b0', order: { issue: 99 }, routeBy: at }),
    recipeChosenBy.router({ batchId: 'b0', recipe: 'all' }),
    ...attemptEvents(
      'brew',
      1,
      { kind: 'failed', retryable: true, reason: 'the check failed' },
      {},
      'b0',
    ),
    eventBuilders['batch.stuck']({
      batchId: 'b0',
      reason: {
        kind: 'attempts_exhausted',
        stepId: 'brew',
        attempts: 2,
        lastReason: 'the check failed',
      },
      options: ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
      at,
    }),
    resolved === 'retry'
      ? eventBuilders['batch.resumed']({ ...before, action: 'retry' })
      : eventBuilders['batch.rewound']({ ...before, toStepId: 'plan', shas: {} }),
    ...attemptEvents(after, resolved === 'retry' ? 2 : 1, undefined, {}, 'b0'),
    ...history(),
  ]);
  fail(store, 'brew');
  return store;
};

/** Holds what `foedrum stuck` recommends, so a test of the record cannot pass for want of it. */
const recommends = async (store: EventStore, command: RegExp): Promise<void> => {
  const result = await runCli(['stuck'], context(store));
  assert.match(result.stdout, command);
};

describe('the suggestion at a stop with no question', () => {
  it('is the retry Foedrum recommends', async () => {
    const store = recommended('retry');
    await recommends(store, /Foedrum recommends foedrum retry 100/);
    await decides(store, ['cancel', '100']);
    assert.deepEqual(decided(store), [
      record({
        kind: 'cancel',
        command: 'cancel',
        asked: atStop('brew'),
        suggested: { command: 'retry' },
      }),
    ]);
  });

  it('is the rewind Foedrum recommends, with its step', async () => {
    const store = recommended('rewind');
    await recommends(store, /Foedrum recommends foedrum rewind 100 plan/);
    await decides(store, ['retry', '100']);
    assert.deepEqual(decided(store), [
      record({
        kind: 'retry',
        command: 'retry',
        asked: atStop('brew'),
        suggested: { command: 'rewind', toStepId: 'plan' },
      }),
    ]);
  });

  it('is none when Foedrum does not recommend the retry that worked before', async () => {
    const store = recommended('retry');
    fail(store, 'brew');
    await recommends(store, /does not recommend foedrum retry 100/);
    await decides(store, ['cancel', '100']);
    assert.deepEqual(decided(store), [
      record({ kind: 'cancel', command: 'cancel', asked: atStop('brew') }),
    ]);
  });
});

describe('decisions of the Barkeeper that differ from the suggestion', () => {
  const MARK = /\bdiffers\b/i;
  const lineAfter = async (store: EventStore, args: readonly string[]): Promise<string> => {
    await decides(store, args);
    return lineWith(await list(store), REASON);
  };

  it('are marked, and one that agrees or had no suggestion is not', async () => {
    assert.match(await lineAfter(asking(), ['answer', '100', 'redis']), MARK);
    assert.match(await lineAfter(asking(), ['cancel', '100']), MARK);
    assert.doesNotMatch(await lineAfter(asking(), ['answer', '100', 'sqlite']), MARK);
    assert.doesNotMatch(await lineAfter(failed(), ['retry', '100']), MARK);
    assert.match(await lineAfter(recommended('retry'), ['cancel', '100']), MARK);
    assert.doesNotMatch(await lineAfter(recommended('retry'), ['retry', '100']), MARK);
  });

  it('is told of a rewind by its step alone, whatever commits and note it takes', async () => {
    const noted = [...rewindTo('plan', START), '--note', 'start over'];
    assert.doesNotMatch(await lineAfter(recommended('rewind'), rewindTo('plan')), MARK);
    assert.doesNotMatch(await lineAfter(recommended('rewind'), noted), MARK);
    assert.match(await lineAfter(recommended('rewind'), rewindTo('brew')), MARK);
  });
});

/** A store that holds `events`, decisions among them, with no schema check before they are taken. */
const holding = (events: readonly Event[]): EventStore => {
  const store = openSqliteEventStore(':memory:');
  append(store, events);
  return store;
};

const decisionOn = (day: string, more: Record<string, unknown> = {}): Event =>
  barkeeperDecidedEvent({
    command: 'answer',
    kind: 'questions',
    asked: { questions: [`${QUESTION} (${day})`] },
    suggested: { answers: ['sqlite'] },
    answer: ['redis'],
    reason: `the cache of the ${day}th is shared`,
    at: `2026-10-${day}T12:00:00.000Z`,
    ...more,
  });

describe('foedrum decisions', () => {
  it('lists newest first: when, the order, what was asked and suggested, the answer and why', async () => {
    const out = await list(holding([decisionOn('15'), decisionOn('14'), decisionOn('16')]));
    const places = ['16', '15', '14'].map((day) => out.indexOf(`2026-10-${day}`));
    assert.ok(places[0] !== -1, out);
    assert.deepEqual(
      places,
      [...places].sort((a, b) => a - b),
    );
    const line = lineWith(out, '2026-10-16');
    for (const part of ['#100', `${QUESTION} (16)`, 'sqlite', 'redis', 'the 16th is shared']) {
      assert.ok(line.includes(part), `${part} in ${line}`);
    }
  });

  it('names all for a decision about the whole Brewery', async () => {
    const store = holding([
      barkeeperDecidedEvent({ kind: 'pause', command: 'pause', order: 'all' }),
    ]);
    assert.match(lineWith(await list(store), REASON), /\ball\b/i);
  });

  it('keeps model text of each decision on its one line, with no terminal codes', async () => {
    const store = holding([
      barkeeperDecidedEvent({
        kind: 'questions',
        command: 'answer',
        asked: { questions: ['one question\nsecond line'] },
        answer: ['an answer\r\nof two'],
        reason: 'because\nof \u001b[2Jthis',
      }),
    ]);
    const out = await list(store);
    const line = lineWith(out, 'one question');
    for (const part of ['second line', 'an answer', 'of two', 'because', 'this']) {
      assert.ok(line.includes(part), `${part} in ${line}`);
    }
    assert.ok(!out.includes('\u001b'), 'a terminal code gets through');
  });

  it('prints one line and exits 0 when there are none', async () => {
    const out = await list(holding(history()));
    assert.match(out, /^[^\n]+\n$/);
  });

  it('prints one line and exits 0 on a Brewery with no store yet', async () => {
    const out = await list(openSqliteEventStore(':memory:'), { openStore: () => undefined });
    assert.match(out, /^[^\n]+\n$/);
  });

  it('still lists a decision once rack’s archive has forgotten its batch', async () => {
    const store = failed();
    await decides(store, ['cancel', '100']);
    store.forget(['b1']);
    assert.ok(lineWith(await list(store), REASON).includes('#100'));
  });

  it('lists a decision published to the state branch after a restore', async () => {
    schemaTakes([barkeeperDecidedEvent()]);
    const published = [{ id: 1, event: barkeeperDecidedEvent() }];
    const restored = openSqliteEventStore(':memory:');
    restored.restore(mergeLogs(planFlush(new Map(), published, 0)), 'c'.repeat(40));
    assert.ok(lineWith(await list(restored), 'the check is flaky').includes('#100'));
  });

  it('is read by the Barkeeper with no right and no reason', async () => {
    const store = holding([barkeeperDecidedEvent()]);
    const result = await typed(store, ['decisions']);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(result.stdout, /the check is flaky/);
  });

  it('has a plugin skill that runs it with --via plugin', async () => {
    const skill = fileURLToPath(new URL('../../plugin/skills/decisions/SKILL.md', import.meta.url));
    assert.ok(existsSync(skill), 'there is no skill plugin/skills/decisions/SKILL.md');
    assert.match(readFileSync(skill, 'utf8'), /foedrum decisions --via plugin/);
    const store = holding([barkeeperDecidedEvent()]);
    const result = await runCli(['decisions', '--via', 'plugin'], context(store));
    assert.equal(result.exitCode, 0, result.stderr);
  });
});
