// The property harness itself (test/helpers/property.ts): a broken invariant must fail, name its
// seed and come back shrunk, or every invariant property could pass without checking anything.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { generateScenario, type Move, type MoveSource } from '../helpers/event-sequences.ts';
import { holdsInScenarios, invariantsInScenarios, runsIn, trialEach } from '../helpers/property.ts';
import { type Engine, openEngine, runScenario } from '../helpers/simulation.ts';

describe('holdsInScenarios', () => {
  it('fails a broken invariant with its seed, shrunk to the one move that breaks it', async () => {
    await assert.rejects(
      holdsInScenarios({
        atEnd: (engine) => {
          if (engine.events().some((event) => event.type === 'batch.ordered')) {
            throw new Error('a batch was ordered');
          }
        },
      }),
      (error: Error) => {
        assert.match(error.message, /^a batch was ordered\n/);
        assert.match(error.message, /set the environment variable FOEDRUM_SEED to \d+/);
        assert.match(
          error.message,
          /Shrunk from [1-9]\d+ moves and \d+ plays? to 1 move and 0 plays\./,
        );
        assert.match(error.message, /\nEvents:\n +1\. batch\.ordered /);
        return true;
      },
    );
  });

  it('names the first failure when the shrunk scenario fails another way', async () => {
    await assert.rejects(
      holdsInScenarios({
        atEnd: (engine) => {
          const events = engine.events().length;
          if (events > 0) throw new Error(`${events} events`);
        },
      }),
      (error: Error) => {
        assert.match(error.message, /^1 events\n/);
        assert.match(error.message, /\nFirst found as: \d+ events/);
        return true;
      },
    );
  });
});

/** A few scenarios, whatever FOEDRUM_RUNS says: the harness's own tests check how it plays. */
const few = { scenarios: 3 };
/** How many scenarios `few` plays: FOEDRUM_SEED replays one. */
const fewPlayed = process.env.FOEDRUM_SEED === undefined ? 3 : 1;

describe('invariantsInScenarios', () => {
  it('plays each scenario once for every invariant it checks', async () => {
    const checked = { a: [] as Engine[], b: [] as Engine[] };
    const holds = invariantsInScenarios(
      {
        A: { atEnd: (engine) => void checked.a.push(engine) },
        B: { atEnd: (engine) => void checked.b.push(engine) },
      },
      few,
    );
    await holds('A');
    await holds('B');
    assert.ok(checked.a.length > 0, 'A checked a scenario');
    assert.equal(checked.b.length, checked.a.length);
    assert.ok(
      checked.a.every((engine, i) => engine === checked.b[i]),
      'B checked the engines A checked',
    );
  });

  it('fails a broken invariant with its name and seed, and checks the others on every scenario', async () => {
    let played = 0;
    const holds = invariantsInScenarios(
      {
        A: {
          atEnd: (engine) => {
            if (engine.events().some((event) => event.type === 'batch.ordered')) {
              throw new Error('a batch was ordered');
            }
          },
        },
        B: {
          atEnd: () => {
            played++;
          },
        },
      },
      few,
    );
    await assert.rejects(holds('A'), (error: Error) => {
      assert.match(error.message, /^a batch was ordered\n/);
      assert.match(error.message, /\nInvariant: A\n/);
      assert.match(error.message, /set the environment variable FOEDRUM_SEED to \d+/);
      assert.match(error.message, /to 1 move and 0 plays\./);
      return true;
    });
    await holds('B');
    // Every scenario of the run: FOEDRUM_SEED replays one.
    assert.equal(played, fewPlayed, 'B was checked on every scenario');
  });
});

