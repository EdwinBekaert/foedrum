// A person's note is read line by line before a brewer gets it: a line that looks like a long
// hexadecimal string is left out, and a note past the route's limit is cut. The command that
// recorded the note says so on its own output, and records the note as typed. Through runCli with an
// in-memory event store; no process starts.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { MAX_ROUTE_INPUT_BYTES } from '../../src/brewers/attempt-plan.ts';
import { noteWarning } from '../../src/brewers/note-warning.ts';
import { type CliResult, runCli } from '../../src/cli/run.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { learningQuestion } from '../../src/engine/learning-list.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { LearningProposal } from '../../src/schemas/learning-list.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { findingsStopEvents } from '../helpers/findings-stop.ts';
import { stuckAtEvents } from '../helpers/stuck-events.ts';

// Built at run time, as a test value of 32 hexadecimal characters, the one of Brewery #262.
const hex = 'a1b2c3d4'.repeat(4);
// A commit hash in a note is no such line: the filter reads it as a commit.
const commit = 'b3c7031'.padEnd(40, '4');
const full = 'a'.repeat(40);

const keepsTheOthers = ['Use the fixture as it is', `The value was ${hex}`, 'Then run the tests'];
const onlyThat = [`The value was ${hex}`];
const otherHex = 'f0e1d2c3'.repeat(4);
const twoOfThree = [`The value was ${hex}`, 'Then run the tests', `Or ${otherHex}`];
const long = `${'€'.repeat(100_000)} the end`;

describe('noteWarning: what the brewer will not see of a note', () => {
  const warningOf = (note: string): string => {
    const warning = noteWarning(note);
    assert.ok(warning !== undefined, 'no warning for a note the filter changes');
    return warning;
  };

  it('says nothing about a note the brewer sees whole', () => {
    assert.equal(noteWarning(['Use the fixture', 'Then run the tests'].join('\n')), undefined);
  });

  it('says nothing about a line that is a commit hash, which the filter keeps', () => {
    assert.equal(noteWarning(`Reset to ${commit} first`), undefined);
  });

  it('says one line was left out as looking like a secret, and that the brewer will not see it', () => {
    const warning = warningOf(keepsTheOthers.join('\n'));
    assert.match(warning, /\b1 line\b/);
    assert.match(warning, /looks? like a secret/i);
    assert.match(warning, /will not see/i);
    assert.doesNotMatch(warning, /no note at all/i);
  });

  it('counts the lines left out, not the matches in them or the lines of the note', () => {
    const warning = warningOf(twoOfThree.join('\n'));
    assert.match(warning, /\b2 lines\b/);
    assert.doesNotMatch(warning, /\b3 lines\b/);
  });

  it('never repeats the line it leaves out', () => {
    assert.ok(!warningOf(keepsTheOthers.join('\n')).includes(hex));
  });

  it('says the brewer gets no note at all when every line is left out, and suggests rewording', () => {
    const warning = warningOf(onlyThat.join('\n'));
    assert.match(warning, /no note at all/i);
    assert.match(warning, /reword/i);
    assert.match(warning, /looks? like a secret/i);
  });

  it('says the same when several lines are all left out', () => {
    const warning = warningOf([hex, otherHex].join('\n'));
    assert.match(warning, /no note at all/i);
    assert.match(warning, /reword/i);
  });

  it('says a note that is too long was cut, and that the brewer will not see the rest', () => {
    const warning = warningOf(long);
    assert.match(warning, /too long/i);
    assert.match(warning, /cut/i);
    assert.match(warning, /will not see/i);
    assert.doesNotMatch(warning, /no note at all/i);
  });

  it('says a note one byte past the limit was cut', () => {
    const warning = warningOf('x'.repeat(MAX_ROUTE_INPUT_BYTES + 1));
    assert.match(warning, /too long/i);
    assert.match(warning, /cut/i);
  });

  it('says nothing about a note of exactly the limit in bytes, which is not cut', () => {
    assert.equal(noteWarning('x'.repeat(MAX_ROUTE_INPUT_BYTES)), undefined);
  });

  it('says both when a long note also has a line left out', () => {
    const warning = warningOf(`${hex}\n${long}`);
    assert.match(warning, /looks? like a secret/i);
    assert.match(warning, /too long/i);
  });
});

const proposal: LearningProposal = {
  id: 'poll-needs-a-deadline',
  kind: 'rule',
  ruleKind: 'semantic',
  text: 'A poll names its deadline',
  scope: 'src/engine',
  recipe: 'nip',
  target: 'brewery',
  change: 'new',
  replaces: [],
  sources: [{ batch: '908-1', step: 'taste', attempt: 1 }],
};
const recipes = fakeRecipes({
  stout: fakeRecipe({
    steps: ['implement', 'taste', 'tidy'],
    routes: { taste: { findings: 'implement' } },
    maxRounds: 1,
  }),
  pint: fakeRecipe({ steps: ['plan', 'implement'] }),
  learn: fakeRecipe({ steps: ['crop', 'act'], proposes: ['crop'], pullRequests: [] }),
});

