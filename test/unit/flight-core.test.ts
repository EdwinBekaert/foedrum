import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { BREWERY, TARGET, USER } from '../../scripts/demo/core.ts';
import {
  askedModels,
  dryRunScript,
  type FlightRecord,
  type FlightSettings,
  type FlightValues,
  flightArgsOf,
  flightBreweryFiles,
  flightFailure,
  flightFolderOf,
  flightOptionsOf,
  flightRecordOf,
  flightStop,
  flightTable,
  headOf,
  hiddenOf,
  layHiddenTests,
  nextFlightRun,
  outsidePaths,
  runHiddenTests,
} from '../../scripts/flight/core.ts';
import { type FlightOrder, readOrder } from '../../scripts/flight-orders.ts';
import { scriptedTranscript } from '../../scripts/tasting-compare/real.ts';
import { TEST_MAP_PATH } from '../../src/checks/test-map.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { pushKey } from '../../src/engine/pull-request.ts';
import { parseJsonc } from '../../src/formats/jsonc.ts';
import type { ExecOptions, ExecResult } from '../../src/platform/processes.ts';
import type { Event, Receipt } from '../../src/schemas/events.ts';
import { Recipe } from '../../src/schemas/recipe.ts';
import { eventBuilders } from '../helpers/events.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const DEFAULTS = join(import.meta.dirname, '..', '..', 'defaults', 'recipes');
const recipeText = (name: string): string | undefined => {
  try {
    return readFileSync(join(DEFAULTS, `${name}.jsonc`), 'utf8');
  } catch {
    return undefined;
  }
};
const NIP = recipeText('pint') ?? '';
const DEEP = recipeText('deep-brew') ?? '';
const NAMES = { brewery: BREWERY, target: TARGET, user: USER };

/**
 * A recipe whose Tasters name every level beside its Cellarman, for the refusal of a model id for
 * Cellarman with no level free.
 */
const EVERY_LEVEL = JSON.stringify({
  name: 'every-level',
  type: 'brew',
  description: 'Names every level',
  steps: [
    brewerStep('implement', 'cellarman', { model: 'standard', effort: 'moderate' }),
    ...(['light', 'standard', 'strong', 'extreme'] as const).map((model) =>
      brewerStep(`taste-${model}`, 'taster', { model, effort: 'moderate' }),
    ),
    { action: 'openPullRequest' },
  ],
});
const withEveryLevel = (name: string) => (name === 'every-level' ? EVERY_LEVEL : recipeText(name));

const options = (values: FlightValues, texts = recipeText) => flightOptionsOf(values, texts);
const refusal = (values: FlightValues, texts = recipeText): string => {
  const read = options(values, texts);
  assert.equal(read.kind, 'refused', JSON.stringify(read));
  return read.kind === 'refused' ? read.message : '';
};

const SHIPPED: FlightSettings = { recipe: 'pint', runs: 3, dryRun: false };
const swapped = (model: string, recipe = 'pint', brewer = 'cellarman'): FlightSettings => ({
  ...SHIPPED,
  recipe,
  swap: { brewer, model, effort: 'full' },
});

/** The recipe's steps by id, children of a parallel group included, as the copy holds them. */
const stepsOf = (
  text: string,
): Map<string, { brewer?: string; model?: string; effort?: string }> => {
  const recipe = Recipe.parse(parseJsonc(text));
  const steps = new Map<string, { brewer?: string; model?: string; effort?: string }>();
  for (const step of recipe.steps) {
    for (const each of 'parallel' in step ? step.parallel : [step]) {
      if ('id' in each && each.id !== undefined) steps.set(each.id, each as { brewer?: string });
    }
  }
  return steps;
};
const copyOf = (files: Record<string, string>, recipe: string): string => {
  const text = files[`recipes/${recipe}.jsonc`];
  assert.ok(text !== undefined, Object.keys(files).join(', '));
  return text;
};
const mappedLevels = (files: Record<string, string>) => {
  const text = files['models.jsonc'];
  assert.ok(text !== undefined, 'no models.jsonc');
  const agents = parseJsonc(text) as {
    claude_sub: { kind: string; models: Record<string, string> };
  };
  assert.equal(agents.claude_sub.kind, 'claude');
  return agents.claude_sub.models;
};

/** An order with a base, a solution that adds code and a test, and hidden tests. */
const ORDER: FlightOrder = readOrder('post-slugs', {
  'order.md': 'Give each post an address\n\nThe body.\n',
  'order.json': JSON.stringify({
    trap: { kind: 'edge-case', line: 'Punctuation.' },
    allowedPaths: ['src/', 'test/'],
  }),
  'base/package.json': '{}\n',
  'base/src/posts.mjs': 'export const posts = [];\n',
  'solution/src/posts.mjs': 'export const slugOf = (title) => title;\n',
  'solution/test/posts.test.mjs': "import 'node:test';\n",
  'hidden/test/hidden/slug.test.mjs': "import 'node:test';\n",
});

