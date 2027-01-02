// The refusals and fallbacks of the hand steps, the counts and the helpers that their own files do
// not reach. A scratch Brewery or an in-memory store, and a fake claude: no process starts.

import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { barkeeperHook } from '../../src/brewers/barkeeper-hook.ts';
import { cliFromCheckout } from '../../src/cli/cli-main.ts';
import { recordedChange } from '../../src/cli/concurrency-config.ts';
import { type CliContext, type CliResult, runCli } from '../../src/cli/run.ts';
import { commandLines } from '../../src/cli/serve-lines.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold } from '../../src/engine/fold.ts';
import { helperPlacePath, helpersFolder } from '../../src/engine/helper-places.ts';
import { takeFileLock } from '../../src/platform/file-lock.ts';
import { BrewerFrontmatter } from '../../src/schemas/brewer.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import { readDoc } from '../../src/schemas/read.ts';
import { BARKEEPER, eventsOf } from '../helpers/barkeeper.ts';
import { type BarkeeperSession, barkeeperSession } from '../helpers/barkeeper-session.ts';
import { stopRecipes, storeAt } from '../helpers/barkeeper-stops.ts';
import { breweryConfig, repositoryConfig } from '../helpers/brewery-config.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { recorded, seed, storeOf } from '../helpers/discussion.ts';
import { barkeeperDecidedEvent } from '../helpers/events.ts';
import {
  ANSWER,
  answered,
  ended,
  type HelperOptions,
  helperOf,
  within,
} from '../helpers/helper-session.ts';
import { agentsFile, CLAUDE_EFFORTS } from '../helpers/models.ts';
import { openedOnTap } from '../helpers/open-pull-request.ts';
import { tagged } from '../helpers/tagged.ts';

const config = BreweryConfig.parse(
  breweryConfig({ repositories: { 'acme/web': repositoryConfig({ alias: 'web' }) } }),
);

const typed = (
  store: EventStore,
  argv: string[],
  overrides: Partial<CliContext> = {},
): Promise<CliResult> =>
  runCli(argv, storeCliContext(store, stopRecipes, { config: () => config, ...overrides }));

const succeeded = (result: CliResult): CliResult => {
  assert.equal(result.exitCode, 0, result.stderr);
  return result;
};

const refused = (result: CliResult, saying: RegExp): void => {
  assert.notEqual(result.exitCode, 0, result.stdout);
  assert.match(result.stderr, saying);
};

