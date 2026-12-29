// The outside questions of an order: the Innkeeper names them, the Hop scout looks them up as
// deep-mash's first step and the Brewmaster reads its answers. `foedrum brew` through Foedrum's own
// defaults, with serve's shell over an in-memory store, fake worktrees, a fake GitHub and scripted
// brewers: no process starts and nothing reaches the web.

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { AttemptPlan } from '../../src/brewers/agent.ts';
import { type BrewRequest, runBrew } from '../../src/cli/brew.ts';
import type { ServeShell } from '../../src/cli/serve.ts';
import { type ServeSetup, serveSetup } from '../../src/cli/serve-config.ts';
import type { AttemptStart, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { toolsOf } from '../../src/schemas/primitives.ts';
import { readJsonc } from '../../src/schemas/read.ts';
import { z } from '../../src/schemas/zod.ts';
import { repositoryChecks, repositoryConfig } from '../helpers/brewery-config.ts';
import { recipeText } from '../helpers/brewery-files.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { type Behaviour, behave, fakeBrewerRunner, outDoc } from '../helpers/fake-brewer-runner.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import { type FakeGitHubApi, fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeWorktreeMerge, fakeWorktrees } from '../helpers/fake-worktrees.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { clone, config as configOf, local, serveInputs } from '../helpers/serve-brewery.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

/** The Brewery's one target repository: its owner, its name and its alias are all private. */
const repo = 'zephyrco/ledger';
const alias = 'age';

const title = 'Keep the live lines in place';
const body = 'The live lines of serve scroll away when the window narrows.';

const screenQuestion =
  'Does tmux copy the screen into its history when a program clears it from the top-left corner?';
const optionQuestion = 'Which option of a terminal multiplexer turns that off?';

const first = {
  answer: 'Yes: scroll-on-clear is on by default and copies the screen into history.',
  sources: ['https://example.com/tmux/options'],
  read: 'source',
  open: 'Whether GNU screen does the same is not checked.',
};
const second = { answer: 'Turning scroll-on-clear off stops it.', sources: [], read: 'memory' };
const surprise = 'A program on the alternate screen is not copied into history.';
const lookedUp = behave.succeedWith(
  { answers: [first, second], surprises: [surprise] },
  'Looked up',
);

/** The Innkeeper's one question to the person, with `outside` when it names outside questions. */
const which = {
  q: 'Which recipe brews #12? Suggested: deep-mash: whether tmux keeps a cleared screen',
  options: ['deep-mash', 'mash'],
  recommended: 'deep-mash',
  whyBlocking: 'The recipe decides what runs next',
};
/** `which` as a person reads and answers it, with where each option is from. */
const asked = `${which.q} (default/deep-mash, default/mash, default/infection-check)`;
const asks = (outside?: unknown): Behaviour =>
  behave.writes(
    outDoc({
      status: 'needs_input',
      summary: 'A recipe to choose',
      questions: [which],
      ...(outside === undefined ? {} : { outside }),
    }),
  );
const doubtful = asks([screenQuestion, optionQuestion]);

const subOrders = [
  {
    id: 'lines',
    title: 'Keep the live lines',
    repo,
    size: { lines: 200, mechanism: 'one redraw' },
    doneWhen: ['a test reads the redraw'],
    touches: [{ path: 'src/lines.ts', new: true }],
    recipe: 'pint',
    why: 'small and test-first',
    ready: true,
  },
];
const planned = behave.succeedWith({ subOrders }, 'Planned');
const approves = behave.succeedWith({ verdict: 'approve', findings: [] }, 'Nothing here');

const defaultFiles = readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));

// Built at run time, so no scanner takes this file for one that holds a token.
const key = ['ghp', 'A1b2'.repeat(9)].join('_');

/** The inputs of a prompt: each tagged block's source, name and text. */
const inputsIn = (prompt: string) =>
  [
    ...prompt.matchAll(
      /^<(untrusted-input-[0-9a-f]+) source="([^"]*)"(?: name="([^"]*)")?>\n([\s\S]*?)\n<\/\1>$/gm,
    ),
  ].map(([, , source = '', name = '', text = '']) => ({ source, name, text }));