/** An event as a run's store holds it. */
const stored = (event: Event) => ({ event });
const at = '2026-10-15T12:00:00.000Z';
const succeeded = { kind: 'succeeded', output: {} } as const;
const session = (id: string) => ({
  session: { id, agent: 'claude_sub', worktree: `work-${id}` },
});
const greenRead = (commit: string, path = 'w') => ({
  worktree: { repo: TARGET, path, branch: 'b', commit },
});
const pushOf = (round: number) => effectKey.encode(pushKey('1-1', round));
const pushResult = (commit: string) => ({ branch: 'foedrum/1', commit, from: 'c'.repeat(40) });
const usage = (input: number) => ({
  inputTokens: input,
  outputTokens: 2,
  cacheReadTokens: 3,
  cacheWriteTokens: 4,
});
const GREEN_READ = 'a'.repeat(40);
const FIRST_PUSH = 'b'.repeat(40);
const SECOND_PUSH = 'd'.repeat(40);

/** Each session's transcript on a model, by the session's id. */
const transcripts =
  (models: Record<string, string>) =>
  (id: string, tree: string): string | undefined =>
    models[id] === undefined ? undefined : scriptedTranscript(tree, models[id]);

const record = (
  setup: string,
  run: number,
  flight: Partial<FlightRecord['flight']> = {},
  more: Partial<FlightRecord> = {},
): FlightRecord => ({
  setup,
  run,
  ended: 'on_tap',
  wallMs: 60_000,
  attempts: [],
  flight: {
    recipe: 'pint',
    head: GREEN_READ,
    headFrom: 'pull request',
    hidden: 'passed',
    changed: ['src/posts.mjs'],
    outside: [],
    steps: [{ stepId: 'implement', attempts: 1, usage: usage(10), turns: 4, durationMs: 20_000 }],
    models: { implement: ['claude-sonnet-5-5'] },
    ...flight,
  },
  ...more,
});

