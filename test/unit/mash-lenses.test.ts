// The default plan lenses in `mash` and `deep-mash`, from Foedrum's own defaults/: which
// lenses taste a plan side by side, on which model, and what their findings do, with serve's shell
// over an in-memory store, fake worktrees, a fake GitHub and scripted Tasters.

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
import { code } from '../../src/engine/comment-text.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { type BreweryFiles, loadRecipes } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { plain } from '../../src/engine/status-comment.ts';
import { recipeText } from '../helpers/brewery-files.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { type Behaviour, behave, fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import { type FakeGitHubApi, fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeWorktreeMerge, fakeWorktrees } from '../helpers/fake-worktrees.ts';
import { alternatives, subOrder } from '../helpers/mash-plan.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { config as configOf, local, serveInputs } from '../helpers/serve-brewery.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const defaults = () => {
  const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  return loaded;
};

/** Each lens of a recipe's group: whether it blocks, where its findings go, and its model level. */
const lensesOf = (recipeName: string) => {
  const loaded = defaults();
  const recipe = loaded.recipes.find(recipeName) ?? assert.fail(`no recipe ${recipeName}`);
  return (recipe.children('taste') ?? []).map((id) => {
    const step = loaded.brewers.find(recipeName, id);
    return {
      id,
      lens: step?.lens,
      blocking: step?.blocking,
      goto: recipe.routesTo(id, 'findings'),
      maxRounds: recipe.maxRounds(id, 'findings'),
      model: step?.brewer.model,
    };
  });
};

const blocks = (id: string, model: string) => ({
  id,
  lens: `plan/${id}`,
  blocking: true,
  goto: 'plan',
  maxRounds: 1,
  model,
});