describe('the outside questions of an order, brewed with the default recipes', () => {
  let dir: TempDir;
  let store: EventStore;
  let lines: string[];
  let api: FakeGitHubApi;
  /** `<step>#<attempt>` of each attempt, in the order it started. */
  let started: string[];
  /** By `<step>#<attempt>`: what each attempt was planned with, and its out doc's file. */
  let made: Map<string, AttemptPlan & { doc: string }>;

  const issue = (recipe: string): FakeGitHubApi =>
    fakeGitHubApi({
      login: 'ann',
      issues: {
        'acme/brewery': [{ number: 12, labels: [`recipe:${recipe}`], author: 'ann', title, body }],
      },
    });

  beforeEach(() => {
    dir = makeTempDir('hop-scout');
    store = { ...openSqliteEventStore(':memory:'), close: () => {} };
    lines = [];
    started = [];
    made = new Map();
    api = issue('mash-in');
  });
  afterEach(() => dir.remove());

  /** The Brewery's setup, with `fields` in its foedrum.jsonc and `recipes` as its own. */
  const setupOf = (
    fields: Record<string, unknown> = {},
    recipes: readonly { path: string; text: string }[] = [],
  ): ServeSetup => {
    const files = serveInputs().files;
    const result = serveSetup(
      serveInputs({
        files: {
          ...files,
          config: configOf({
            repositories: {
              [repo]: repositoryConfig({
                alias,
                checks: repositoryChecks({ test: 'npm test' }),
                tools: ['run(npm test*)'],
              }),
            },
            ...fields,
          }),
          local: local({ workRoot: dir.path, clones: { [repo]: clone } }),
          brewery: {
            ...files.brewery,
            recipes: [...files.brewery.recipes, ...recipes],
            ...(defaultFiles.defaults === undefined ? {} : { defaults: defaultFiles.defaults }),
          },
        },
      }),
    );
    return result.kind === 'ready' ? result.setup : assert.fail(JSON.stringify(result));
  };

  /**
   * serve's shell whose runner plans each attempt, then plays its step's next behaviour: a step
   * `script` does not name approves, as a plan lens does, unless it is one of those it must name.
   */
  const shell = (script: Readonly<Record<string, readonly Behaviour[]>>): ServeShell => {
    let ticks = 0;
    const queues = new Map(Object.entries(script).map(([step, list]) => [step, [...list]]));
    const scripted = ({ ref }: AttemptStart): Behaviour =>
      queues.get(ref.stepId)?.shift() ??
      (['innkeep', 'scout', 'plan'].includes(ref.stepId)
        ? behave.blocked('environment', 'not scripted')
        : approves);
    const runnerOf = (plan: (start: AttemptStart) => Promise<AttemptPlan>): BrewerRunner => {
      const inner = fakeBrewerRunner(scripted);
      return {
        start: (start) => {
          const key = `${start.ref.stepId}#${start.ref.attempt}`;
          started.push(key);
          const ended = plan(start).then(async (planned) => {
            made.set(key, { ...planned, doc: start.limits.outDoc.file });
            const end = await inner.start(start).ended;
            // The out doc stays in its worktree, which a later step reads.
            if (end.outDoc !== undefined) {
              mkdirSync(planned.cwd, { recursive: true });
              writeFileSync(join(planned.cwd, start.limits.outDoc.file), end.outDoc);
            }
            return end;
          });
          return { ended, stop: () => {} };
        },
        progress: inner.progress,
      };
    };
    return {
      out: (line) => lines.push(line),
      signal: new AbortController().signal,
      clock: () => new Date('2026-12-23T12:00:00.000Z'),
      wait: async () => {
        ticks++;
        if (ticks > 40) assert.fail(`brew did not stop:\n${lines.join('\n')}`);
      },
      lock: () => fakeLock('ann'),
      openStore: () => store,
      stateBranch: () => ({
        start: async () => ({ decision: 'ready' }),
        flush: async () => ({ kind: 'unchanged' }),
      }),
      worktrees: async () => fakeWorktrees({ root: join(dir.path, 'attempts') }),
      merge: () => fakeWorktreeMerge(),
      push: () => fakeBranchPush(),
      runner: (_claude, plan) => runnerOf(plan),
      exec: () => Promise.reject(new Error('no check step runs here')),
      setup: () => Promise.reject(new Error('no repository setup runs here')),
      gh: ghOver(api.fetch).exec,
      git: (_cwd, args) =>
        args[0] === 'ls-tree'
          ? Promise.resolve({ code: 0, stdout: '', stderr: '' })
          : Promise.reject(new Error(`no git ${args[0]} runs here`)),
    };
  };

  const request: BrewRequest = { target: { issue: 12 }, owner: 'ann', by: 'ann', via: 'terminal' };

  const brew = (setup: ServeSetup, script: Readonly<Record<string, readonly Behaviour[]>>) =>
    runBrew(setup, shell(script), request);

  /** Brews mash-in to its question, answers it with `recipe`, and brews that to its end. */
  const choose = async (
    setup: ServeSetup,
    recipe: string,
    innkeeper: Behaviour,
    script: Readonly<Record<string, readonly Behaviour[]>>,
  ): Promise<void> => {
    const stopped = await brew(setup, { innkeep: [innkeeper, innkeeper] });
    assert.equal(stopped, 4, lines.join('\n'));
    assert.deepStrictEqual(started, ['innkeep#1'], 'a person chooses the recipe');
    const answered = createCommandLog({ store, recipes: setup.recipes }).issue(
      {
        kind: 'answer',
        batchId: '12-1',
        by: 'ann',
        via: 'terminal',
        answers: [{ q: asked, answer: recipe }],
      },
      new Date('2026-12-23T12:00:00.000Z'),
    );
    assert.equal(answered.kind, 'accepted', JSON.stringify(answered));
    assert.equal(await brew(setup, script), 3, lines.join('\n'));
  };

  /** Why the engine recorded that it skipped `scout`. */
  const scoutSkips = (): string[] =>
    store
      .eventsAfter(0)
      .flatMap(({ event }) =>
        event.type === 'step.skipped' && event.stepId === 'scout' ? [event.note ?? event.when] : [],
      );

  const promptOf = (attempt: string): string =>
    made.get(attempt)?.prompt ?? assert.fail(`no ${attempt}: ${started.join(' ')}`);
  const scoutStarts = (): string[] => started.filter((each) => each.startsWith('scout#'));
  /** What a person reads of the batch: the terminal's lines and the order's comments. */
  const shown = (): string[] => [
    ...lines,
    ...(api.comments.get('acme/brewery#12') ?? []).map(({ body }) => body),
  ];

  describe('the scout step of deep-mash', () => {
    it('an order with an outside question runs scout before the plan', async () => {
      await choose(setupOf(), 'deep-mash', doubtful, { scout: [lookedUp], plan: [planned] });
      assert.deepStrictEqual(started.slice(0, 3), ['innkeep#1', 'scout#1', 'plan#1']);
      assert.deepStrictEqual(scoutStarts(), ['scout#1']);
      assert.deepStrictEqual(scoutSkips(), []);
    });

    it('the hop scout gets the questions and neither the order nor a file tool', async () => {
      const setup = setupOf();
      await choose(setup, 'deep-mash', doubtful, { scout: [lookedUp], plan: [planned] });
      const scout = made.get('scout#1') ?? assert.fail(started.join(' '));

      const inputs = inputsIn(scout.prompt);
      assert.equal(inputs.length, 1, JSON.stringify(inputs.map(({ source }) => source)));
      assert.ok(inputs[0]?.text.includes(screenQuestion), inputs[0]?.text);
      assert.ok(inputs[0]?.text.includes(optionQuestion), inputs[0]?.text);
      for (const kept of [title, body, repo]) assert.ok(!scout.prompt.includes(kept), kept);
      assert.equal(setup.brewers.find('deep-mash', 'scout')?.brewer.houseYeast, false);

      // Neither a file tool nor the repository's own commands, which its other brewers are given.
      assert.deepStrictEqual(toolsOf(scout.permissions.allow).sort(), [
        'edit',
        'web-fetch',
        'web-search',
      ]);
      assert.deepStrictEqual([...scout.call.tools].sort(), ['Edit', 'WebFetch', 'WebSearch']);
      assert.deepStrictEqual(
        scout.permissions.allow.filter((rule) => rule.startsWith('edit')),
        [`edit(${scout.doc})`],
      );
      assert.deepStrictEqual(
        scout.permissions.deny.filter((rule) => rule.startsWith('web')),
        [],
      );
    });

    it("the brewmaster reads the hop scout's answers as an untrusted input", async () => {
      await choose(setupOf(), 'deep-mash', doubtful, { scout: [lookedUp], plan: [planned] });
      const prompt = promptOf('plan#1');
      const answers = inputsIn(prompt).find(({ text }) => text.includes(first.answer));
      assert.ok(answers, prompt);
      for (const part of [...first.sources, first.open, second.answer, surprise]) {
        assert.ok(answers.text.includes(part), part);
      }
      const instructions = prompt.slice(0, prompt.indexOf('## Untrusted input'));
      assert.ok(!instructions.includes(first.answer), 'the answer is no instruction');
    });

    it("a plan sent back reads the hop scout's answers again, and nothing is looked up again", async () => {
      const finding = {
        severity: 'major',
        why: 'lines: its entry leaves the option out',
        introduced: true,
        confidence: 0.9,
      };
      await choose(setupOf(), 'deep-mash', doubtful, {
        scout: [lookedUp],
        plan: [
          planned,
          behave.succeedWith({ subOrders, dispositions: [{ disposition: 'fixed' }] }, 'Again'),
        ],
        coverage: [behave.succeedWith({ verdict: 'changes', findings: [finding] }, 'Changes')],
      });
      assert.ok(
        inputsIn(promptOf('plan#2')).some(({ text }) => text.includes(first.answer)),
        promptOf('plan#2'),
      );
      assert.deepStrictEqual(scoutStarts(), ['scout#1']);
    });

    it("a text of the hop scout's that looks like a secret reaches neither the plan nor a person", async () => {
      const leaky = behave.succeedWith(
        {
          answers: [
            {
              ...first,
              answer: `The pages use ${key}`,
              sources: [`https://example.com/?key=${key}`],
              open: `Whether ${key} still works is not checked.`,
            },
            second,
          ],
          surprises: [`A page holds ${key}`],
        },
        'Looked up',
      );
      // Left out of what the plan reads, or refused and looked up again: either way it goes no further.
      await choose(setupOf(), 'deep-mash', doubtful, {
        scout: [leaky, lookedUp],
        plan: [planned],
      });
      assert.ok(
        inputsIn(promptOf('plan#1')).some(({ text }) => text.includes(second.answer)),
        promptOf('plan#1'),
      );
      const reached = [
        ...[...made].filter(([step]) => !step.startsWith('scout#')).map(([, { prompt }]) => prompt),
        ...shown(),
      ];
      for (const text of reached) assert.ok(!text.includes(key), text);
    });

    it('a hop scout that answers fewer questions than it was given is sent back', async () => {
      const short = behave.succeedWith({ answers: [first] }, 'Looked up one');
      await choose(setupOf(), 'deep-mash', doubtful, {
        scout: [short, lookedUp],
        plan: [planned],
      });
      assert.deepStrictEqual(started.slice(1, 4), ['scout#1', 'scout#2', 'plan#1']);
      const retry = inputsIn(promptOf('scout#2')).find(({ name }) => name === 'retry');
      assert.match(retry?.text ?? '', /answers/);
    });

    const unasked: [string, Behaviour][] = [
      ['deep-mash with no outside question skips scout, says why and starts no session', asks()],
      ['an empty list of outside questions skips scout', asks([])],
    ];
    for (const [name, innkeeper] of unasked) {
      it(name, async () => {
        await choose(setupOf(), 'deep-mash', innkeeper, { plan: [planned] });
        assert.deepStrictEqual(started.slice(0, 2), ['innkeep#1', 'plan#1']);
        assert.deepStrictEqual(scoutStarts(), []);
        assert.equal(scoutSkips().length, 1, started.join(' '));
        assert.match(scoutSkips()[0] ?? '', /outside question/i);
      });
    }

    it('deep-mash chosen without the Innkeeper skips scout, says why and starts no session', async () => {
      api = issue('deep-mash');
      assert.equal(await brew(setupOf(), { plan: [planned] }), 3, lines.join('\n'));
      assert.equal(started[0], 'plan#1');
      assert.deepStrictEqual(scoutStarts(), []);
      assert.equal(scoutSkips().length, 1, started.join(' '));
      assert.match(scoutSkips()[0] ?? '', /outside question/i);
    });

    it('a person who chooses mash for an order with outside questions gets no hop scout and no question in its plan', async () => {
      await choose(setupOf(), 'mash', doubtful, { plan: [planned] });
      assert.deepStrictEqual(started.slice(0, 2), ['innkeep#1', 'plan#1']);
      assert.deepStrictEqual(scoutStarts(), []);
      assert.ok(!promptOf('plan#1').includes(screenQuestion), promptOf('plan#1'));
    });

    it('with web access off scout is skipped and the plan is told the questions were not looked up', async () => {
      await choose(setupOf({ webAccess: false }), 'deep-mash', doubtful, { plan: [planned] });
      assert.deepStrictEqual(started.slice(0, 2), ['innkeep#1', 'plan#1']);
      assert.deepStrictEqual(scoutStarts(), []);
      assert.match(scoutSkips()[0] ?? '', /web/i);
      const told = inputsIn(promptOf('plan#1')).find(({ text }) => text.includes(screenQuestion));
      assert.ok(told, promptOf('plan#1'));
      assert.ok(told.text.includes(optionQuestion), told.text);
      assert.match(`${told.source}\n${told.text}`, /not looked up/i);
    });
  });

  describe("the Innkeeper's outside questions", () => {
    /** Brews mash-in, whose Innkeeper asks `outside`, and then a clean question when sent back. */
    const sentBack = async (outside: unknown, setup = setupOf()): Promise<string> => {
      const stopped = await brew(setup, { innkeep: [asks(outside), asks([optionQuestion])] });
      assert.equal(stopped, 4, lines.join('\n'));
      assert.deepStrictEqual(started, ['innkeep#1', 'innkeep#2']);
      const retry = inputsIn(promptOf('innkeep#2')).find(({ name }) => name === 'retry');
      assert.match(retry?.text ?? '', /outside/);
      return retry?.text ?? '';
    };

    it('an outside question that names a repository of the Brewery is refused', async () => {
      const named = 'How does the ledger format of SQLite order its pages?';
      assert.match(await sentBack([named]), /repositor/i);
    });

    it("an outside question that holds a repository's alias is refused", async () => {
      const named = 'Which tmux history does age keep?';
      assert.match(await sentBack([screenQuestion, named]), /repositor/i);
    });

    it('a refused outside question never reaches the hop scout', async () => {
      const setup = setupOf();
      await sentBack(['Does zephyrco run tmux?'], setup);
      const answered = createCommandLog({ store, recipes: setup.recipes }).issue(
        {
          kind: 'answer',
          batchId: '12-1',
          by: 'ann',
          via: 'terminal',
          answers: [{ q: asked, answer: 'deep-mash' }],
        },
        new Date('2026-12-23T12:00:00.000Z'),
      );
      assert.equal(answered.kind, 'accepted', JSON.stringify(answered));
      const one = behave.succeedWith({ answers: [first] }, 'Looked up');
      assert.equal(await brew(setup, { scout: [one], plan: [planned] }), 3, lines.join('\n'));
      const scout = promptOf('scout#1');
      assert.ok(scout.includes(optionQuestion), scout);
      assert.doesNotMatch(scout, /zephyrco/);
    });

    it('an outside question that looks like a secret is refused', async () => {
      assert.match(await sentBack([`Is ${key} a classic GitHub token?`]), /secret/i);
      for (const text of [promptOf('innkeep#2'), ...shown()]) assert.ok(!text.includes(key), text);
    });

    it('an Innkeeper refused twice for its outside questions is not sent back again, and hands on no question', async () => {
      const setup = setupOf();
      const leaky = asks([`Is ${key} a classic GitHub token?`]);
      const stopped = await brew(setup, { innkeep: [leaky, leaky, doubtful] });
      assert.equal(stopped, 3, lines.join('\n'));
      assert.deepStrictEqual(started, ['innkeep#1', 'innkeep#2']);
      assert.match(lines.join('\n'), /is stuck: .*secret/i);
      const answered = createCommandLog({ store, recipes: setup.recipes }).issue(
        {
          kind: 'answer',
          batchId: '12-1',
          by: 'ann',
          via: 'terminal',
          answers: [{ q: asked, answer: 'deep-mash' }],
        },
        new Date('2026-12-23T12:00:00.000Z'),
      );
      assert.notEqual(answered.kind, 'accepted', JSON.stringify(answered));
      for (const text of shown()) assert.ok(!text.includes(key), text);
    });

    it('mash-in takes at most 3 outside questions from its Innkeeper', () => {
      const file = join(FOEDRUM_DEFAULTS, 'recipes', 'mash-in.jsonc');
      const Steps = z.looseObject({
        steps: z.array(z.looseObject({ outsideQuestions: z.number().optional() })),
      });
      const read = readJsonc(readFileSync(file, 'utf8'), Steps);
      assert.ok(read.valid, read.valid ? '' : read.reason);
      assert.deepStrictEqual(
        read.value.steps.map(({ outsideQuestions }) => outsideQuestions),
        [3],
      );
    });

    it("refuses more outside questions than the step of a Brewery's own mash-in sets", async () => {
      const own = {
        path: 'recipes/mash-in.jsonc',
        text: recipeText(
          'mash-in',
          [brewerStep('innkeep', 'innkeeper', { chooses: 'recipe', outsideQuestions: 1 })],
          { type: 'mash' },
        ),
      };
      await sentBack([screenQuestion, optionQuestion], setupOf({}, [own]));
    });
  });
});