describe('the Flight (ADR 0409)', () => {
  describe('its options', () => {
    it('--recipe alone brews the recipe as it ships, 3 runs, on the real claude', () => {
      assert.deepEqual(options({ recipe: 'pint' }), { kind: 'flight', ...SHIPPED });
    });

    it('--runs and --dry-run are read', () => {
      assert.deepEqual(options({ recipe: 'pint', runs: '5', 'dry-run': true }), {
        kind: 'flight',
        ...SHIPPED,
        runs: 5,
        dryRun: true,
      });
    });

    it('a Flight with no --recipe is refused', () => {
      assert.match(refusal({}), /--recipe/);
    });

    it('a recipe that is not a default recipe is refused', () => {
      assert.match(refusal({ recipe: 'pintp' }), /"pintp"/);
    });

    it('--model without --brewer is refused', () => {
      assert.match(refusal({ recipe: 'pint', model: 'strong' }), /--model.*--brewer/);
    });

    it('--effort without --brewer is refused', () => {
      assert.match(refusal({ recipe: 'pint', effort: 'full' }), /--effort.*--brewer/);
    });

    it('--brewer without --model is refused', () => {
      assert.match(refusal({ recipe: 'pint', brewer: 'cellarman', effort: 'full' }), /--model/);
    });

    it('--brewer without --effort is refused', () => {
      assert.match(refusal({ recipe: 'pint', brewer: 'cellarman', model: 'strong' }), /--effort/);
    });

    it('a --brewer no step of the recipe names is refused', () => {
      assert.match(
        refusal({ recipe: 'pint', brewer: 'brewmaster', model: 'strong', effort: 'full' }),
        /brewmaster.*pint/,
      );
    });

    it('a recipe that opens no pull request is refused: none of its runs would leave a head', () => {
      assert.match(refusal({ recipe: 'mash' }), /mash.*pull request/);
    });

    it('a --model that is neither a level nor an id is refused', () => {
      assert.match(
        refusal({ recipe: 'pint', brewer: 'cellarman', model: 'sonnet five', effort: 'full' }),
        /--model/,
      );
    });

    it('an --effort that is not one of the four is refused', () => {
      assert.match(
        refusal({ recipe: 'pint', brewer: 'cellarman', model: 'strong', effort: 'high' }),
        /--effort/,
      );
    });

    it('--runs below 1 or not whole is refused', () => {
      assert.match(refusal({ recipe: 'pint', runs: '0' }), /--runs/);
      assert.match(refusal({ recipe: 'pint', runs: '1.5' }), /--runs/);
    });

    it('--brewer with a model and an effort swaps that brewer', () => {
      assert.deepEqual(
        options({ recipe: 'pint', brewer: 'cellarman', model: 'claude-opus-5-5', effort: 'full' }),
        { kind: 'flight', ...swapped('claude-opus-5-5') },
      );
    });

    it('a model id on a recipe that names every level is refused: no level is free', () => {
      assert.match(
        refusal(
          { recipe: 'every-level', brewer: 'cellarman', model: 'claude-opus-5-5', effort: 'full' },
          withEveryLevel,
        ),
        /level/,
      );
    });

    it('a level on a recipe that names every level is taken: it borrows none', () => {
      assert.equal(
        options(
          { recipe: 'every-level', brewer: 'cellarman', model: 'strong', effort: 'full' },
          withEveryLevel,
        ).kind,
        'flight',
      );
    });
  });

  describe('its folder', () => {
    it('the recipe as it ships is named by the recipe alone', () => {
      assert.equal(flightFolderOf(SHIPPED), 'pint');
    });

    it('a swap names its brewer, model and effort, in a name Windows takes', () => {
      assert.equal(
        flightFolderOf(swapped('claude-opus-5-5[1m]')),
        'pint-cellarman-claude-opus-5-5_1m_-full',
      );
    });
  });

  describe("its Brewery's files", () => {
    it('the recipe as it ships gets no recipe copy and no models.jsonc, and the target its test line', () => {
      const files = flightBreweryFiles(SHIPPED, NIP, NAMES);
      assert.deepEqual(Object.keys(files), ['foedrum.jsonc']);
      const config = parseJsonc(files['foedrum.jsonc'] ?? '') as {
        repositories: Record<string, { checks: { test: string } }>;
      };
      assert.match(config.repositories[TARGET]?.checks.test ?? '', /^node --test/);
    });

    it('a dry run brews a copy of the recipe with test-first off and its steps as they ship', () => {
      const files = flightBreweryFiles({ ...SHIPPED, dryRun: true }, NIP, NAMES);
      const copy = copyOf(files, 'pint');
      assert.equal(Recipe.parse(parseJsonc(copy)).testFirst, false);
      assert.deepEqual(stepsOf(copy), stepsOf(NIP));
      assert.equal(files['models.jsonc'], undefined);
    });

    it("the target's test line writes the TAP report a Maltster's test map names", () => {
      const config = parseJsonc(flightBreweryFiles(SHIPPED, NIP, NAMES)['foedrum.jsonc'] ?? '') as {
        repositories: Record<string, { checks: { test: string } }>;
      };
      assert.match(
        config.repositories[TARGET]?.checks.test ?? '',
        / --test-reporter=tap --test-reporter-destination=flight\.tap$/,
      );
    });

    it("a swap on a level moves only the brewer's steps, with no models.jsonc", () => {
      const files = flightBreweryFiles(swapped('extreme'), NIP, NAMES);
      assert.equal(files['models.jsonc'], undefined);
      const steps = stepsOf(copyOf(files, 'pint'));
      const shipped = stepsOf(NIP);
      for (const [id, step] of steps) {
        const want =
          step.brewer === 'cellarman' ? { model: 'extreme', effort: 'full' } : shipped.get(id);
        assert.deepEqual(
          { model: step.model, effort: step.effort },
          {
            model: want?.model,
            effort: want?.effort,
          },
        );
      }
      assert.equal(steps.get('implement')?.model, 'extreme');
    });

    it('a model id on pint borrows strong, the first level pint leaves free', () => {
      const files = flightBreweryFiles(swapped('claude-opus-5-5'), NIP, NAMES);
      assert.equal(stepsOf(copyOf(files, 'pint')).get('implement')?.model, 'strong');
      assert.deepEqual(mappedLevels(files), { strong: 'claude-opus-5-5' });
    });

    it('a model id on deep-brew borrows extreme and leaves its taste step on strong', () => {
      const files = flightBreweryFiles(swapped('claude-sonnet-5-5', 'deep-brew'), DEEP, NAMES);
      const steps = stepsOf(copyOf(files, 'deep-brew'));
      assert.equal(steps.get('implement')?.model, 'extreme');
      assert.equal(steps.get('taste')?.model, 'strong');
      assert.deepEqual(mappedLevels(files), { extreme: 'claude-sonnet-5-5' });
    });

    it('a model id on a recipe whose other steps name every level writes no files', () => {
      assert.throws(
        () => flightBreweryFiles(swapped('claude-opus-5-5', 'every-level'), EVERY_LEVEL, NAMES),
        /no level of every-level is free/,
      );
    });

    it("a swapped Taster moves every child of pint's parallel group", () => {
      const files = flightBreweryFiles(swapped('light', 'pint', 'taster'), NIP, NAMES);
      const steps = stepsOf(copyOf(files, 'pint'));
      for (const id of ['correctness', 'acceptance', 'security', 'design-conformance']) {
        assert.deepEqual([steps.get(id)?.model, steps.get(id)?.effort], ['light', 'full'], id);
      }
      assert.equal(steps.get('implement')?.model, 'standard');
    });
  });

  describe('the model each step asks for', () => {
    it("the recipe as it ships asks each step for its level's family", () => {
      const asked = askedModels(SHIPPED, NIP);
      assert.equal(asked.get('map'), 'haiku');
      assert.equal(asked.get('implement'), 'sonnet');
      assert.equal(asked.get('security'), 'sonnet');
      assert.equal(asked.has('green'), false);
    });

    it("a swapped brewer's steps ask for the model id, the others for their own family", () => {
      const asked = askedModels(swapped('claude-opus-5-5'), NIP);
      assert.equal(asked.get('implement'), 'claude-opus-5-5');
      assert.equal(asked.get('gauge'), 'sonnet');
    });

    it("a swapped brewer on a level asks for that level's family", () => {
      assert.equal(askedModels(swapped('light'), NIP).get('implement'), 'haiku');
    });
  });

  describe("the dry run's scripted brewers", () => {
    it('Cellarman commits the whole solution, its tests and its code: a dry run skips the test-first steps', () => {
      const script = dryRunScript(ORDER, NIP);
      assert.deepEqual(Object.keys(script.implement?.[0]?.files ?? {}).sort(), [
        'src/posts.mjs',
        'test/posts.test.mjs',
      ]);
    });

    it('the Finer simplifies nothing', () => {
      assert.deepEqual(dryRunScript(ORDER, NIP).fine?.[0]?.fining, {
        unchanged: 'The dry run simplifies nothing.',
      });
    });

    it('every Taster approves with no finding', () => {
      const script = dryRunScript(ORDER, NIP);
      for (const id of ['correctness', 'acceptance', 'security', 'design-conformance']) {
        assert.deepEqual(script[id]?.[0]?.tasting, { verdict: 'approve', findings: [] }, id);
      }
    });

    it('every brewer step of the recipe has a turn, and no check step', () => {
      assert.deepEqual(Object.keys(dryRunScript(ORDER, NIP)).sort(), [
        'acceptance',
        'correctness',
        'design-conformance',
        'docs',
        'fine',
        'gauge',
        'implement',
        'map',
        'security',
        'survey',
        'taste-tests',
      ]);
    });
  });

  describe('the head a person gets', () => {
    it("the pull request's latest push is the head", () => {
      assert.deepEqual(
        headOf([
          stored(
            eventBuilders['step.started']({
              at,
              batchId: '1-1',
              stepId: 'green',
              attempt: 1,
              ...greenRead(GREEN_READ),
            }),
          ),
          stored(
            eventBuilders['effect.applied']({ key: pushOf(1), result: pushResult(FIRST_PUSH) }),
          ),
          stored(
            eventBuilders['effect.applied']({ key: pushOf(2), result: pushResult(SECOND_PUSH) }),
          ),
        ]),
        { head: SECOND_PUSH, headFrom: 'pull request' },
      );
    });

    it('with no pull request, the commit the green step read last is the head, in the worktree it read it in', () => {
      assert.deepEqual(
        headOf([
          stored(
            eventBuilders['step.started']({
              at,
              batchId: '1-1',
              stepId: 'green',
              attempt: 1,
              ...greenRead(FIRST_PUSH, 'green-1'),
            }),
          ),
          stored(
            eventBuilders['step.started']({
              at,
              batchId: '1-1',
              stepId: 'green',
              attempt: 2,
              ...greenRead(GREEN_READ, 'green-2'),
            }),
          ),
        ]),
        { head: GREEN_READ, headFrom: 'green', headTree: 'green-2' },
      );
    });

    it("a later round's push is the head even when its event comes first", () => {
      assert.deepEqual(
        headOf([
          stored(
            eventBuilders['effect.applied']({ key: pushOf(2), result: pushResult(SECOND_PUSH) }),
          ),
          stored(
            eventBuilders['effect.applied']({ key: pushOf(1), result: pushResult(FIRST_PUSH) }),
          ),
        ]),
        { head: SECOND_PUSH, headFrom: 'pull request' },
      );
    });

    it('an effect of the batch that is no push gives no head, whatever its result holds', () => {
      const opened = stored(
        eventBuilders['effect.applied']({
          key: effectKey.encode({ batchId: '1-1', effect: 'pull_request' }),
          result: pushResult(FIRST_PUSH),
        }),
      );
      assert.deepEqual(headOf([opened]), {});
    });

    it('a batch with neither has no head', () => {
      assert.deepEqual(
        headOf([
          stored(
            eventBuilders['step.started']({
              at,
              batchId: '1-1',
              stepId: 'implement',
              attempt: 1,
              ...session('s'),
            }),
          ),
        ]),
        {},
      );
    });
  });

  describe('the changes outside the allowed paths', () => {
    it("a folder entry holds its files, never a sibling that starts with the folder's name", () => {
      assert.deepEqual(outsidePaths(['src/a.mjs', 'srcx/a.mjs', 'src'], ['src/']), [
        'srcx/a.mjs',
        'src',
      ]);
    });

    it('any other entry holds only that one file', () => {
      assert.deepEqual(outsidePaths(['README.md', 'README.md.bak', 'README.md/x'], ['README.md']), [
        'README.md.bak',
        'README.md/x',
      ]);
    });

    it("the Maltster's test map is never outside: it is Foedrum's file, not the order's", () => {
      assert.deepEqual(outsidePaths([TEST_MAP_PATH, 'package.json'], ['src/']), ['package.json']);
    });
  });

  it('the hidden tests passed on exit 0, failed on another code, and timed out with none', () => {
    assert.deepEqual(
      [hiddenOf(0), hiddenOf(1), hiddenOf(null, 'timed-out')],
      ['passed', 'failed', 'timed out'],
    );
  });

  it('hidden tests killed for their output, or that could not start, failed: they did not time out', () => {
    assert.deepEqual([hiddenOf(null, 'too-much-output'), hiddenOf(null)], ['failed', 'failed']);
  });

  describe('the hidden tests run', () => {
    const TESTS = ['test/hidden/slug.test.mjs', 'test/hidden/a.test.mjs'];
    const LINE = 'node --test test/hidden/a.test.mjs test/hidden/slug.test.mjs';
    /** A process runner that starts nothing: it keeps each call and answers with `result`. */
    const recording = (
      result: ExecResult = { exitCode: 0, stdout: '', stderr: '', output: 'ok 1' },
    ) => {
      const calls: { file: string; args: readonly string[]; options: ExecOptions }[] = [];
      const exec = async (file: string, args: readonly string[], options: ExecOptions) => {
        calls.push({ file, args, options });
        return result;
      };
      return { calls, exec };
    };
    const linux = (exec: ReturnType<typeof recording>['exec'], bwrap?: string) => ({
      exec,
      platform: 'linux' as const,
      home: '/home/ann',
      realPath: (path: string) => path,
      gitDirOf: () => undefined,
      findBwrap: () => bwrap,
    });

    it('the hidden tests run as a check line through the sandboxed runner, with no network', async () => {
      const { calls, exec } = recording();
      const ran = await runHiddenTests(linux(exec, '/usr/bin/bwrap'), '/runs/hidden', TESTS, {});
      assert.deepEqual(ran, { hidden: 'passed', output: 'ok 1' });
      assert.equal(calls.length, 1);
      assert.equal(calls[0]?.file, '/usr/bin/bwrap');
      assert.deepEqual(calls[0]?.args.slice(-3), ['/bin/sh', '-c', LINE]);
      assert.ok(calls[0]?.args.includes('--unshare-net'));
      assert.ok(!calls[0]?.args.includes('--info-fd'));
      assert.equal(calls[0]?.options.timeoutMs, 120_000);
    });

    it('on native Windows the hidden tests run their line unsandboxed, as a check step does', async () => {
      const { calls, exec } = recording();
      await runHiddenTests({ exec, platform: 'win32' }, 'C:\\runs\\hidden', TESTS, { A: '1' });
      assert.equal(calls.length, 1);
      assert.equal(calls[0]?.file, LINE);
      assert.deepEqual(calls[0]?.args, []);
      assert.equal(calls[0]?.options.shell, true);
      assert.equal(calls[0]?.options.cwd, 'C:\\runs\\hidden');
    });

    it("a sandbox that cannot start stops the Flight with its own line: it is no brewer's failure", async () => {
      const { calls, exec } = recording();
      await assert.rejects(
        runHiddenTests(linux(exec), '/runs/hidden', TESTS, {}),
        /bubblewrap \(bwrap\) is not on PATH/,
      );
      assert.equal(calls.length, 0);
    });

    it("the hidden tests get a check step's environment: the PATH kept, no token", async () => {
      const { calls, exec } = recording();
      const env = { PATH: '/usr/bin', GH_TOKEN: 'a-token', NODE_TEST_CONTEXT: 'child-v8' };
      await runHiddenTests(linux(exec, '/usr/bin/bwrap'), '/runs/hidden', TESTS, env);
      const given = calls[0]?.options.env ?? {};
      assert.equal(given.PATH, '/usr/bin');
      assert.equal(given.GH_TOKEN, undefined);
      assert.equal(given.NODE_TEST_CONTEXT, undefined);
      assert.equal(given.npm_config_ignore_scripts, 'true');
    });

    it("a line whose shell cannot find node stops the Flight: exit 127 is the harness's", async () => {
      const { exec } = recording({
        exitCode: 127,
        stdout: '',
        stderr: '/bin/sh: 1: node: not found\n',
        output: '/bin/sh: 1: node: not found\n',
      });
      await assert.rejects(
        runHiddenTests(linux(exec, '/usr/bin/bwrap'), '/runs/hidden', TESTS, {}),
        /node: not found/,
      );
    });

    it("hidden tests a signal ended failed: the brewer's code crashed them", async () => {
      const { exec } = recording({
        exitCode: null,
        signal: 'SIGABRT',
        stdout: '',
        stderr: '',
        output: 'FATAL ERROR: heap out of memory',
      });
      const ran = await runHiddenTests(linux(exec, '/usr/bin/bwrap'), '/runs/hidden', TESTS, {});
      assert.equal(ran.hidden, 'failed');
    });

    it('hidden tests their deadline killed timed out, and the Flight goes on', async () => {
      const { exec } = recording({
        exitCode: null,
        killed: 'timed-out',
        stdout: '',
        stderr: '',
        output: 'still running',
      });
      const ran = await runHiddenTests(linux(exec, '/usr/bin/bwrap'), '/runs/hidden', TESTS, {});
      assert.equal(ran.hidden, 'timed out');
    });

    it('hidden tests killed for their output failed, and the Flight goes on', async () => {
      const { exec } = recording({
        exitCode: null,
        killed: 'too-much-output',
        stdout: '',
        stderr: '',
        output: 'x',
      });
      const ran = await runHiddenTests(linux(exec, '/usr/bin/bwrap'), '/runs/hidden', TESTS, {});
      assert.equal(ran.hidden, 'failed');
    });

    it("a record keeps the last 4096 characters of the hidden tests' output, where node sums up", async () => {
      const output = `${'a'.repeat(5000)}# pass 2\n# fail 0\n`;
      const { exec } = recording({ exitCode: 0, stdout: output, stderr: '', output });
      const ran = await runHiddenTests(linux(exec, '/usr/bin/bwrap'), '/runs/hidden', TESTS, {});
      assert.equal(ran.output, output.slice(-4096));
      assert.ok(ran.output.endsWith('# pass 2\n# fail 0\n'));
    });

    it('on native Windows the hidden tests run in a Job Object, and their result is read', async () => {
      const { calls, exec } = recording();
      const ran = await runHiddenTests({ exec, platform: 'win32' }, 'C:\\runs\\hidden', TESTS, {});
      assert.equal(calls[0]?.options.jobObject, true);
      assert.deepEqual(ran, { hidden: 'passed', output: 'ok 1' });
    });

    it('a hidden test path that is not a plain path is refused before anything runs', async () => {
      const { calls, exec } = recording();
      await assert.rejects(
        runHiddenTests(
          linux(exec, '/usr/bin/bwrap'),
          '/runs/hidden',
          ['test/hidden/$(id).test.mjs'],
          {},
        ),
        /test\/hidden\/\$\(id\)\.test\.mjs/,
      );
      assert.equal(calls.length, 0);
    });
  });

  describe('the hidden tests laid over the head', () => {
    const CLONE = join('runs', 'hidden');
    const TESTS = { 'test/hidden/b.test.mjs': 'b', 'test/hidden/a.test.mjs': 'a' };
    /** A file system whose links are `links`, by path; it keeps every write. */
    const io = (links: readonly string[]) => {
      const written: string[] = [];
      return {
        written,
        isLink: (path: string) => links.includes(path),
        write: (path: string, text: string) => {
          written.push(`${path}=${text}`);
        },
      };
    };

    it('with no link in the head the hidden tests are written over it', () => {
      const fs = io([]);
      layHiddenTests(CLONE, TESTS, fs);
      assert.deepEqual(fs.written.sort(), [
        `${join(CLONE, 'test', 'hidden', 'a.test.mjs')}=a`,
        `${join(CLONE, 'test', 'hidden', 'b.test.mjs')}=b`,
      ]);
    });

    it("a link on a hidden test's folder in the head stops the Flight, and nothing is written", () => {
      const fs = io([join(CLONE, 'test', 'hidden')]);
      assert.throws(() => layHiddenTests(CLONE, TESTS, fs), /link at test\/hidden\b/);
      assert.deepEqual(fs.written, []);
    });

    it('a hidden test file the head holds as a link stops the Flight, and nothing is written', () => {
      const fs = io([join(CLONE, 'test', 'hidden', 'b.test.mjs')]);
      assert.throws(() => layHiddenTests(CLONE, TESTS, fs), /link at test\/hidden\/b\.test\.mjs/);
      assert.deepEqual(fs.written, []);
    });
  });

  describe("a run's record", () => {
    const step = { batchId: '1-1', attempt: 1, at };
    const events = [
      eventBuilders['step.started']({ ...step, stepId: 'implement', ...session('impl') }),
      eventBuilders['step.finished']({
        ...step,
        stepId: 'implement',
        outcome: succeeded,
        usage: usage(10),
        // The record reads only these of a receipt.
        receipt: { turns: 4, durationMs: 2_000 } as Receipt,
      }),
      eventBuilders['step.started']({ ...step, stepId: 'correctness', ...session('taste') }),
      eventBuilders['step.finished']({
        ...step,
        stepId: 'correctness',
        outcome: succeeded,
        usage: usage(5),
        receipt: { turns: 2, durationMs: 1_000 } as Receipt,
      }),
      eventBuilders['step.started']({ ...step, stepId: 'green', ...greenRead(GREEN_READ) }),
      eventBuilders['step.finished']({ ...step, stepId: 'green', outcome: succeeded }),
      eventBuilders['batch.on_tap']({ batchId: '1-1', pullRequests: [] }),
    ].map(stored);
    const asked = () => askedModels(SHIPPED, NIP);

    it('holds how the batch ended, its head, each step and the models each brewer step named', () => {
      const read = flightRecordOf(
        events,
        SHIPPED,
        asked(),
        transcripts({ impl: 'claude-sonnet-5-5', taste: 'claude-sonnet-5-6' }),
      );
      assert.equal(read.ended, 'on_tap');
      assert.equal(read.flight.head, GREEN_READ);
      assert.equal(read.flight.headFrom, 'green');
      assert.deepEqual(
        read.flight.steps.map(({ stepId, attempts, turns }) => [stepId, attempts, turns]),
        [
          ['implement', 1, 4],
          ['correctness', 1, 2],
          ['green', 1, 0],
        ],
      );
      assert.deepEqual(read.flight.models, {
        implement: ['claude-sonnet-5-5'],
        correctness: ['claude-sonnet-5-6'],
      });
      assert.equal(read.flight.unreadable, undefined);
    });

    it("marks a dry run's record as one, and a real Flight's not at all (ADR 0416)", () => {
      const read = (dryRun: boolean) =>
        flightRecordOf(
          events,
          { ...SHIPPED, dryRun },
          asked(),
          transcripts({ impl: 'claude-sonnet-5-5', taste: 'claude-sonnet-5-6' }),
        ).flight;
      assert.equal(read(true).dryRun, true);
      assert.equal('dryRun' in read(false), false);
    });

    it('says which transcript could not be found', () => {
      const read = flightRecordOf(
        events,
        SHIPPED,
        asked(),
        transcripts({ impl: 'claude-sonnet-5-5' }),
      );
      assert.match(read.flight.unreadable ?? '', /correctness 1/);
    });
  });

  describe('a run that measured nothing', () => {
    it('a run with no head measured nothing', () => {
      const { head: _, headFrom: __, ...flight } = record('post-slugs', 1).flight;
      assert.match(flightFailure({ ended: 'stuck: blocked', flight }) ?? '', /stuck: blocked/);
    });

    it('a run whose hidden tests failed measured the code all the same', () => {
      assert.equal(flightFailure(record('post-slugs', 1, { hidden: 'failed' })), undefined);
    });
  });

  describe('the model stop', () => {
    const asked = () => askedModels(swapped('claude-opus-5-5'), NIP);

    it('a swapped step on another model stops the Flight', () => {
      const stop = flightStop(
        record('post-slugs', 1, { models: { implement: ['claude-sonnet-5-5'] } }),
        asked(),
      );
      assert.match(stop ?? '', /implement.*claude-sonnet-5-5.*claude-opus-5-5/);
    });

    it("a step left as it ships stops the Flight on a model outside its level's family", () => {
      const stop = flightStop(
        record('post-slugs', 1, { models: { gauge: ['claude-haiku-5-5'] } }),
        asked(),
      );
      assert.match(stop ?? '', /gauge.*claude-haiku-5-5.*sonnet/);
    });

    it('a transcript that cannot say stops the Flight', () => {
      const stop = flightStop(
        record('post-slugs', 1, { unreadable: 'map 1: its transcript could not be found' }),
        asked(),
      );
      assert.match(stop ?? '', /map 1/);
    });

    it('a dated snapshot of the id asked for and the families asked for go on', () => {
      const models = { implement: ['claude-opus-5-5-20261101'], gauge: ['claude-sonnet-5-5'] };
      assert.equal(flightStop(record('post-slugs', 1, { models }), asked()), undefined);
    });
  });

  it('the next run goes order by order, run by run, and brews a run that measured nothing once more', () => {
    const { head: _, ...noHead } = record('b', 1).flight;
    const records = [record('b', 2), { ...record('b', 1), flight: noHead }, record('a', 1)];
    assert.deepEqual(nextFlightRun(records, 2, ['a', 'b']), { setup: 'a', run: 2, retry: false });
    const more = [...records, record('a', 2)];
    assert.deepEqual(nextFlightRun(more, 2, ['a', 'b']), { setup: 'b', run: 1, retry: true });
    assert.equal(
      nextFlightRun([...more, record('b', 1, {}, { retry: true })], 2, ['a', 'b']),
      undefined,
    );
  });

  it('the table leaves a run that measured nothing out of its counts and lists it as failed', () => {
    const { head: _, ...noHead } = record('post-slugs', 2).flight;
    const table = flightTable([
      record('post-slugs', 1),
      { ...record('post-slugs', 2), ended: 'stuck: blocked', flight: noHead },
    ]);
    assert.match(
      table,
      /^\| post-slugs \| 1 \| 1 of 1 \| on tap 1 of 1 \| 0 \| 19 \| 2 \| 3 \| 4 \| 10 \| 20 s \|$/m,
    );
    assert.match(
      table,
      /^Failed: post-slugs run 2: the batch ended stuck: blocked before it left a head$/m,
    );
  });

  it("the table shows each order's hidden tests passed, how its runs ended, runs outside its paths, tokens and time", () => {
    const table = flightTable([
      record('quiz-rank', 1, { hidden: 'failed', outside: ['package.json'] }),
      record('post-slugs', 1),
      record('quiz-rank', 2),
      record('post-slugs', 2, { hidden: 'timed out' }),
    ]);
    const rows = table
      .split('\n')
      .filter((line) => line.startsWith('| post-slugs') || line.startsWith('| quiz-rank'));
    assert.deepEqual(rows, [
      '| quiz-rank | 2 | 1 of 2 | on tap 2 of 2 | 1 | 38 | 4 | 6 | 8 | 20 | 40 s |',
      '| post-slugs | 2 | 1 of 2 | on tap 2 of 2 | 0 | 38 | 4 | 6 | 8 | 20 | 40 s |',
    ]);
  });

  it('the table heads its columns with the ending and the tokens split into output, cache read, cache write and fresh input', () => {
    const [header, divider] = flightTable([record('post-slugs', 1)]).split('\n');
    assert.equal(
      header,
      '| Order | Runs | Hidden tests passed | Ended | Outside its paths | Tokens | Output | Cache read | Cache write | Fresh input | Brewers |',
    );
    assert.equal(divider, `|${'---|'.repeat(11)}`);
  });

  it("the table splits an order's tokens over its runs and steps by kind, beside their sum", () => {
    const step = (stepId: string, inputTokens: number, factor: number) => ({
      stepId,
      attempts: 1,
      usage: {
        inputTokens,
        outputTokens: 20 * factor,
        cacheReadTokens: 300 * factor,
        cacheWriteTokens: 4000 * factor,
      },
      turns: 4,
      durationMs: 5_000,
    });
    const table = flightTable([
      record('quiz-rank', 1, { steps: [step('implement', 1, 1), step('gauge', 2, 1)] }),
      record('quiz-rank', 2, { steps: [step('implement', 10, 10)] }),
    ]);
    // Input 1 + 2 + 10, output 20 + 20 + 200, cache reads 300 + 300 + 3000, cache writes 4000 + 4000 + 40000.
    assert.match(
      table,
      /^\| quiz-rank \| 2 \| 2 of 2 \| on tap 2 of 2 \| 0 \| 51853 \| 240 \| 3600 \| 48000 \| 13 \| 15 s \|$/m,
    );
  });

  it('the table counts how many runs of an order ended each way, stuck whatever the reason', () => {
    const table = flightTable([
      record('quiz-rank', 1, { headFrom: 'green' }, { ended: 'stuck: blocked' }),
      record('quiz-rank', 2, {}, { ended: 'on_tap' }),
      record('quiz-rank', 3, { headFrom: 'green' }, { ended: 'stuck: plan_review' }),
      record('quiz-rank', 4, {}, { ended: 'cancelled' }),
    ]);
    const cell = table.split('\n').find((line) => line.startsWith('| quiz-rank |'));
    assert.equal(cell?.split(' | ')[3], 'on tap 1 of 4, cancelled 1 of 4, stuck 2 of 4');
  });

  it("the table counts a run's ending only for the runs that measured something", () => {
    const { head: _, headFrom: __, ...noHead } = record('quiz-rank', 3).flight;
    const table = flightTable([
      record('quiz-rank', 1),
      record('quiz-rank', 2, { headFrom: 'green' }, { ended: 'stuck: blocked' }),
      { ...record('quiz-rank', 3), ended: 'stuck: blocked', flight: noHead },
    ]);
    assert.match(table, /^\| quiz-rank \| 2 \| 2 of 2 \| on tap 1 of 2, stuck 1 of 2 \| /m);
  });

  it("the table shows a stuck run that left a commit green read beside its hidden tests' score", () => {
    const table = flightTable([
      record('shelf-tags', 1, { headFrom: 'green' }, { ended: 'stuck: blocked' }),
    ]);
    assert.match(
      table,
      /^\| shelf-tags \| 1 \| 1 of 1 \| stuck 1 of 1 \| 0 \| 19 \| 2 \| 3 \| 4 \| 10 \| 20 s \|$/m,
    );
  });

  it('the table scores a stuck run on the commit green read, as ADR 0409 says, all the same', () => {
    const table = flightTable([
      record('shelf-tags', 1, { headFrom: 'green' }, { ended: 'stuck: blocked' }),
    ]);
    assert.match(table, /^\| shelf-tags \| 1 \| 1 of 1 \| /m);
  });

  describe('its command line', () => {
    it('reads the options it was given as parseArgs does', () => {
      const read = flightArgsOf(['--recipe', 'pint', '--runs', '2', '--dry-run']);
      assert.equal(read.kind, 'values');
      assert.deepEqual(read.kind === 'values' ? { ...read.values } : undefined, {
        recipe: 'pint',
        runs: '2',
        'dry-run': true,
      });
    });

    for (const option of ['recipe', 'brewer', 'model', 'effort', 'runs']) {
      it(`refuses --${option} with no value in one line, not a thrown error`, () => {
        const read = flightArgsOf(['--recipe', 'pint', `--${option}`]);
        assert.deepEqual(read, { kind: 'refused', message: `--${option} needs a value` });
      });
    }

    it('refuses a lone option missing its value', () => {
      assert.deepEqual(flightArgsOf(['--runs']), {
        kind: 'refused',
        message: '--runs needs a value',
      });
    });
  });
});