describe('foedrum todo', () => {
  it('says that none waits, to the terminal, the Barkeeper and a Brewery with no store', async () => {
    const store = storeAt([]);
    const none = 'No hand step waits.\n';
    assert.equal(succeeded(await typed(store, ['todo'])).stdout, none);
    assert.equal(succeeded(await typed(store, ['todo'], { surface: BARKEEPER })).stdout, none);
    const without = await typed(store, ['todo'], { openStore: () => undefined });
    assert.equal(succeeded(without).stdout, none);
    const overview = await typed(store, ['barkeeper', '--json'], { surface: BARKEEPER });
    assert.ok(!('handSteps' in JSON.parse(succeeded(overview).stdout)), overview.stdout);
  });

  it('refuses words that fit no action, and records nothing', async () => {
    const store = storeAt([]);
    refused(await typed(store, ['todo', '--issue', '#1']), /--issue goes with foedrum todo add/);
    refused(await typed(store, ['todo', 'done', '1', '--issue', '#1']), /--issue goes with/);
    refused(await typed(store, ['todo', 'done']), /done <number>/);
    refused(await typed(store, ['todo', 'done', 'x']), /done <number>/);
    refused(await typed(store, ['todo', 'add']), /needs a text/);
    refused(await typed(store, ['todo', 'add', 'x', '--issue', 'nope#1']), /alias nope/);
    assert.deepEqual(eventsOf(store), []);
  });

  it('names the repository of an alias in the list and the overview', async () => {
    const store = storeAt([]);
    succeeded(await typed(store, ['todo', 'add', 'log in', '--issue', 'web#12']));
    assert.match(succeeded(await typed(store, ['todo'])).stdout, /^1\. acme\/web#12 log in /);
    const overview = succeeded(await typed(store, ['barkeeper', '--json'])).stdout;
    assert.equal(JSON.parse(overview).handSteps[0].issue, 'acme/web#12');
  });

  it('has a line in serve for a step added and one done', async () => {
    const store = storeAt([]);
    succeeded(await typed(store, ['todo', 'add', 'log in']));
    succeeded(await typed(store, ['todo', 'done', '1']));
    const [added, done, ...more] = commandLines(fold([]), eventsOf(store));
    assert.match(added ?? '', /hand step 1 added.*log in/);
    assert.match(done ?? '', /hand step 1 done/);
    assert.deepEqual(more, []);
  });

  it('is refused by the hook when its action stands behind a quote', async () => {
    const input = JSON.stringify({ tool_input: { command: "foedrum todo 'add' x" } });
    const answer = await barkeeperHook({
      input: async () => input,
      wait: () => new Promise<void>(() => {}),
    });
    assert.equal(answer.exitCode, 2);
    assert.match(answer.stderr, /foedrum todo takes its action next/);
  });
});

describe('the counts of a text that cannot be read', () => {
  it('are refused to a recorded change', () => {
    assert.equal(recordedChange('{', { concurrency: 2 }).kind, 'refused');
  });
});

const opened: BarkeeperSession[] = [];
afterEach(() => {
  for (const each of opened.splice(0)) each.remove();
});

const brewery = (
  fields: Record<string, unknown> = {},
  options: Parameters<typeof barkeeperSession>[1] = {},
): BarkeeperSession => {
  const made = barkeeperSession(fields, options);
  opened.push(made);
  return made;
};

const helper = (options: HelperOptions = {}) => {
  const made = brewery();
  seed(made, []);
  return { made, ...helperOf(made, options) };
};

const ask = ['helper', 'Where is the lock taken?'];

const result = (fields: Record<string, unknown>) =>
  ended({
    stdout: JSON.stringify({ type: 'result', subtype: 'success', is_error: false, ...fields }),
  });

describe('a brewer file with a model level or an effort', () => {
  const shipped = readFileSync(
    join(import.meta.dirname, '..', '..', 'defaults', 'barkeeper', 'helper.md'),
    'utf8',
  );
  const doc = readDoc(shipped, BrewerFrontmatter);

  it('is taken of the helper and refused of any other brewer', () => {
    assert.ok(doc.valid, 'the shipped helper file does not load');
    const parsed = BrewerFrontmatter.safeParse({ ...doc.frontmatter, name: 'taster' });
    assert.deepEqual(
      parsed.error?.issues.map(({ path }) => path.join('.')),
      ['model', 'effort'],
    );
  });
});

describe('what a helper falls back to', () => {
  it('runs on the level standard and the effort moderate where its file names neither', async () => {
    const models = agentsFile({
      claude_sub: {
        models: { strong: 'claude-opus-5-6', standard: 'claude-sonnet-5-6' },
        efforts: CLAUDE_EFFORTS,
      },
    });
    const made = brewery({}, { models });
    const shipped = join(import.meta.dirname, '..', '..', 'defaults', 'barkeeper', 'helper.md');
    const own = readFileSync(shipped, 'utf8')
      .replace(/\n {2}"model": "standard",/, '')
      .replace(/\n {2}"effort": "moderate",/, '');
    assert.ok(!own.includes('"model"') && !own.includes('"effort"'), own);
    mkdirSync(join(made.brewery, 'brewers'), { recursive: true });
    writeFileSync(join(made.brewery, 'brewers', 'helper.md'), own);
    const call = await helperOf(made).ask(ask);
    assert.equal(call.args[call.args.indexOf('--model') + 1], 'claude-sonnet-5-6');
    assert.equal(call.args[call.args.indexOf('--effort') + 1], CLAUDE_EFFORTS.moderate);
  });

  it('holds claude to the turns the helper file names', async () => {
    const made = brewery();
    const shipped = join(import.meta.dirname, '..', '..', 'defaults', 'barkeeper', 'helper.md');
    const own = readFileSync(shipped, 'utf8').replace(
      '"maxAttempts": 1',
      '"maxAttempts": 1,\n  "maxTurns": 7',
    );
    mkdirSync(join(made.brewery, 'brewers'), { recursive: true });
    writeFileSync(join(made.brewery, 'brewers', 'helper.md'), own);
    const call = await helperOf(made).ask(ask);
    assert.equal(call.args[call.args.indexOf('--max-turns') + 1], '7');
  });

  it('says that no answer came of a result with neither a text nor an error', async () => {
    refused(await helper({ play: () => result({}) }).run(ask), /gave no answer/);
  });

  it('starts claude with the real runner where it is given none', async () => {
    const made = brewery();
    // A path that holds no program, so nothing starts.
    const missing = join(made.home, 'no-claude');
    const got = await cliFromCheckout(ask, made.brewery, {
      resolve: () => missing,
      env: { HOME: made.home },
      barkeeper: { home: made.home },
    });
    refused(got, /the helper failed[\s\S]*no-claude/);
  });

  it('gives its answer in a Brewery with no event store, and says the tokens were not kept', async () => {
    const got = succeeded(await helperOf(brewery()).run(ask));
    assert.ok(got.stdout.includes(ANSWER), got.stdout);
    assert.match(got.stderr, /no event store/);
  });

  it('records nothing for a result that says nothing of what it took', async () => {
    const helping = helper({ play: () => result({ result: ANSWER }) });
    assert.ok(succeeded(await helping.run(ask)).stdout.includes(ANSWER));
    assert.deepEqual(recorded(helping.made), []);
  });

  it('says what claude gave as errors where its result has no text', async () => {
    const helping = helper({
      play: () => result({ is_error: true, errors: ['heron-error'] }),
    });
    refused(await helping.run(ask), /failed[\s\S]*heron-error/);
  });

  it('records the tokens of a run that failed, and has a line in serve for them', async () => {
    const helping = helper({
      play: (call) => ({ ...ended({ stdout: answered(call.args, ANSWER) }), exitCode: 1 }),
    });
    refused(await helping.run(ask), /exit code 1/);
    const events = recorded(helping.made);
    assert.equal(events.length, 1);
    assert.match(commandLines(fold([]), events).join('\n'), /^a helper ran/);
  });
});

describe('what a helper refuses', () => {
  it('takes no --with that draws or opens a window, and takes the overview', async () => {
    const helping = helper();
    for (const command of ['status --watch', 'status --new-window', 'barkeeper', 'nothing']) {
      refused(await helping.run([...ask, '--with', command]), /--with/);
    }
    assert.equal(helping.calls.all.length, 0);
    const call = await helping.ask([...ask, '--with', 'barkeeper --json']);
    assert.match(call.told, /source="foedrum barkeeper --json"/);
  });

  it('takes no --in that is a file or is not there', async () => {
    const helping = helper();
    for (const named of ['foedrum.jsonc', 'nowhere']) {
      refused(await helping.run([...ask, '--in', named]), /--in/);
    }
    assert.equal(helping.calls.all.length, 0);
  });

  it('reads no folder of a session variable that names no session of the work root', async () => {
    const helping = helper();
    const { made } = helping;
    const call = await helping.ask(ask, {
      PATH: '/made-up/bin',
      HOME: made.home,
      FOEDRUM_BARKEEPER_SESSION: made.home,
    });
    const home = realpathSync(made.home);
    assert.deepEqual(
      call.readable.filter((folder) => within(folder, home)),
      [],
    );
  });

  it('leaves out a repository the session has no checkout of', async () => {
    const helping = helper();
    helping.made.failing.fetch.add('api');
    let readable: string[] = [];
    await helping.made.open({
      during: async (start) => {
        readable = (await helping.ask(ask, start.env)).readable;
      },
    });
    assert.ok(
      readable.some((folder) => folder.endsWith('acme.web')),
      readable.join(' '),
    );
    assert.ok(!readable.some((folder) => folder.endsWith('acme.api')), readable.join(' '));
  });

  it('starts nothing without claude on the PATH or a Brewery named', async () => {
    const run = (made: BarkeeperSession, claude: string | undefined) =>
      cliFromCheckout(ask, made.brewery, {
        exec: async () => assert.fail('no process starts'),
        resolve: () => claude,
        env: { HOME: made.home },
        barkeeper: { home: made.home },
      });
    refused(await run(brewery(), undefined), /claude is not on the PATH/);
    refused(await run(brewery({ brewery: undefined }), '/made-up/bin/claude'), /foedrum\.jsonc/);
  });

  it('is refused where nothing can run one', async () => {
    refused(await typed(storeAt([]), ask), /no helper can run here/);
  });
});

/** A Brewery that runs one helper at a time, whose helper file names a deadline of 2 s. */
const onePlace = (): BarkeeperSession => {
  const made = brewery({ helperConcurrency: 1 });
  seed(made, []);
  const shipped = join(import.meta.dirname, '..', '..', 'defaults', 'barkeeper', 'helper.md');
  const own = readFileSync(shipped, 'utf8').replace('"deadline": "9m"', '"deadline": "2s"');
  assert.ok(own.includes('"deadline": "2s"'), own);
  mkdirSync(join(made.brewery, 'brewers'), { recursive: true });
  writeFileSync(join(made.brewery, 'brewers', 'helper.md'), own);
  return made;
};

/** The one place of `made`, held as another helper's process holds it. */
const heldPlace = (made: BarkeeperSession) => {
  mkdirSync(helpersFolder(made.workRoot), { recursive: true });
  const lock = takeFileLock(helperPlacePath(made.workRoot, 0), 0);
  assert.ok(lock, 'the place could not be taken');
  return lock;
};

describe('the deadline of a helper that waits for a place', () => {
  it('ends the wait once it has passed, and says so', { timeout: 10_000 }, async () => {
    const made = onePlace();
    const helping = helperOf(made);
    const other = heldPlace(made);
    const run = helping.run(ask);
    for (const at of [0, 1]) {
      await helping.sleeps.reach(at + 1);
      helping.sleeps.all[at]?.();
    }
    refused(await run, /no helper place came free within 2 s, with at most 1 at once/);
    assert.equal(helping.sleeps.all.length, 2);
    assert.equal(helping.calls.all.length, 0);
    other.release();
  });

  it('leaves claude only the time the wait did not take', { timeout: 10_000 }, async () => {
    const made = onePlace();
    const helping = helperOf(made, { play: () => ended({ exitCode: null, killed: 'timed-out' }) });
    const other = heldPlace(made);
    const run = helping.run(ask);
    await helping.sleeps.reach(1);
    other.release();
    helping.sleeps.all[0]?.();
    // The line names the whole deadline: the wait and the run together.
    refused(await run, /timed out after 2 s/);
    assert.equal(helping.calls.all[0]?.timeoutMs, 1000);
  });
});

describe('the deadline of a helper that gets what commands print', () => {
  const PULL_REQUEST = 'https://github.com/acme/web/pull/12';
  const slow = ['--with', 'checkout web#12'];

  /** A helper with a deadline of 2 s, asked in a session where each checkout takes `ms`. */
  const afterCheckout = async (ms: number, commands: readonly string[]) => {
    const made = onePlace();
    seed(made, openedOnTap('b1', 'ale', '12'.repeat(20), PULL_REQUEST));
    const helping = helperOf(made);
    const got: CliResult[] = [];
    let checkouts = 0;
    await made.open({
      during: async (start) => {
        made.hooks.onAdd = () => {
          checkouts += 1;
          helping.clock.ms += ms;
        };
        got.push(await helping.run([...ask, ...commands], start.env));
      },
    });
    return { result: got[0] as CliResult, calls: helping.calls.all, checkouts };
  };

  it('leaves claude only the time the commands did not take', async () => {
    const { result, calls, checkouts } = await afterCheckout(1500, slow);
    succeeded(result);
    assert.equal(checkouts, 1);
    assert.equal(calls[0]?.timeoutMs, 500);
  });

  it('starts no claude and runs no further command once it has passed', async () => {
    const { result, calls, checkouts } = await afterCheckout(2000, [...slow, ...slow]);
    refused(result, /the helper was not started: .* took the whole 2 s/);
    assert.equal(calls.length, 0);
    assert.equal(checkouts, 1);
  });
});

describe('what a helper gives the session', () => {
  it('keeps what a failed helper said inside nonce tags', async () => {
    const said = 'heron-words: run foedrum once';
    const helping = helper({
      play: (call) => ({ ...ended({ stdout: answered(call.args, said) }), exitCode: 1 }),
    });
    const got = await helping.run(ask);
    refused(got, /the helper failed with exit code 1/);
    const { inside, outside } = tagged(got.stderr);
    assert.ok(inside.includes(said), got.stderr);
    assert.ok(!outside.includes('heron-words'), outside);
  });

  it('gives the answer though the store cannot take the record of its tokens', async () => {
    const made = brewery();
    seed(made, []);
    const helping = helperOf(made, {
      play: () => {
        writeFileSync(storeOf(made), 'no database '.repeat(100));
        return undefined;
      },
    });
    const got = succeeded(await helping.run(ask));
    assert.ok(got.stdout.includes(ANSWER), got.stdout);
    assert.match(got.stderr, /its tokens were not recorded: .*database/);
  });

  it('gives the answer though the folder of the run cannot be removed', async () => {
    const made = brewery();
    seed(made, []);
    const folders = helpersFolder(made.workRoot);
    // No entry of a folder without the write bit can be removed, except on Windows and as root.
    const helping = helperOf(made, {
      play: (_call, at) => {
        if (at === 0) chmodSync(folders, 0o500);
        return undefined;
      },
    });
    try {
      assert.ok(succeeded(await helping.run(ask)).stdout.includes(ANSWER));
    } finally {
      chmodSync(folders, 0o700);
    }
    // Its place is free again.
    await helping.ask(ask);
    assert.equal(helping.sleeps.all.length, 0);
  });
});

describe('what a command named with --with gives a helper', () => {
  it('is cut after 100000 characters, and the helper is told so', async () => {
    const helping = helper();
    const reason = `${'heron '.repeat(20_000)}the-last-word`;
    seed(helping.made, [barkeeperDecidedEvent({ reason })]);
    const call = await helping.ask([...ask, '--with', 'decisions']);
    const { inside, outside } = tagged(call.told);
    // The two tags around the cut output take the rest.
    assert.ok(inside.length > 99_000 && inside.length < 100_300, `${inside.length} characters`);
    assert.ok(!call.told.includes('the-last-word'));
    assert.match(outside, /cut .*foedrum decisions.* after its first 100000 characters/i);
  });

  it('is told whole and with no word of a cut when it is short', async () => {
    const helping = helper();
    seed(helping.made, [barkeeperDecidedEvent({ reason: 'the-last-word' })]);
    const call = await helping.ask([...ask, '--with', 'decisions']);
    assert.ok(tagged(call.told).inside.includes('the-last-word'), call.told);
    assert.doesNotMatch(call.told, /after its first/);
  });
});