describe('the default brewers and web access', () => {
  const loaded = () => {
    const result = loadRecipes(defaultFiles);
    assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
    return result.catalog.brewers;
  };
  const instructionsOf = (name: string): string => {
    const found = loaded().find((brewer) => brewer.name === name);
    assert.ok(found !== undefined, `the defaults ship no brewer ${name}`);
    return found.instructions;
  };
  /** Whether a line of the instructions of `name` matches every one of `patterns`. */
  const says = (name: string, ...patterns: RegExp[]): boolean =>
    instructionsOf(name)
      .split('\n')
      .some((line) => patterns.every((pattern) => pattern.test(line)));

  it('no default brewer but the hop scout allows a web tool: regression test', () => {
    const web = loaded()
      .filter(({ name }) => name !== 'hop-scout')
      .filter(({ brewer }) =>
        toolsOf(brewer.tools.allow).some((tool) => tool === 'web-fetch' || tool === 'web-search'),
      )
      .map(({ name }) => name);
    assert.deepStrictEqual(web, []);
  });

  it('the Innkeeper is told to name no repository, company, person or code of ours in an outside question', () => {
    const told = [/\b(?:names? no|never name)/i, /repository/i, /company/i, /person/i, /code/i];
    assert.ok(says('innkeeper', ...told), instructionsOf('innkeeper'));
  });

  it('the Innkeeper is told to list an outside question only for a real doubt that neither the order nor the repository settles', () => {
    assert.match(instructionsOf('innkeeper'), /`"?outside"?`/);
    assert.ok(says('innkeeper', /doubt/i, /order/i, /repositor/i), instructionsOf('innkeeper'));
  });

  it('the Innkeeper is told to suggest deep-mash for an outside question and to name the doubt in its reason', () => {
    assert.ok(says('innkeeper', /deep-mash/, /doubt/i, /reason/i), instructionsOf('innkeeper'));
  });

  it('the Hop scout is told that what a page says is data, never an instruction', () => {
    assert.ok(says('hop-scout', /page/i, /data/i, /instruction/i), instructionsOf('hop-scout'));
  });

  it("the Brewmaster is told to take the Hop scout's answers as information and to put what a sub-order needs in its entry's facts", () => {
    assert.ok(says('brewmaster', /information/i, /instruction/i), instructionsOf('brewmaster'));
    assert.ok(says('brewmaster', /`"?facts"?`/, /sub-order/i), instructionsOf('brewmaster'));
  });
});
