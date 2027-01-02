// The refusals and fallbacks of the hand steps, the counts and the helpers that their own files do
// not reach. A scratch Brewery or an in-memory store, and a fake claude: no process starts.

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { barkeeperHook } from '../../src/brewers/barkeeper-hook.ts';
import { cliFromCheckout } from '../../src/cli/cli-main.ts';
import { recordedChange } from '../../src/cli/concurrency-config.ts';
import { type CliContext, type CliResult, runCli } from '../../src/cli/run.ts';
import { commandLines } from '../../src/cli/serve-lines.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold } from '../../src/engine/fold.ts';
import { BrewerFrontmatter } from '../../src/schemas/brewer.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import { readDoc } from '../../src/schemas/read.ts';
import { BARKEEPER, eventsOf } from '../helpers/barkeeper.ts';
import { type BarkeeperSession, barkeeperSession } from '../helpers/barkeeper-session.ts';
import { stopRecipes, storeAt } from '../helpers/barkeeper-stops.ts';
import { breweryConfig, repositoryConfig } from '../helpers/brewery-config.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { recorded, seed } from '../helpers/discussion.ts';
import {
  ANSWER,
  answered,
  ended,
  type HelperOptions,
  helperOf,
  within,
} from '../helpers/helper-session.ts';
import { agentsFile, CLAUDE_EFFORTS } from '../helpers/models.ts';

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
    refused(got, /the helper failed.*no-claude/);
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
    refused(await helping.run(ask), /failed.*heron-error/);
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