describe('invariantsInScenarios after every move', () => {
  it('runs every invariant after every move, and one that breaks there leaves the others checked', async () => {
    // Each check after a move, in order, with its play; shrinking replays A alone, on plays B never
    // sees.
    const checks: { engine: Engine; move: Move; name: string }[] = [];
    const holds = invariantsInScenarios(
      {
        A: {
          afterMove: (engine, move) => {
            checks.push({ engine, move, name: 'A' });
            if (engine.events().some((event) => event.type === 'batch.ordered')) {
              throw new Error('a batch was ordered');
            }
          },
        },
        B: { afterMove: (engine, move) => void checks.push({ engine, move, name: 'B' }) },
      },
      few,
    );
    await assert.rejects(holds('A'), (error: Error) => {
      assert.match(error.message, /^a batch was ordered\n/);
      assert.match(error.message, /\nInvariant: A\n/);
      return true;
    });
    await holds('B');
    const playsOfB = new Set(checks.flatMap(({ engine, name }) => (name === 'B' ? [engine] : [])));
    const [broke] = checks.filter(({ engine, name }) => name === 'A' && playsOfB.has(engine));
    assert.ok(broke !== undefined, 'A was checked on a play B was checked on');
    const inThatPlay = checks.filter(({ engine }) => engine === broke.engine);
    // B after every move A was checked after, the one A broke at included, and after the moves
    // that followed.
    const movesOf = (who: string) =>
      inThatPlay.flatMap(({ move, name }) => (name === who ? [move] : []));
    const movesOfB = movesOf('B');
    assert.deepStrictEqual(movesOfB.slice(0, movesOf('A').length), movesOf('A'));
    assert.ok(movesOfB.length > movesOf('A').length, 'B was checked after the moves after A broke');
    assert.ok(playsOfB.size > 1, 'B was checked on the later plays too');
  });

  it('checks an invariant no more once it broke', async () => {
    // B sees every shared play; shrinking replays A alone, on engines B never sees.
    const shared = new Set<Engine>();
    const checkedA: Engine[] = [];
    const holds = invariantsInScenarios(
      {
        A: {
          atEnd: (engine) => {
            checkedA.push(engine);
            throw new Error('always broken');
          },
        },
        B: { atEnd: (engine) => void shared.add(engine) },
      },
      few,
    );
    await assert.rejects(holds('A'), (error: Error) => {
      assert.match(error.message, /^always broken\n/);
      return true;
    });
    await holds('B');
    assert.ok(shared.size > 1, 'B was checked on more than one scenario');
    assert.equal(checkedA.filter((engine) => shared.has(engine)).length, 1);
  });

  it('runs the hooks in the order the invariants are given', async () => {
    const order: string[] = [];
    const holds = invariantsInScenarios(
      {
        B: {
          afterMove: () => void order.push('B after a move'),
          atEnd: () => void order.push('B at the end'),
        },
        A: {
          afterMove: () => void order.push('A after a move'),
          atEnd: () => void order.push('A at the end'),
        },
      },
      few,
    );
    await holds('A');
    assert.ok(order.includes('A after a move') && order.includes('A at the end'), 'the hooks ran');
    assert.deepStrictEqual(
      order.map((entry) => entry[0]),
      order.map((_, i) => (i % 2 === 0 ? 'B' : 'A')),
    );
  });

  it('refuses to check an invariant it was not given', async () => {
    const holds = invariantsInScenarios({ A: {} }, few);
    await assert.rejects(holds('B'), (error: Error) => {
      assert.equal(error.message, 'No invariant named B');
      return true;
    });
    await holds('A');
  });
});

describe('trialEach', () => {
  it('breaks every invariant still holding when the play itself throws, each with an error of its own', async () => {
    const broke = new Error('the play broke');
    const breaking: MoveSource = {
      move: () => {
        throw broke;
      },
      play: () => ({ kind: 'succeed' }),
    };
    const failures = await trialEach(breaking, [
      ['A', {}],
      ['B', {}],
    ]);
    const a = failures.get('A')?.error;
    const b = failures.get('B')?.error;
    assert.ok(a instanceof Error && b instanceof Error, 'A and B broke');
    assert.equal(a.message, 'the play broke');
    assert.equal(b.message, 'the play broke');
    // `noted` adds each invariant's report to its own error's message.
    assert.notEqual(a, b);
  });
});

describe('the scenarios', () => {
  it("play the failing mark, its Stuck, its recovery and a person's way out of it (ADR 0335)", async () => {
    const seen = new Set<string>();
    // Fixed seeds, so what this says of the generator does not vary by run.
    for (let seed = 0; seed < 40; seed++) {
      const source = generateScenario(seed, 40, true);
      const engine = openEngine((attempt) => source.play(attempt));
      try {
        await runScenario(engine, source);
        const onFailing = new Set<string>();
        for (const event of engine.events()) {
          if (event.type === 'batch.failing' || event.type === 'batch.recovered') {
            seen.add(event.type);
          }
          if (event.type === 'batch.stuck') {
            if (event.reason.kind === 'failing') {
              seen.add('stuck on failing');
              onFailing.add(event.batchId);
            } else onFailing.delete(event.batchId);
          }
          if (event.type === 'batch.resumed' && onFailing.delete(event.batchId)) {
            seen.add('out of failing');
          }
        }
      } finally {
        engine.close();
      }
    }
    assert.deepStrictEqual([...seen].sort(), [
      'batch.failing',
      'batch.recovered',
      'out of failing',
      'stuck on failing',
    ]);
  });
});

// A file that runs a count of its own reads it as every property does (ADR 0243).
describe('runsIn', () => {
  it("gives the file's own count when FOEDRUM_RUNS is unset", () => {
    assert.equal(runsIn({}, 3), 3);
  });

  it('gives the count FOEDRUM_RUNS sets', () => {
    assert.equal(runsIn({ FOEDRUM_RUNS: '200' }, 3), 200);
    assert.equal(runsIn({ FOEDRUM_RUNS: '1' }, 3), 1);
  });

  it('refuses a mistyped count, which would run no case at all', () => {
    for (const value of ['', '0', '-2', '1.5', 'many']) {
      assert.throws(
        () => runsIn({ FOEDRUM_RUNS: value }, 3),
        new Error(`FOEDRUM_RUNS must be an integer of at least 1, got ${value}`),
      );
    }
  });
});