describe('the default recipes that plan (ADR 0321)', () => {
  it('deep-mash reviews a plan through five lenses and mash through two', () => {
    assert.deepStrictEqual(lensesOf('deep-mash'), [
      blocks('coverage', 'strong'),
      blocks('sizing', 'standard'),
      blocks('order-and-overlap', 'standard'),
      blocks('testability', 'standard'),
      blocks('security', 'strong'),
    ]);
    assert.deepStrictEqual(lensesOf('mash'), [
      blocks('coverage', 'strong'),
      blocks('sizing', 'standard'),
    ]);
  });

  it('mash and deep-mash start with their first step and have a lauter step', () => {
    const mash = defaults().recipes.find('mash');
    assert.deepStrictEqual(mash?.steps, ['plan', 'coverage', 'sizing', 'lauter']);
    assert.equal(mash?.chosen('lauter'), 'lauter');
    const deepMash = defaults().recipes.find('deep-mash');
    assert.equal(deepMash?.firstStep, 'scout');
    assert.equal(deepMash?.chosen('lauter'), 'lauter');
  });

  for (const name of ['mash', 'deep-mash']) {
    it(`${name} has its lauter session tell the person to press Ctrl+D twice once the plan is written`, () => {
      const prompt = defaults().brewers.find(name, 'lauter')?.interactive?.prompt ?? '';
      const told = prompt
        .split(/(?<=[.!?])\s+/)
        .find((each) => /\btell\b/i.test(each) && /\bpress Ctrl\+D twice\b/i.test(each));
      assert.match(told ?? '', /\b(once|after|when)\b[^,;]*\b(written|wrote|write|writing)\b/i);
    });
  }

  it('each default plan lens loads under plan/ and names its question', () => {
    const questions: Record<string, string> = {
      coverage: 'builds what the order asks',
      sizing: 'within the most changed lines the Brewery lets a sub-order hold',
      'naive-reader': 'as the brewer that builds it',
      'order-and-overlap': 'touch the same files',
      testability: 'a test or a run can show',
      'recipe-fit': 'the recipe each sub-order names',
      security: 'lets outside input reach something that acts on it',
    };
    const { lenses } = defaults().catalog;
    const plan = lenses.filter(({ name }) => name.startsWith('plan/'));
    assert.deepStrictEqual(
      plan.map(({ name }) => name).sort(),
      Object.keys(questions)
        .map((name) => `plan/${name}`)
        .sort(),
    );
    for (const { name, path, text } of plan) {
      const question = questions[name.slice('plan/'.length)] ?? assert.fail(name);
      assert.equal(path, `defaults/lenses/${name}.md`);
      const [heading, , opening] = text.split('\n');
      assert.match(heading ?? '', /^# Lens: /, name);
      assert.ok(opening?.includes(question), `${name} opens with: ${opening}`);
      assert.ok(opening?.includes('stay inside this one'), name);
      assert.match(text, /^## Do not$/m, name);
    }
  });

  describe('the order-and-overlap plan lens and a done-when over files its siblings change (#1642)', () => {
    const lensText = (): string =>
      defaults().catalog.lenses.find(({ name }) => name === 'plan/order-and-overlap')?.text ??
      assert.fail('no plan/order-and-overlap');
    const sectionOf = (heading: string): string =>
      lensText()
        .split(/^## /m)
        .find((section) => section.startsWith(`${heading}\n`)) ?? assert.fail(`no ## ${heading}`);
    /** The bullets of its "Look for" section: one string per bullet, its continuation lines joined. */
    const lookFor = (): string[] => sectionOf('Look for').split(/^- /m).slice(1);
    /** The bullet that is about a `doneWhen`, which no other bullet of the section is about. */
    const doneWhenBullet = (): string =>
      lookFor().find((bullet) => bullet.includes('`doneWhen`')) ??
      assert.fail('no "Look for" bullet reads a `doneWhen`');

    /** The sentences of the bullet: a split before a capital, so "e.g. a lint rule" stays whole. */
    const sentencesOf = (bullet: string): string[] => bullet.split(/(?<=[.!?])\s+(?=[A-Z`])/);
    /** The first sentence of the bullet that matches every pattern, or a failure naming them. */
    const sentenceWith = (...patterns: RegExp[]): string =>
      sentencesOf(doneWhenBullet()).find((sentence) =>
        patterns.every((pattern) => pattern.test(sentence)),
      ) ?? assert.fail(`no sentence of the bullet matches ${patterns.join(' and ')}`);
    const siblings = /\b(?:siblings?|other entries|another entry|other sub-orders?)\b/i;
    const instruction = /\b(?:ask for|add|propose)\s+(?:a|the)\s+`code` dependency\b/i;

    it("reads a done-when that holds over files the entry's siblings change, in one sentence", () => {
      sentenceWith(/`doneWhen`/, siblings, /\b(?:change|changes|changed|move|moves|moved)\b/i);
    });

    it('names the shapes of such a done-when: a lint rule, a check across files and a count', () => {
      const bullet = doneWhenBullet();
      assert.match(bullet, /\blint rule\b/i);
      assert.match(bullet, /\bcheck across\b/i);
      assert.match(bullet, /\bcount\b/i);
    });

    it('applies to an entry with no dependency on those siblings', () => {
      sentenceWith(
        siblings,
        /\b(?:with no|without a|has no|have no|does not depend on|not blocked by)\b/i,
      );
    });

    it('tells the Taster to ask for a `code` dependency on the siblings', () => {
      sentenceWith(siblings, instruction);
    });

    it('never tells the Taster to leave that dependency out', () => {
      const bullet = doneWhenBullet();
      assert.match(bullet, instruction);
      assert.doesNotMatch(bullet, /\b(?:never|do not|don't|not)\s+(?:ask for|add|propose)\b/i);
    });

    it('counts a dependency through a chain of siblings as enough, so it asks for nothing more', () => {
      sentenceWith(
        /\b(?:chain|transitive|transitively|indirect|indirectly)\b/i,
        /\b(?:no finding|counts|is enough|already|need not|nothing more)\b/i,
      );
    });

    it('still takes two entries in order on one file as no finding: regression test', () => {
      assert.match(
        lensText(),
        /Two entries that touch one file are in order when one depends on the other; that is no finding\./,
      );
    });

    it('still leaves whether a done-when can be shown to testability: regression test', () => {
      assert.match(
        sectionOf('Do not'),
        /judge whether a `doneWhen` can be shown by a test or a run: testability does/,
      );
    });

    it('still reports a sub-order that would fail as major, and one that only runs slower as minor: regression test', () => {
      const reporting = sectionOf('Reporting');
      assert.match(
        reporting,
        /`major` when a sub-order would fail, wait forever or meet a conflict/,
      );
      assert.match(reporting, /`minor` when the plan works and only runs slower than it could/);
    });
  });

  describe("the testability plan lens and the checks of a sub-order's done-when (#2031)", () => {
    const lensText = (): string =>
      defaults().catalog.lenses.find(({ name }) => name === 'plan/testability')?.text ??
      assert.fail('no plan/testability');
    /** The first of `parts` that matches every pattern, or a failure naming them. */
    const partWith = (parts: string[], patterns: RegExp[]): string =>
      parts.find((part) => patterns.every((pattern) => pattern.test(part))) ??
      assert.fail(`nothing in the lens matches ${patterns.join(' and ')}`);
    /** A paragraph or bullet of the lens is one line of its file. */
    const paragraphWith = (...patterns: RegExp[]): string =>
      partWith(lensText().split('\n'), patterns);
    const sentenceWith = (...patterns: RegExp[]): string =>
      partWith(lensText().split(/\n+|(?<=[.!?])\s+(?=[A-Z`*])/), patterns);

    it('says a `doneWhen` is a list of checks, and reads each check on its own', () => {
      sentenceWith(/`doneWhen`/, /\bis a list of checks\b/i);
      sentenceWith(/\beach check on its own\b/i);
    });

    it('asks for a missing check as an entry of its own', () => {
      paragraphWith(/\bmissing\b/i, /\bentry of its own\b/i);
    });

    it("names an earlier round's check that is gone as dropped, and asks for it back", () => {
      paragraphWith(/\bearlier round\b/i, /\bas dropped\b/i, /\bask for it back\b/i);
    });

    it('asks for a split only for too much work or too many checks, never for a long check', () => {
      paragraphWith(
        /\bsplit only when\b[^.]*\btoo much work\b/i,
        /\bmore checks than a `doneWhen` may list\b/i,
        /\bnever because a check is long\b/i,
      );
    });
  });

  describe("the sizing plan lens and the Brewery's sub-order size (#1802)", () => {
    const lensText = (): string =>
      defaults().catalog.lenses.find(({ name }) => name === 'plan/sizing')?.text ??
      assert.fail('no plan/sizing');
    /** The "Look for" bullet that starts with the bold `label`, its continuation lines joined. */
    const bulletOf = (label: string): string =>
      lensText()
        .split(/^- /m)
        .find((bullet) => bullet.startsWith(`**${label}.**`)) ?? assert.fail(`no bullet ${label}`);

    it('names no fixed number of lines: the Brewery gives it', () => {
      assert.doesNotMatch(lensText(), /1,000|1,500|\b1000\b|\b1500\b/);
      assert.match(bulletOf('Too big'), /^\*\*Too big\.\*\* An entry past the most\b/);
    });

    it('reports no finding for a sub-order that holds several mechanisms while it stays under the most', () => {
      assert.doesNotMatch(lensText(), /^- \*\*Two mechanisms\.\*\*/m);
      assert.match(
        lensText(),
        /^- report an entry under the most because it holds several mechanisms\b/m,
      );
    });

    it('calls independent entries that together fit under the most cut too fine, whether they chain or could be built side by side', () => {
      const bullet = bulletOf('Cut too fine');
      assert.match(bullet, /\btogether fit under the most\b/);
      assert.match(bullet, /\bside by side\b/);
    });

    it('reports a sub-order past the most, and a plan cut too fine, as major', () => {
      assert.match(
        lensText(),
        /`major` when a sub-order is past the most\b[^.]*\bor when entries are cut too fine\b/,
      );
    });

    it('calls a chain of entries on the same files that together fit under the most cut too fine, and proposes the merge', () => {
      const bullet = bulletOf('Cut too fine');
      assert.match(bullet, /\bchain\b/i);
      assert.match(bullet, /\bsame files\b/i);
      assert.match(bullet, /\bunder\b/i);
      assert.match(bullet, /\bmerge\b/i);
    });

    it('still tells a plan cut too fine by a function and its only caller in the next entry: regression test', () => {
      assert.match(
        bulletOf('Cut too fine'),
        /a function in one and its only caller in the next, with nothing to show in between/,
      );
    });

    it('still judges the work a person reviews, not a raw count: regression test', () => {
      assert.match(
        lensText(),
        /A tool's generated output and a fixture count for less than code: judge the work a person reviews, not a raw count\./,
      );
    });
  });

  describe("the Brewmaster's prompt and the Brewery's sub-order size (#1802)", () => {
    const brewmaster = (): string =>
      readFileSync(join(FOEDRUM_DEFAULTS, 'brewers', 'brewmaster.md'), 'utf8');
    /** The bullet of "Break it into sub-orders" that sizes a sub-order: the one that says "exactly one repository". */
    const sizeBullet = (): string =>
      brewmaster()
        .split(/^- /m)
        .find((bullet) => bullet.includes('exactly one repository')) ??
      assert.fail('no bullet that says "exactly one repository"');

    it('names no fixed number of lines: the Brewery gives it', () => {
      assert.doesNotMatch(brewmaster(), /1,000|1,500|\b1000\b|\b1500\b/);
      assert.match(brewmaster(), /changed lines/);
    });

    it('names no fixed aim or most in the prompts that read them, the default most of 2,500 included', () => {
      for (const file of [
        join('brewers', 'brewmaster.md'),
        join('brewers', 'stocktaker-walkthrough.md'),
        join('brewers', 'innkeeper.md'),
        join('lenses', 'plan', 'sizing.md'),
      ]) {
        const text = readFileSync(join(FOEDRUM_DEFAULTS, file), 'utf8');
        assert.doesNotMatch(text, /1,500|2,500|\b1500\b|\b2500\b/, file);
      }
    });

    it('keeps an order whole under the most, with the strongest recipe any part needs, and splits past it near the aim', () => {
      const bullet = sizeBullet();
      assert.match(bullet, /\{subOrderMostLines\} is the most changed lines one sub-order holds/);
      assert.match(bullet, /\{subOrderLines\} the size to aim at when you must split/);
      assert.match(
        bullet,
        /\bwork in one repository fits under the most, it is one sub-order, run with the strongest recipe any part of it needs\b/,
      );
      assert.match(bullet, /\bAn order across repositories has one sub-order in each\b/);
      assert.match(
        bullet,
        /\bSplit only where the order passes the most, into sub-orders near the aim\b/,
      );
    });

    it('has the stocktake walk-through keep fixes whole up to the most, one order in each repository', () => {
      const walkThrough = readFileSync(
        join(FOEDRUM_DEFAULTS, 'brewers', 'stocktaker-walkthrough.md'),
        'utf8',
      );
      const bullet =
        walkThrough
          .split(/^- /m)
          .find((b) => b.startsWith('**Keep fixes whole up to the most.**')) ??
        assert.fail('no bullet Keep fixes whole up to the most');
      assert.match(bullet, /\bSplit only past the most, into orders near the aim\b/);
      assert.match(bullet, /\bFixes in several repositories make one order in each\b/);
    });

    it('counts tests, docs and review rounds when it sizes, knowing plans run about 1.8 times low', () => {
      const bullet = sizeBullet();
      assert.match(
        bullet,
        /\bthe code, its tests, the docs it changes and the review rounds after it\b/,
      );
      assert.match(bullet, /\babout 1\.8 times low\b/);
    });

    it("the Brewmaster is told to ask when a plan passes twice its order's size", () => {
      const section =
        brewmaster()
          .split(/^## /m)
          .find((part) => part.startsWith('When the plan outgrows its order\n')) ??
        assert.fail('no "## When the plan outgrows its order"');
      assert.match(section, /\btogether pass twice the size the order states\b/);
      assert.match(section, /\btwice \{firstPlanLines\}/);
      assert.match(section, /\bend with `needs_input` and ask what to cut\b/);
      assert.match(section, /\bbiggest sub-orders\b[^.]*\bwhat leaving each out would mean\b/);
      assert.match(section, /\bNever cut the order on your own\b/);
      assert.match(section, /\border that states no size is held only to \{firstPlanLines\}/);
      assert.match(section, /\bis final\b[^.]*\bdo not ask again for the same size\b/);
    });

    it('asks for a few checks that say what must work, and what each sub-order takes and hands on', () => {
      const text = brewmaster();
      assert.doesNotMatch(text, /List every check|never drop an earlier check/);
      assert.match(text, /\ba few checks\b[^.]*\bwhat must work\b/);
      assert.match(text, /\bThe Gauger works out the cases\b/);
      assert.match(text, /`takes`[^.]*\bfrom other sub-orders\b/);
      assert.match(text, /`handsOn`/);
      assert.match(text, /\{planLenses\}/);
    });

    it('asks for each sub-order in exactly one repository, and for a small, clear order as one sub-order: regression test', () => {
      const bullet = sizeBullet();
      assert.match(bullet, /\bexactly one repository of \{repositories\}/);
      assert.match(
        bullet,
        /A small, clear order is one sub-order: do not split for its own sake\./,
      );
    });

    it('still ends a sub-order that waits for another with a dependency, so sub-orders without a wait run side by side: regression test', () => {
      assert.match(
        brewmaster(),
        /sub-orders without a wait between them can be built side by side/,
      );
    });
  });

  it("the security plan lens adds a repository's own trust boundaries to its question and never limits it", () => {
    const lens = defaults().catalog.lenses.find(({ name }) => name === 'plan/security');
    const text = lens?.text ?? assert.fail('no plan/security');
    assert.match(text, /`\.foedrum\/trust-boundaries\.md`/);
    assert.match(text, /not listed there never means safe/i);
    // Foedrum's own page ships to no Brewery.
    assert.doesNotMatch(text, /docs\/trust-boundaries/);
  });

  it('gives a plan lens step the recipes a sub-order may name, and a diff lens step none', () => {
    const loaded = defaults();
    assert.deepStrictEqual(
      loaded.brewers.find('mash', 'sizing')?.choices?.map(({ name }) => name),
      ['deep-brew', 'dry-hop', 'infection-check', 'nip', 'pint', 'split-batch'],
    );
    assert.equal(loaded.brewers.find('pint', 'correctness')?.choices, undefined);
  });

  it('gives a step of several plan lenses together the recipes too: regression test', () => {
    const files = readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));
    const steps = [
      brewerStep('plan', 'brewmaster', { model: 'strong', effort: 'larger' }),
      brewerStep('read', 'taster', {
        model: 'standard',
        effort: 'moderate',
        lenses: ['plan/naive-reader', 'plan/sizing'],
        onFindings: { goto: 'plan', maxRounds: 1 },
      }),
    ];
    const text = recipeText('kettle', steps, { testFirst: false });
    const loaded = loadRecipes({
      ...files,
      recipes: [{ path: 'recipes/kettle.jsonc', text }],
    });
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    const names = loaded.brewers.find('kettle', 'read')?.choices?.map(({ name }) => name);
    assert.ok(names?.includes('pint'), JSON.stringify(names));
  });

  it('Pint and its diff lenses load as they did: regression test', () => {
    const loaded = defaults();
    assert.deepStrictEqual(loaded.recipes.find('pint')?.children('taste'), [
      'correctness',
      'acceptance',
      'security',
      'design-conformance',
    ]);
    const security = loaded.brewers.find('pint', 'security');
    assert.equal(security?.lens, 'diff/security');
    assert.equal(security?.lenses?.get('diff/security')?.path, 'defaults/lenses/diff/security.md');
    assert.equal(security?.brewer.model, 'standard');
    assert.equal(loaded.brewers.find('pint', 'correctness')?.blocking, true);
  });
});

const subOrders = [subOrder('schema'), subOrder('writer')];

describe('foedrum brew on recipe:mash and recipe:deep-mash, through the default plan lenses', () => {
  let dir: TempDir;
  let setup: ServeSetup;
  let store: EventStore;
  let lines: string[];
  let api: FakeGitHubApi;
  /** `<step>#<attempt>` of each attempt, in the order it started. */
  let started: string[];
  /** By `<step>#<attempt>`: the prompt and the model each attempt was planned with. */
  let prompts: Map<string, string>;
  let models: Map<string, string>;

  const issue = (recipe: string) => ({
    number: 12,
    labels: [`recipe:${recipe}`],
    author: 'ann',
    title: 'Export the batches',
    body: 'Add an export of the batches, with a guide.',
  });

  beforeEach(() => {
    dir = makeTempDir('mash-lenses');
    const files = serveInputs().files;
    const brewery = readBreweryFiles(dir.path);
    const result = serveSetup(
      serveInputs({
        files: {
          ...files,
          local: local({ workRoot: dir.path }),
          brewery: {
            ...files.brewery,
            ...(brewery.defaults === undefined ? {} : { defaults: brewery.defaults }),
          },
        },
      }),
    );
    setup = result.kind === 'ready' ? result.setup : assert.fail(JSON.stringify(result));
    store = { ...openSqliteEventStore(':memory:'), close: () => {} };
    lines = [];
    started = [];
    prompts = new Map();
    models = new Map();
    api = fakeGitHubApi({
      login: 'ann',
      issues: { 'acme/brewery': [issue('mash')] },
    });
  });
  afterEach(() => dir.remove());

  const log = () => createCommandLog({ store, recipes: setup.recipes });
  const request: BrewRequest = { target: { issue: 12 }, owner: 'ann', by: 'ann', via: 'terminal' };

  /** serve's shell whose runner plans each attempt and plays its step's script. */
  const shell = (script: Readonly<Record<string, readonly Behaviour[]>>): ServeShell => {
    let ticks = 0;
    const runnerOf = (plan: (start: AttemptStart) => Promise<AttemptPlan>): BrewerRunner => {
      const inner = fakeBrewerRunner(script);
      return {
        start: (start) => {
          const key = `${start.ref.stepId}#${start.ref.attempt}`;
          started.push(key);
          const ended = plan(start).then(async (made) => {
            prompts.set(key, made.prompt);
            models.set(key, made.call.model);
            const end = await inner.start(start).ended;
            // The out doc stays in its worktree, which the route and a later round read.
            if (end.outDoc !== undefined) {
              mkdirSync(made.cwd, { recursive: true });
              writeFileSync(join(made.cwd, start.limits.outDoc.file), end.outDoc);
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
      clock: () => new Date('2026-11-05T12:00:00.000Z'),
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
      worktrees: async () => fakeWorktrees({ root: join(dir.path, 'acme.web', 'attempts') }),
      merge: () => fakeWorktreeMerge(),
      push: () => fakeBranchPush(),
      runner: (_claude, plan) => runnerOf(plan),
      exec: () => Promise.reject(new Error('no check step runs here')),
      setup: () => Promise.reject(new Error('no repository setup runs here')),
      gh: ghOver(api.fetch).exec,
      // The Taster's house yeast is read at the commit it reviews: the clone has none.
      git: (_cwd, args) =>
        args[0] === 'ls-tree'
          ? Promise.resolve({ code: 0, stdout: '', stderr: '' })
          : Promise.reject(new Error(`no git ${args[0]} runs here`)),
    };
  };

  const planned = behave.succeedWith({ subOrders, alternatives }, 'Planned');
  const approves = behave.succeedWith({ verdict: 'approve', findings: [] }, 'Nothing here');
  const guide = {
    severity: 'major',
    why: 'writer: the guide the order asks for is built by no sub-order',
    introduced: true,
    confidence: 0.9,
  };
  const big = {
    severity: 'major',
    why: 'schema: its entry holds two mechanisms',
    introduced: true,
    confidence: 0.9,
  };
  const asksChanges = (finding: Record<string, unknown>): Behaviour =>
    behave.succeedWith({ verdict: 'changes', findings: [finding] }, 'Changes asked for');
  const replanned = (why?: string): Behaviour =>
    behave.succeedWith(
      {
        subOrders,
        alternatives,
        dispositions: [
          why === undefined ? { disposition: 'fixed' } : { disposition: 'dismissed', why },
        ],
      },
      'Planned again',
    );
  const stuckReason = () => {
    const { lane } = log().state().batches.get('12-1') ?? assert.fail('no batch 12-1');
    return lane.kind === 'stuck' ? lane.reason : assert.fail(lane.kind);
  };
  const review = (): string => {
    const shown =
      (api.comments.get('acme/brewery#12') ?? []).find(({ body }) => body.includes('plan of batch'))
        ?.body ?? assert.fail('no plan comment');
    return shown.slice(shown.indexOf('**Review**'), shown.indexOf('**Gate**')).trim();
  };

  it('a plan lens step runs on the model its step names', async () => {
    const script = {
      plan: [planned],
      coverage: [approves],
      sizing: [approves],
    };
    assert.equal(await runBrew(setup, shell(script), request), 3, lines.join('\n'));
    assert.equal(models.get('coverage#1'), 'opus');
    assert.equal(models.get('sizing#1'), 'sonnet');
  });

  describe('the sub-order size the Brewery sets (#1802)', () => {
    const script = () => ({
      plan: [planned],
      coverage: [approves],
      sizing: [approves],
    });
    /** The setup of a Brewery whose foedrum.jsonc sets `planning`, or none. */
    const sizedBy = (planning?: Record<string, number>): ServeSetup => {
      const files = serveInputs().files;
      const brewery = readBreweryFiles(dir.path);
      const result = serveSetup(
        serveInputs({
          files: {
            ...files,
            config: configOf(planning === undefined ? {} : { planning }),
            local: local({ workRoot: dir.path }),
            brewery: {
              ...files.brewery,
              ...(brewery.defaults === undefined ? {} : { defaults: brewery.defaults }),
            },
          },
        }),
      );
      return result.kind === 'ready' ? result.setup : assert.fail(JSON.stringify(result));
    };
    const brewWith = async (planning?: Record<string, number>) => {
      setup = sizedBy(planning);
      assert.equal(await runBrew(setup, shell(script()), request), 3, lines.join('\n'));
    };

    it('tells the Brewmaster and the sizing Taster the number foedrum.jsonc sets, and no fixed one', async () => {
      await brewWith({ subOrderLines: 800 });
      for (const key of ['plan#1', 'sizing#1']) {
        assert.match(prompts.get(key) ?? '', /\b800\b/, key);
        assert.doesNotMatch(prompts.get(key) ?? '', /1,500|1,000|\b1500\b/, key);
      }
    });

    it('tells the Brewmaster and the sizing Taster the most foedrum.jsonc sets', async () => {
      await brewWith({ subOrderLines: 800, subOrderMostLines: 1900 });
      for (const key of ['plan#1', 'sizing#1']) {
        assert.match(prompts.get(key) ?? '', /1,900 changed lines/, key);
      }
    });

    it('tells them 1,500 when foedrum.jsonc sets none', async () => {
      await brewWith();
      for (const key of ['plan#1', 'sizing#1']) {
        assert.match(prompts.get(key) ?? '', /1,500/, key);
        assert.doesNotMatch(prompts.get(key) ?? '', /1,000/, key);
      }
    });
  });

  it("gives each plan lens's Taster the recipes a sub-order may name", async () => {
    const script = {
      plan: [planned],
      coverage: [approves],
      sizing: [approves],
    };
    assert.equal(await runBrew(setup, shell(script), request), 3, lines.join('\n'));
    const recipes = (key: string) =>
      /source="[^"]*" name="recipes">\n([^<]*)</.exec(prompts.get(key) ?? '')?.[1] ?? '';
    for (const key of ['coverage#1', 'sizing#1']) {
      assert.match(recipes(key), /^- pint \(brew\): /m, key);
      assert.doesNotMatch(recipes(key), /^- deep-mash /m, key);
    }
  });

  it('a plan lens in mash sends the plan back to the Brewmaster once, and the Review lists the dismissal', async () => {
    const evidence = 'The order says "with a guide", and subOrders[1].touches holds it';
    const corrected = behave.succeedWith(
      {
        subOrders: [subOrder('schema'), subOrder('guide')],
        alternatives,
        dispositions: [{ disposition: 'dismissed', why: evidence }],
      },
      'Planned again',
    );
    const script = {
      plan: [planned, corrected],
      coverage: [asksChanges(guide), approves],
      sizing: [approves, approves],
    };
    assert.equal(await runBrew(setup, shell(script), request), 3, lines.join('\n'));
    // Only coverage, whose findings sent the plan back, reads the corrected plan.
    assert.deepStrictEqual([...started].sort(), [
      'coverage#1',
      'coverage#2',
      'plan#1',
      'plan#2',
      'sizing#1',
    ]);
    assert.equal(started[0], 'plan#1');
    assert.ok(started.indexOf('plan#2') < started.indexOf('coverage#2'), started.join(' '));
    assert.ok(prompts.get('coverage#2')?.includes('The guide'), 'coverage#2 reads the new plan');
    assert.ok(!prompts.get('coverage#1')?.includes('The guide'), 'coverage#1 reads the first');
    assert.deepStrictEqual(stuckReason(), { kind: 'plan_review', stepId: 'plan', attempt: 2 });
    assert.equal(
      review(),
      [
        '**Review**',
        '',
        `- ${code('coverage')} #1: major, dismissed: ${plain(guide.why)}`,
        `  - why: ${plain(evidence)}`,
      ].join('\n'),
    );
  });

  it('when coverage and sizing both block, the plan goes back once, for both of them', async () => {
    const script = {
      plan: [planned, replanned()],
      coverage: [asksChanges(guide), approves],
      sizing: [asksChanges(big), approves],
    };
    assert.equal(await runBrew(setup, shell(script), request), 3, lines.join('\n'));
    const attempts = log().state().batches.get('12-1')?.steps.get('plan')?.attempts;
    assert.equal(attempts?.get(2)?.route?.from, 'coverage');
    assert.deepStrictEqual(stuckReason(), { kind: 'plan_review', stepId: 'plan', attempt: 2 });
  });

  it("coverage and sizing share the group's one round: two plans at most (ADR 0354)", async () => {
    const script = {
      plan: [planned, replanned()],
      coverage: [asksChanges(guide), approves],
      sizing: [asksChanges(big), asksChanges(big)],
    };
    assert.equal(await runBrew(setup, shell(script), request), 3, lines.join('\n'));
    assert.ok(started.includes('plan#2'), started.join(' '));
    assert.ok(!started.includes('plan#3'), started.join(' '));
    assert.deepStrictEqual(stuckReason(), { kind: 'plan_review', stepId: 'plan', attempt: 2 });
    assert.ok(
      review().includes(`- ${code('sizing')} #2: major, open: ${plain(big.why)}`),
      review(),
    );
  });

  describe('the correction round', () => {
    const minor = (why: string) => ({
      severity: 'minor',
      why,
      introduced: true,
      confidence: 0.6,
    });
    const lowLines = minor('schema: its lines are a little low');
    const wording = minor('writer: its title could be clearer');
    const both = (...findings: Record<string, unknown>[]): Behaviour =>
      behave.succeedWith({ verdict: 'changes', findings }, 'Changes asked for');
    /** The text of input `name` in the prompt of attempt `key`, or none. */
    const inputOf = (key: string, name: string): string =>
      new RegExp(`name="${name}">([^<]*)<`).exec(prompts.get(key) ?? '')?.[1]?.trim() ?? '';

    it('the planner reads the plan lenses of its recipe, and from the second plan on the size of the first', async () => {
      const script = {
        plan: [planned, replanned()],
        coverage: [both(guide), approves],
        sizing: [approves],
      };
      assert.equal(await runBrew(setup, shell(script), request), 3, lines.join('\n'));
      const first = prompts.get('plan#1') ?? '';
      const lensesIn = (prompt: string) => [...prompt.matchAll(/^# Lens: .*$/gm)].map(([l]) => l);
      const own = defaults().catalog.lenses.filter(({ name }) =>
        ['plan/coverage', 'plan/sizing'].includes(name),
      );
      assert.match(
        first,
        /source="lenses plan\/coverage \(file [^)]*\), plan\/sizing \(file [^)]*\)" name="planLenses">/,
      );
      assert.deepEqual(lensesIn(first).sort(), own.map(({ text }) => text.split('\n')[0]).sort());
      assert.equal(inputOf('plan#1', 'firstPlanLines'), '');
      assert.match(inputOf('plan#2', 'firstPlanLines'), /^[\d,]+ changed lines$/);
      // A Taster reads its own lens alone.
      assert.equal(lensesIn(prompts.get('coverage#1') ?? '').length, 1);
    });

    it('only the major findings of a plan review reach the planner', async () => {
      const script = {
        plan: [planned, replanned()],
        coverage: [both(wording, guide), approves],
        sizing: [both(big, lowLines), approves],
      };
      assert.equal(await runBrew(setup, shell(script), request), 3, lines.join('\n'));
      const route = inputOf('plan#2', 'route');
      assert.match(route, /- major in the plan as a whole: writer: the guide the order asks for/);
      // The other lens of the round too, under its step, which the disposition names.
      assert.match(route, /Of step sizing.*\n- major in the plan as a whole: schema: its entry/);
      const told = prompts.get('plan#2') ?? '';
      for (const { why } of [lowLines, wording]) assert.ok(!told.includes(why), told);
      // Both stay in the Review.
      for (const { why } of [lowLines, wording]) assert.ok(review().includes(plain(why)), review());
    });

    it('a reviewer of the corrected plan reads only its own major findings, and raises no new ones', async () => {
      const script = {
        plan: [planned, replanned()],
        coverage: [both(wording, guide), approves],
        sizing: [both(big, lowLines), approves],
      };
      assert.equal(await runBrew(setup, shell(script), request), 3, lines.join('\n'));
      assert.equal(
        inputOf('coverage#2', 'earlierFindings'),
        ['Round coverage#1:', `- major in the plan as a whole: ${guide.why}`, '  fixed'].join('\n'),
      );
      assert.match(prompts.get('coverage#2') ?? '', /^- Raise no new finding\b/m);
      assert.doesNotMatch(prompts.get('coverage#1') ?? '', /Raise no new finding/);
    });

    it("a full review after a person's retry gives a lens no earlier findings", async () => {
      const script = {
        plan: [planned, replanned(), planned],
        coverage: [both(guide), both(guide), approves],
        sizing: [approves, approves],
      };
      assert.equal(await runBrew(setup, shell(script), request), 3, lines.join('\n'));
      const at = new Date('2026-11-05T12:00:00.000Z');
      log().issue({ kind: 'retry', batchId: '12-1', by: 'ann', via: 'terminal' }, at);
      assert.equal(await runBrew(setup, shell(script), request), 3, lines.join('\n'));
      assert.equal(inputOf('coverage#3', 'earlierFindings'), '');
      assert.doesNotMatch(prompts.get('coverage#3') ?? '', /Raise no new finding/);
    });
  });

  it('a lens with no major finding does not run again after the correction', async () => {
    const note = {
      severity: 'minor',
      why: 'schema: its lines are a little low',
      introduced: true,
      confidence: 0.6,
    };
    const script = {
      plan: [planned, replanned()],
      coverage: [asksChanges(guide), approves],
      sizing: [behave.succeedWith({ verdict: 'approve', findings: [note] }, 'One note'), approves],
    };
    assert.equal(await runBrew(setup, shell(script), request), 3, lines.join('\n'));
    assert.deepStrictEqual(started.slice(3), ['plan#2', 'coverage#2']);
    assert.deepStrictEqual(stuckReason(), { kind: 'plan_review', stepId: 'plan', attempt: 2 });
    // Its note stays in the plan's Review.
    assert.equal(
      review(),
      ['**Review**', '', `- ${code('sizing')} #1: minor, advisory: ${plain(note.why)}`].join('\n'),
    );
  });

  it("a plan lens step's later round gets a retry of its own after a failed attempt", async () => {
    const script = {
      plan: [planned, replanned()],
      coverage: [asksChanges(guide), approves],
      // Findings in round 1, so sizing runs again in round 2.
      sizing: [asksChanges(big), behave.fail(true), approves],
    };
    assert.equal(await runBrew(setup, shell(script), request), 3, lines.join('\n'));
    assert.ok(started.includes('sizing#3'), started.join(' '));
    assert.deepStrictEqual(stuckReason(), { kind: 'plan_review', stepId: 'plan', attempt: 2 });
  });

  it('a blocking plan lens that asked for changes gets a retry of its own in the next round', async () => {
    const script = {
      plan: [planned, replanned()],
      coverage: [asksChanges(guide), behave.fail(true), approves],
      sizing: [approves, approves],
    };
    assert.equal(await runBrew(setup, shell(script), request), 3, lines.join('\n'));
    assert.ok(started.includes('coverage#3'), started.join(' '));
    assert.deepStrictEqual(stuckReason(), { kind: 'plan_review', stepId: 'plan', attempt: 2 });
  });

  it("a plan lens step's later round still ends after its brewer's attempts", async () => {
    const script = {
      plan: [planned, replanned()],
      coverage: [asksChanges(guide), approves],
      // Findings in round 1, so sizing runs again in round 2.
      sizing: [asksChanges(big), behave.fail(true), behave.fail(true)],
    };
    assert.equal(await runBrew(setup, shell(script), request), 3, lines.join('\n'));
    assert.ok(started.includes('sizing#3'), started.join(' '));
    assert.ok(!started.includes('sizing#4'), started.join(' '));
    assert.equal(stuckReason().kind, 'attempts_exhausted');
  });

  it('a plan with findings left after its one correction round waits for its review with them listed', async () => {
    const script = {
      plan: [planned, replanned()],
      coverage: [asksChanges(guide), asksChanges(guide)],
      sizing: [approves],
    };
    assert.equal(await runBrew(setup, shell(script), request), 3, lines.join('\n'));
    assert.ok(started.includes('coverage#2'), started.join(' '));
    assert.ok(!started.includes('plan#3'), started.join(' '));
    assert.deepStrictEqual(stuckReason(), { kind: 'plan_review', stepId: 'plan', attempt: 2 });
    assert.ok(
      review().includes(`- ${code('coverage')} #2: major, open: ${plain(guide.why)}`),
      review(),
    );
    const at = new Date('2026-11-08T12:00:00.000Z');
    const approved = log().issue(
      { kind: 'approve', batchId: '12-1', by: 'ann', via: 'terminal' },
      at,
    );
    assert.equal(approved.kind, 'accepted', JSON.stringify(approved));
  });

  it("a person's lauter on the default mash opens its session and tastes nothing again: regression test", async () => {
    const script = {
      plan: [planned],
      coverage: [approves],
      sizing: [approves],
    };
    assert.equal(await runBrew(setup, shell(script), request), 3, lines.join('\n'));
    const before = started.length;
    const corrected = behave.succeedWith({ subOrders, alternatives }, 'Corrected');
    const lauter: BrewRequest = { ...request, lauter: '12-1' };
    assert.equal(await runBrew(setup, shell({ lauter: [corrected] }), lauter), 3, lines.join('\n'));
    assert.deepStrictEqual(started.slice(before), ['lauter#1']);
    assert.ok(
      lines.includes('foedrum lauter: #12 goes to a session on its plan'),
      lines.join('\n'),
    );
    assert.deepStrictEqual(stuckReason(), { kind: 'plan_review', stepId: 'lauter', attempt: 1 });
  });

  it("a person's retry at the review of the default mash plans again and tastes the new plan: regression test", async () => {
    const script = {
      plan: [planned, planned],
      coverage: [approves, approves],
      sizing: [approves, approves],
    };
    assert.equal(await runBrew(setup, shell(script), request), 3, lines.join('\n'));
    const at = new Date('2026-11-05T12:00:00.000Z');
    const retried = log().issue({ kind: 'retry', batchId: '12-1', by: 'ann', via: 'terminal' }, at);
    assert.equal(retried.kind, 'accepted', JSON.stringify(retried));
    assert.equal(await runBrew(setup, shell(script), request), 3, lines.join('\n'));
    assert.deepStrictEqual(started.slice(3).sort(), ['coverage#2', 'plan#2', 'sizing#2']);
    assert.deepStrictEqual(stuckReason(), { kind: 'plan_review', stepId: 'plan', attempt: 2 });
  });

  it("a person's retry at the review starts a full review, with a correction round of its own", async () => {
    const script = {
      plan: [planned, replanned(), planned, replanned()],
      coverage: [asksChanges(guide), asksChanges(guide), asksChanges(guide), approves],
      sizing: [approves, approves],
    };
    assert.equal(await runBrew(setup, shell(script), request), 3, lines.join('\n'));
    assert.deepStrictEqual(stuckReason(), { kind: 'plan_review', stepId: 'plan', attempt: 2 });
    const before = started.length;
    const at = new Date('2026-11-05T12:00:00.000Z');
    const retried = log().issue({ kind: 'retry', batchId: '12-1', by: 'ann', via: 'terminal' }, at);
    assert.equal(retried.kind, 'accepted', JSON.stringify(retried));
    assert.equal(await runBrew(setup, shell(script), request), 3, lines.join('\n'));
    // Every lens reads the new plan, also sizing, which approved the first.
    assert.deepStrictEqual(started.slice(before).sort(), [
      'coverage#3',
      'coverage#4',
      'plan#3',
      'plan#4',
      'sizing#2',
    ]);
    assert.deepStrictEqual(stuckReason(), { kind: 'plan_review', stepId: 'plan', attempt: 4 });
  });

  it('deep-mash runs its five lenses after the plan, and the plan waits for its review', async () => {
    api = fakeGitHubApi({ login: 'ann', issues: { 'acme/brewery': [issue('deep-mash')] } });
    const lenses = ['coverage', 'sizing', 'order-and-overlap', 'testability', 'security'];
    const script = {
      plan: [planned],
      ...Object.fromEntries(lenses.map((lens) => [lens, [approves]])),
    };
    assert.equal(await runBrew(setup, shell(script), request), 3, lines.join('\n'));
    assert.deepStrictEqual(
      [...started].sort(),
      ['plan', ...lenses].map((step) => `${step}#1`).sort(),
    );
    assert.deepStrictEqual(stuckReason(), { kind: 'plan_review', stepId: 'plan', attempt: 1 });
  });

  it("a recipe's guidance reaches a plan lens's recipes input", async () => {
    api = fakeGitHubApi({ login: 'ann', issues: { 'acme/brewery': [issue('deep-mash')] } });
    const lenses = ['coverage', 'sizing', 'order-and-overlap', 'testability', 'security'];
    const script = {
      plan: [planned],
      ...Object.fromEntries(lenses.map((lens) => [lens, [approves]])),
    };
    assert.equal(await runBrew(setup, shell(script), request), 3, lines.join('\n'));
    const recipes =
      /source="[^"]*" name="recipes">\n([^<]*)</.exec(prompts.get('sizing#1') ?? '')?.[1] ?? '';
    const offered = defaults().brewers.find('deep-mash', 'sizing')?.choices ?? [];
    assert.deepEqual(
      offered.map(({ name }) => name),
      ['deep-brew', 'dry-hop', 'infection-check', 'nip', 'pint', 'split-batch'],
    );
    for (const { name, guidance } of offered) {
      assert.ok(guidance !== undefined, `${name} has no guidance`);
      assert.ok(
        recipes.includes(
          `  Choose when: ${guidance.chooseWhen}\n  Not when: ${guidance.notWhen}\n  Best used: ${guidance.bestUsed}\n`,
        ),
        recipes,
      );
    }
  });

  it('a Brewery recipe of plan then a single plan/naive-reader still runs: regression test', async () => {
    const files = serveInputs().files;
    const brewery = readBreweryFiles(dir.path);
    const steps = [
      brewerStep('plan', 'brewmaster', { model: 'strong', effort: 'larger' }),
      brewerStep('naive', 'taster', {
        model: 'standard',
        effort: 'moderate',
        lens: 'plan/naive-reader',
        onFindings: { goto: 'plan', maxRounds: 1 },
      }),
    ];
    const kettle = recipeText('kettle', steps, { testFirst: false });
    const result = serveSetup(
      serveInputs({
        files: {
          ...files,
          local: local({ workRoot: dir.path }),
          brewery: {
            ...files.brewery,
            recipes: [...files.brewery.recipes, { path: 'recipes/kettle.jsonc', text: kettle }],
            ...(brewery.defaults === undefined ? {} : { defaults: brewery.defaults }),
          },
        },
      }),
    );
    setup = result.kind === 'ready' ? result.setup : assert.fail(JSON.stringify(result));
    api = fakeGitHubApi({ login: 'ann', issues: { 'acme/brewery': [issue('kettle')] } });
    const script = { plan: [planned], naive: [approves] };
    assert.equal(await runBrew(setup, shell(script), request), 3, lines.join('\n'));
    assert.deepStrictEqual(started, ['plan#1', 'naive#1']);
    assert.equal(models.get('naive#1'), 'sonnet');
    assert.deepStrictEqual(stuckReason(), { kind: 'plan_review', stepId: 'plan', attempt: 1 });
  });

  it("refuses a parallel group's child whose model level models.jsonc has no model for: regression test", () => {
    // Foedrum's default models map every level: only the Brewery's own file counts here.
    const withoutModels = ({ models: _, ...rest }: NonNullable<BreweryFiles['defaults']>) => rest;
    const files = serveInputs().files;
    const text = recipeText(
      'kettle',
      [
        brewerStep('plan', 'brewmaster', { model: 'strong', effort: 'larger' }),
        {
          id: 'taste',
          parallel: [
            brewerStep('naive', 'taster', {
              effort: 'moderate',
              lens: 'plan/naive-reader',
              model: 'strong',
            }),
          ],
          onFindings: { goto: 'plan', maxRounds: 1 },
        },
      ],
      { testFirst: false },
    );
    const brewery = readBreweryFiles(dir.path);
    const result = serveSetup(
      serveInputs({
        files: {
          ...files,
          brewery: {
            ...files.brewery,
            recipes: [...files.brewery.recipes, { path: 'recipes/kettle.jsonc', text }],
            ...(brewery.defaults === undefined
              ? {}
              : { defaults: withoutModels(brewery.defaults) }),
          },
        },
      }),
    );
    assert.ok(result.kind === 'refused', result.kind);
    assert.ok(
      result.problems.includes(
        'recipes/kettle.jsonc: step "naive" of the brewer "taster" names the level "strong", which the agent "claude_sub" in models.jsonc has no model for',
      ),
      result.problems.join('\n'),
    );
  });

  it("refuses a recipe's step whose model level models.jsonc has no model for", () => {
    const files = serveInputs().files;
    const text = recipeText(
      'kettle',
      [
        brewerStep('plan', 'cellarman', { effort: 'larger', model: 'strong' }),
        { action: 'openPullRequest' },
      ],
      { testFirst: false },
    );
    const result = serveSetup(
      serveInputs({
        files: {
          ...files,
          brewery: {
            ...files.brewery,
            recipes: [...files.brewery.recipes, { path: 'recipes/kettle.jsonc', text }],
          },
        },
      }),
    );
    assert.ok(result.kind === 'refused', result.kind);
    assert.ok(
      result.problems.includes(
        'recipes/kettle.jsonc: step "plan" of the brewer "cellarman" names the level "strong", which the agent "claude_sub" in models.jsonc has no model for',
      ),
      result.problems.join('\n'),
    );
  });
});
