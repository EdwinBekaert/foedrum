// A person's skip of a stuck proof asks the list its other proofs ran for (ADR 1192h): the command
// marks it by the `lessonRepeats` of foedrum.jsonc, as serve does, and asks it as the crop made it
// while foedrum.jsonc cannot be read.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { runCli } from '../../src/cli/run.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import type { Question } from '../../src/schemas/step-outcome.ts';
import { breweryConfig } from '../helpers/brewery-config.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders } from '../helpers/events.ts';
import {
  at,
  CROP,
  cropEvents,
  PROVE,
  proofRecipes,
  ruleQuestion,
  sourceEvents,
} from '../helpers/proof-store.ts';

describe('foedrum skip: the list asked once the stuck proof is skipped (ADR 1192h)', () => {
  let store: EventStore;
  const recipes = proofRecipes();
  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    store.withTransaction((tx) => {
      for (const event of [...sourceEvents(), ...cropEvents()]) tx.append(event);
    });
    // The one proof of the rule failed with no attempt left: the batch sticks on it.
    const log = createCommandLog({ store, recipes });
    const now = new Date(at);
    log.issue(
      { kind: 'finish', ...CROP, ending: { kind: 'needs_input', questions: [ruleQuestion()] } },
      now,
    );
    log.issue({ kind: 'record', event: eventBuilders['step.started']({ ...PROVE, at }) }, now);
    log.issue(
      {
        kind: 'finish',
        ...PROVE,
        ending: { kind: 'failed', retryable: true, reason: 'tool crashed' },
      },
      now,
    );
  });
  afterEach(() => store.close());

  /** The question of the latest batch.stuck once `foedrum skip 12` ran with `config` for foedrum.jsonc. */
  const askedAfterSkip = async (config?: BreweryConfig): Promise<Question> => {
    const result = await runCli(
      ['skip', '12'],
      storeCliContext(store, recipes, config === undefined ? {} : { config: () => config }),
    );
    assert.equal(result.exitCode, 0, result.stderr);
    const stuck = store
      .eventsAfter(0)
      .map(({ event }) => event)
      .filter((event) => event.type === 'batch.stuck');
    const last = stuck.at(-1);
    assert.ok(last?.type === 'batch.stuck', JSON.stringify(last));
    assert.ok(last.reason.kind === 'needs_input', JSON.stringify(last.reason));
    const [question] = last.reason.questions;
    assert.ok(question !== undefined, JSON.stringify(last.reason));
    return question;
  };

  it('marks the rule by the proof that ran nothing, and says a single run may be luck, at a lessonRepeats of 1', async () => {
    const question = await askedAfterSkip(BreweryConfig.parse(breweryConfig({ lessonRepeats: 1 })));
    assert.match(question.options[0] ?? '', /proof: "tool crashed"/);
    assert.match(question.whyBlocking, /luck/);
  });

  it('marks the rule and says nothing of luck at the default lessonRepeats', async () => {
    const question = await askedAfterSkip(BreweryConfig.parse(breweryConfig()));
    assert.match(question.options[0] ?? '', /proof: "tool crashed"/);
    assert.doesNotMatch(question.whyBlocking, /luck/);
  });

  it('asks the list as the crop made it while foedrum.jsonc cannot be read', async () => {
    assert.deepStrictEqual(await askedAfterSkip(), ruleQuestion());
  });
});
