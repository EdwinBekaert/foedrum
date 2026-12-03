// The property harness itself (test/helpers/property.ts): a broken invariant must fail, name its
// seed and come back shrunk, or every invariant property could pass without checking anything.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { generateScenario } from '../helpers/event-sequences.ts';
import { holdsInScenarios, invariantsInScenarios, runsIn } from '../helpers/property.ts';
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

describe('invariantsInScenarios', () => {
  it('plays each scenario once for every invariant it checks', async () => {
    const checked = { a: [] as Engine[], b: [] as Engine[] };
    const holds = invariantsInScenarios({
      A: { atEnd: (engine) => void checked.a.push(engine) },
      B: { atEnd: (engine) => void checked.b.push(engine) },
    });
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
    const holds = invariantsInScenarios({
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
    });
    await assert.rejects(holds('A'), (error: Error) => {
      assert.match(error.message, /^a batch was ordered\n/);
      assert.match(error.message, /\nInvariant: A\n/);
      assert.match(error.message, /set the environment variable FOEDRUM_SEED to \d+/);
      assert.match(error.message, /to 1 move and 0 plays\./);
      return true;
    });
    await holds('B');
    // Every scenario of the run: FOEDRUM_SEED replays one.
    const scenarios = process.env.FOEDRUM_SEED === undefined ? runsIn(process.env, 15) : 1;
    assert.equal(played, scenarios, 'B was checked on every scenario');
  });
});

describe('invariantsInScenarios with one error for two invariants', () => {
  it('reports each invariant on its own error, naming only that invariant', async () => {
    // One object thrown for both, as an error of the play itself is, and only in the first play, so
    // shrinking finds nothing smaller and reports that object.
    const broke = new Error('the play broke');
    let first: Engine | undefined;
    const playBroke = (engine: Engine): void => {
      first ??= engine;
      if (engine === first) throw broke;
    };
    const holds = invariantsInScenarios({ A: { atEnd: playBroke }, B: { atEnd: playBroke } });
    const messageOf = async (name: string): Promise<string> => {
      try {
        await holds(name);
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
      return assert.fail(`${name} held`);
    };
    const a = await messageOf('A');
    const b = await messageOf('B');
    assert.match(a, /\nInvariant: A\n/);
    assert.doesNotMatch(a, /Invariant: B/);
    assert.match(b, /\nInvariant: B\n/);
    assert.doesNotMatch(b, /Invariant: A/);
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