/** A command that takes a note, the stop it runs at, and where its event keeps the note. */
interface Command {
  name: string;
  events: () => Event[];
  argv: (note: string) => string[];
}
const commands: Command[] = [
  {
    name: 'answer to questions',
    events: () =>
      stuckAtEvents('pint', {
        kind: 'needs_input',
        stepId: 'plan',
        questions: [
          { q: 'Keep it?', options: ['yes', 'no'], recommended: 'yes', whyBlocking: 'the schema' },
        ],
      }),
    argv: (note) => ['answer', '100', 'yes', '--note', note],
  },
  {
    name: 'answer to findings',
    events: () => findingsStopEvents({ batchId: '100-1' }),
    argv: (note) => ['answer', '100', 'fix', '1', 'ignore', '2', '--note', note],
  },
  {
    name: 'answer to proposals',
    events: () =>
      stuckAtEvents('learn', {
        kind: 'needs_input',
        stepId: 'crop',
        questions: [learningQuestion([proposal])],
      }),
    argv: (note) => ['answer', '100', '1', '--note', note],
  },
  {
    name: 'rewind',
    events: () => findingsStopEvents({ batchId: '100-1' }),
    argv: (note) => ['rewind', '100', 'implement', `acme/api=${full}`, '--note', note],
  },
];

for (const command of commands) {
  describe(`foedrum ${command.name} --note: the lines the brewer will not see`, () => {
    let store: EventStore;
    beforeEach(() => {
      store = openSqliteEventStore(':memory:');
      store.withTransaction((tx) => {
        for (const event of command.events()) tx.append(event);
      });
    });
    afterEach(() => store.close());

    const run = (note: string): Promise<CliResult> =>
      runCli(
        command.argv(note),
        storeCliContext(store, recipes, {
          resolveRewindCommits: async () => ({ commits: [['acme/api', full]] }),
        }),
      );
    /** The note the event of the command keeps, once the command has run after `since`. */
    const recordedAfter = (since: number): string | undefined => {
      const event = store
        .eventsAfter(since)
        .map(({ event }) => event)
        .find((event) => event.type === 'batch.resumed' || event.type === 'batch.rewound');
      assert.ok(
        event?.type === 'batch.resumed' || event?.type === 'batch.rewound',
        'the command recorded no answer or rewind',
      );
      return event.note;
    };

    it('says a line of the note was left out as looking like a secret, and records the note as typed', async () => {
      const note = keepsTheOthers.join('\n');
      const before = store.lastEventId();
      const result = await run(note);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.match(result.stdout, /\b1 line\b/);
      assert.match(result.stdout, /looks? like a secret/i);
      assert.match(result.stdout, /will not see/i);
      assert.ok(!result.stdout.includes(hex), 'the warning repeats the line it leaves out');
      assert.equal(recordedAfter(before), note);
    });

    it('says the brewer gets no note at all when its only line was left out, and records it as typed', async () => {
      const note = onlyThat.join('\n');
      const before = store.lastEventId();
      const result = await run(note);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.match(result.stdout, /no note at all/i);
      assert.match(result.stdout, /reword/i);
      assert.match(result.stdout, /looks? like a secret/i);
      assert.equal(recordedAfter(before), note);
    });

    it('says a note that is too long was cut, and records it whole', async () => {
      const before = store.lastEventId();
      const result = await run(long);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.match(result.stdout, /too long/i);
      assert.match(result.stdout, /cut/i);
      assert.doesNotMatch(result.stdout, /no note at all/i);
      assert.equal(recordedAfter(before), long);
    });

    it('prints no warning for a note the brewer sees whole, and records it: regression test', async () => {
      const note = 'Use the fixture\nThen run the tests';
      const before = store.lastEventId();
      const result = await run(note);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.doesNotMatch(result.stdout, /looks? like a secret|too long|no note at all/i);
      assert.equal(recordedAfter(before), note);
    });
  });
}

describe('foedrum answer --note: a refused answer', () => {
  let store: EventStore;
  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    store.withTransaction((tx) => {
      for (const event of findingsStopEvents({ batchId: '100-1' })) tx.append(event);
    });
  });
  afterEach(() => store.close());

  it('prints no warning and records nothing, with a line left out of its note: regression test', async () => {
    const before = store.lastEventId();
    const result = await runCli(
      ['answer', '100', 'fix', '1;2', '--note', `The value was ${hex}`],
      storeCliContext(store, recipes),
    );
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^foedrum answer: answer fix and ignore/);
    assert.equal(store.lastEventId(), before);
  });
});
