// How serve's lines, `foedrum status` and a command's reply end for a command the Barkeeper typed,
// with a right of its own or through `foedrum once`. The commands go through runCli on an in-memory
// event store: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runCli } from '../../src/cli/run.ts';
import { commandLines } from '../../src/cli/serve-lines.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold } from '../../src/engine/fold.ts';
import { eventsOf, grantsOf, KINDS } from '../helpers/barkeeper.ts';
import {
  barkeeperAdds,
  failedStop,
  fromBarkeeper,
  planStop,
  stopRecipes,
  storeAt,
} from '../helpers/barkeeper-stops.ts';
import { storeCliContext } from '../helpers/cli-context.ts';

const RETRY = ['retry', '100'];
const CANCEL = ['cancel', '100'];
const RECIPE = ['recipe', '100', 'nip', 'a smaller recipe'];
const PAUSE = ['pause', '100'];

/** What the Barkeeper's `argv` gives at a failed stop, with every kind handed over. */
const given = async (argv: readonly string[]) => {
  const store = storeAt(failedStop(), grantsOf(KINDS));
  return { store, ...(await barkeeperAdds(store, argv)) };
};

/** The same with no right, through `foedrum once`. */
const once = async (argv: readonly string[]) => {
  const store = storeAt(failedStop());
  return { store, ...(await barkeeperAdds(store, ['once', ...argv])) };
};

/** The line serve prints of `argv` that says `what`. */
const served = async (
  typed: typeof given,
  argv: readonly string[],
  what: RegExp,
): Promise<string> => {
  const { store, added } = await typed(argv);
  const lines = commandLines(fold(eventsOf(store)), added);
  return (
    lines.find((line) => what.test(line)) ?? assert.fail(`no line ${what} in: ${lines.join('\n')}`)
  );
};

/** What `foedrum status --all` prints of `store` in a terminal. */
const status = async (store: EventStore): Promise<string> => {
  const context = storeCliContext(store, stopRecipes);
  const { exitCode, stdout, stderr } = await runCli(['status', '--all'], context);
  assert.equal(exitCode, 0, stderr);
  return stdout;
};

/** What only a command through once says: the engineer's name, and who typed it. */
const ENGINEERS = /\bada\b|typed by/;

const LINES = [
  { name: 'a retry', argv: RETRY, what: /retried/ },
  { name: 'a cancel', argv: CANCEL, what: /cancelled/ },
  { name: 'a recipe', argv: RECIPE, what: /recipe set to nip/ },
  { name: 'a pause', argv: PAUSE, what: /paused/ },
];

describe("serve's line of a command of the Barkeeper", () => {
  for (const { name, argv, what } of LINES) {
    it(`ends ${name} with by barkeeper`, async () => {
      const line = await served(given, argv, what);
      assert.match(line, / by barkeeper$/);
      assert.doesNotMatch(line, ENGINEERS);
    });

    it(`names the engineer for ${name} through once and ends with typed by barkeeper`, async () => {
      assert.match(await served(once, argv, what), /\bada\b.*typed by barkeeper$/);
    });
  }
});

describe("serve's line of the record of a command of the Barkeeper", () => {
  const RECORD = /the Barkeeper's retry/;

  it('ends it with by barkeeper for a command under its own right', async () => {
    const line = await served(given, RETRY, RECORD);
    assert.match(line, / by barkeeper$/);
    assert.doesNotMatch(line, ENGINEERS);
  });

  it('names the engineer on it for a command through once and ends with typed by barkeeper', async () => {
    assert.match(await served(once, RETRY, RECORD), /\bada\b.*typed by barkeeper$/);
  });
});

describe('foedrum status after a command of the Barkeeper', () => {
  it('ends what it says of a cancelled batch with by barkeeper', async () => {
    const { store } = await given(CANCEL);
    const said = await status(store);
    const line = said.split('\n').find((each) => /cancelled.*\bby barkeeper$/.test(each));
    assert.ok(line, said);
    assert.doesNotMatch(line, ENGINEERS);
  });

  it('ends what it says of a pause with by barkeeper', async () => {
    const { store } = await given(PAUSE);
    assert.match(await status(store), /paused by barkeeper$/m);
  });

  it('names the engineer for a cancel through once and ends with typed by barkeeper', async () => {
    const { store } = await once(CANCEL);
    assert.match(await status(store), /cancelled.*\bada\b.*typed by barkeeper$/m);
  });

  it('names the engineer for a pause through once and ends with typed by barkeeper', async () => {
    const { store } = await once(PAUSE);
    assert.match(await status(store), /paused by ada\b.*typed by barkeeper$/m);
  });
});

describe('the reply to a command of the Barkeeper', () => {
  it('says in the reply to an approve that the plan was approved by barkeeper', async () => {
    const store = storeAt(planStop(), grantsOf(KINDS));
    const { stdout } = await barkeeperAdds(store, ['approve', '100']);
    assert.match(stdout, /\bplan approved by barkeeper$/m);
  });

  it('says nothing of the Barkeeper in the reply to a command that was refused: regression test', async () => {
    // With no right handed over, the Barkeeper's retry is refused.
    const { exitCode, stdout, stderr } = await fromBarkeeper(storeAt(failedStop()), RETRY);
    assert.notEqual(exitCode, 0, stdout);
    assert.match(stderr, /retry/);
    assert.equal(stdout, '');
  });

  it('says by barkeeper once in the reply to a cancel, whose first line already ends with it', async () => {
    const { stdout } = await given(CANCEL);
    assert.deepEqual(stdout.match(/by barkeeper/g), ['by barkeeper']);
  });

  for (const { name, argv } of LINES) {
    it(`ends the reply to ${name} with by barkeeper`, async () => {
      const { stdout } = await given(argv);
      assert.match(stdout, /\bby barkeeper\n$/);
      assert.doesNotMatch(stdout, ENGINEERS);
    });

    it(`ends the reply to ${name} through once with the engineer and typed by barkeeper`, async () => {
      assert.match((await once(argv)).stdout, /\bada\b[^\n]*typed by barkeeper\n$/);
    });
  }
});
