// What --escaped needs to measure a change to a lens: the tasting a run brews, the tasting room it
// reads its cases from, and a planted sample as a case, its patches turned into commits. Git is a
// fake that records the commands; no process starts.

import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import type { Key } from '../../scripts/tasting-compare/core.ts';
import {
  escapedCaseIn,
  escapedRunOf,
  escapedTastingOf,
  sampleCommitsOf,
} from '../../scripts/tasting-compare/escaped.ts';
import type { RunGit } from '../../scripts/tasting-compare/harness.ts';
import { tastingModeOf } from '../../scripts/tasting-compare/options.ts';
import { parseJsonc } from '../../src/formats/jsonc.ts';
import { Recipe } from '../../src/schemas/recipe.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';
import { defectOf, keyOf, lensesOfRecipe } from '../helpers/text-comparison.ts';

const repo = join(import.meta.dirname, '..', '..');
const DIFF_LENSES = readdirSync(join(repo, 'defaults', 'lenses', 'diff'))
  .filter((name) => name.endsWith('.md'))
  .map((name) => `diff/${name.slice(0, -'.md'.length)}`)
  .sort();

const keyOfLens = (lens: string): Key => keyOf(defectOf(lens));

type Values = Parameters<typeof tastingModeOf>[0];
const escapedMode = (values: Record<string, unknown>) => {
  const mode = tastingModeOf({ escaped: true, ...values } as Values);
  assert.ok(mode.kind === 'escaped', JSON.stringify(mode));
  return mode;
};

/** The taste group of a recipe's text. */
const tasteOf = (text: string) => {
  const taste = Recipe.parse(parseJsonc(text)).steps.find(
    (step) => 'id' in step && step.id === 'taste',
  );
  assert.ok(taste && 'parallel' in taste, text);
  return taste;
};
const pintText = () => readFileSync(join(repo, 'defaults', 'recipes', 'pint.jsonc'), 'utf8');

describe('escapedTastingOf: a run by hand on a model and effort', () => {
  const keys = { 'case-a': keyOfLens('diff/correctness') };
  const recipeOf = (values: Record<string, unknown>) =>
    Recipe.parse(parseJsonc(escapedTastingOf(escapedMode(values), keys).text));

  it("tastes every one of pint's Tasters on the level and effort given, the rest as before", () => {
    const given = { model: 'light', effort: 'small' };
    assert.deepEqual(
      tasteOf(escapedTastingOf(escapedMode(given), keys).text).parallel,
      tasteOf(pintText()).parallel.map((step) => ({ ...step, ...given })),
    );
    const others = (recipe: ReturnType<typeof recipeOf>) =>
      recipe.steps.filter((step) => !('id' in step) || step.id !== 'taste');
    assert.deepEqual(others(recipeOf(given)), others(recipeOf({})));
  });

  it('tastes every Taster of a changed text on them, one of an added lens too', () => {
    const values = { model: 'light', effort: 'small', texts: 'lenses', folder: 'new-1' };
    const mode = escapedMode(values);
    const { text } = escapedTastingOf(mode, { 'case-a': keyOfLens('diff/test-design') });
    const tasted = tasteOf(text).parallel.map((step) =>
      'model' in step && 'effort' in step ? `${step.model} ${step.effort}` : 'none',
    );
    assert.deepEqual(tasted, Array(5).fill('light small'));
  });

  it("tastes as pint's Tasters ship without them", () => {
    const { text } = escapedTastingOf(escapedMode({}), keys);
    assert.deepEqual(tasteOf(text).parallel, tasteOf(pintText()).parallel);
  });
});

describe('escapedRunOf: a run on a model and effort', () => {
  const commit = 'c'.repeat(40);
  const room = () =>
    folderWith({
      'escaped/case-a/order.md': 'Order',
      'escaped/case-a/key.json': JSON.stringify(keyOfLens('diff/correctness')),
      'escaped/case-a/case.json': JSON.stringify({ start: 'a'.repeat(40), head: 'b'.repeat(40) }),
    });
  const runOn = (values: Record<string, unknown>) =>
    escapedRunOf(escapedMode({ room: room(), ...values }), folderWith({}));
  const sonnet = { model: 'claude-sonnet-5-6', effort: 'small' };

  it("maps strong to a model id, which every Taster's step then names", () => {
    const run = runOn(sonnet);
    const files = run.breweryFiles();
    const models = JSON.parse(files['models.jsonc'] ?? '{}') as Record<
      string,
      { models: Record<string, string> }
    >;
    assert.deepEqual(
      Object.values(models).map((agent) => agent.models),
      [{ strong: 'claude-sonnet-5-6' }],
    );
    for (const step of tasteOf(files[`recipes/${run.recipe}.jsonc`] ?? '').parallel) {
      assert.ok('model' in step && 'effort' in step, JSON.stringify(step));
      assert.deepEqual([step.model, step.effort], ['strong', 'small']);
    }
  });

  it('adds no models.jsonc for a level', () => {
    const run = runOn({ model: 'light', effort: 'small' });
    assert.deepEqual(Object.keys(run.breweryFiles()), [`recipes/${run.recipe}.jsonc`]);
  });

  it('keeps the records of a run without them by the commit of the lenses and the Taster', () => {
    assert.deepEqual(runOn({}).folders(commit), ['escaped', 'c'.repeat(12)]);
  });

  it('keeps the records of each setting apart, per commit, in folders of plain names', () => {
    const settings = [
      {},
      sonnet,
      { ...sonnet, effort: 'larger' },
      { ...sonnet, model: 'claude-opus-5-6[1m]' },
    ];
    const folders = settings.map((values) => runOn(values).folders(commit));
    assert.equal(new Set(folders.map((parts) => parts.join('/'))).size, settings.length);
    for (const parts of folders) {
      assert.equal(parts[0], 'escaped');
      for (const part of parts) assert.match(part, /^[A-Za-z0-9._-]+$/);
    }
    assert.notDeepEqual(runOn(sonnet).folders('d'.repeat(40)), folders[1]);
  });

  it("keeps the records of a changed text's run in its folder", () => {
    const run = runOn({ texts: 'lenses', folder: 'new-1' });
    assert.deepEqual(run.folders('text'), ['escaped-text', 'new-1']);
  });

  it("keeps a changed text's run on a setting apart from the one as shipped", () => {
    const text = { texts: 'lenses', folder: 'new-1' };
    const folders = runOn({ ...text, ...sonnet }).folders('text');
    assert.equal(folders[0], 'escaped-text');
    assert.notDeepEqual(folders, ['escaped-text', 'new-1']);
  });

  it("gives the history the run's effort, its setup and its keys", () => {
    const run = runOn(sonnet);
    assert.deepEqual(run.historyInput('2026-12-26', commit), {
      date: '2026-12-26',
      commit,
      setup: 'nip',
      keys: { 'case-a': keyOfLens('diff/correctness') },
      effort: 'small',
    });
  });

  it('gives the history the effort as shipped without --effort', () => {
    assert.equal(runOn({}).historyInput('2026-12-26', commit).effort, 'shipped');
  });
});

describe('escapedTastingOf: a run of a changed text', () => {
  const mode = () => escapedMode({ cases: 'case-a', texts: 'lenses', folder: 'new-1' });

  it('tastes through the changed lens, whichever shipped diff lens it is', () => {
    assert.ok(DIFF_LENSES.includes('diff/test-design'), DIFF_LENSES.join());
    for (const lens of DIFF_LENSES) {
      const { name, text } = escapedTastingOf(mode(), { 'case-a': keyOfLens(lens) });
      const recipe = Recipe.parse(parseJsonc(text));
      assert.equal(recipe.name, name);
      assert.ok(lensesOfRecipe(text).includes(lens), `${lens}: ${lensesOfRecipe(text).join()}`);
    }
  });

  const includes = (keys: Record<string, Key>, lenses: readonly string[]) => {
    const tasted = lensesOfRecipe(escapedTastingOf(mode(), keys).text);
    for (const lens of lenses) assert.ok(tasted.includes(lens), `${lens}: ${tasted.join()}`);
  };

  it('tastes through the lens of every case it runs', () => {
    includes({ 'case-a': keyOfLens('diff/test-design'), 'case-b': keyOfLens('diff/necessity') }, [
      'diff/test-design',
      'diff/necessity',
    ]);
  });

  it('tastes through the lens of every defect of a case', () => {
    const lenses = ['diff/cross-platform', 'diff/necessity'];
    includes({ 'case-a': keyOf(...lenses.map((lens) => defectOf(lens))) }, lenses);
  });

  it('tastes through a diff lens that no setup has a Taster for, by a Taster of its own', () => {
    includes({ 'case-a': keyOfLens('diff/naming') }, ['diff/naming']);
  });

  it('gives no Taster of the diff to a plan lens: regression test', () => {
    const { text } = escapedTastingOf(mode(), { 'case-a': keyOfLens('plan/coverage') });
    const tasted = lensesOfRecipe(text);
    assert.ok(tasted.includes('diff/correctness'), tasted.join());
    assert.ok(!tasted.includes('plan/coverage'), tasted.join());
  });

  const textTaste = () =>
    tasteOf(escapedTastingOf(mode(), { 'case-a': keyOfLens('diff/test-design') }).text);

  it("tastes at nip's model levels: pint's Tasters as they ship, and an added lens at moderate", () => {
    const pint = readFileSync(join(repo, 'defaults', 'recipes', 'pint.jsonc'), 'utf8');
    assert.deepEqual(textTaste().parallel, [
      ...tasteOf(pint).parallel,
      brewerStep('test-design', 'taster', {
        model: 'standard',
        effort: 'moderate',
        lens: 'diff/test-design',
      }),
    ]);
  });

  it("sends the taste group's findings back to implement once", () => {
    assert.deepEqual(textTaste().onFindings, { goto: 'implement', maxRounds: 1 });
  });
});

describe('escapedTastingOf: a run by hand of the set', () => {
  it('still tastes through the four lenses pint ships', () => {
    const { text } = escapedTastingOf(escapedMode({}), {
      'case-a': keyOfLens('diff/test-design'),
    });
    const pint = readFileSync(join(repo, 'defaults', 'recipes', 'pint.jsonc'), 'utf8');
    const shipped = Recipe.parse(parseJsonc(pint)).steps.flatMap((step) =>
      'id' in step && step.id === 'taste' && 'parallel' in step
        ? step.parallel.flatMap((each) => ('lens' in each ? [each.lens] : []))
        : [],
    );
    assert.equal(shipped.length, 4);
    assert.deepEqual(lensesOfRecipe(text).sort(), shipped.sort());
  });
});

describe('--room, the tasting room the cases are read from', () => {
  it('is kept by the escaped mode', () => {
    const mode = escapedMode({ room: 'work/tasting-room' }) as { room?: string };
    assert.equal(mode.room, 'work/tasting-room');
  });

  it('is refused without --escaped', () => {
    const mode = tastingModeOf({ room: 'work/tasting-room' } as Values);
    assert.ok(mode.kind === 'refused', JSON.stringify(mode));
    assert.match(mode.message, /--room.*--escaped/);
  });
});

const made: TempDir[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) dir.remove();
});
/** A temporary folder that holds `files`, by path. */
const folderWith = (files: Record<string, string>): string => {
  const dir = makeTempDir('tasting-room');
  made.push(dir);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir.path, path)), { recursive: true });
    writeFileSync(join(dir.path, path), text);
  }
  return dir.path;
};

describe('escapedCaseIn', () => {
  const roomWith = folderWith;
  const key = JSON.stringify(keyOfLens('diff/test-design'));
  const start = 'a'.repeat(40);
  const head = 'b'.repeat(40);

  it('reads an escaped case: its order, its key and its commits', () => {
    const room = roomWith({
      'escaped/case-a/order.md': 'Order',
      'escaped/case-a/key.json': key,
      'escaped/case-a/case.json': JSON.stringify({ start, head }),
    });
    const found = escapedCaseIn(room, 'case-a');
    assert.deepEqual(found, {
      order: join(room, 'escaped', 'case-a', 'order.md'),
      key: keyOfLens('diff/test-design'),
      start,
      head,
    });
  });

  it('reads a planted sample: its order, its key and its patches in their numbers’ order', () => {
    const room = roomWith({
      'lenses/planted-a/order.md': 'Order',
      'lenses/planted-a/key.json': key,
      'lenses/planted-a/README.md': 'no patch',
      'lenses/planted-a/0010-Third.patch': 'third',
      'lenses/planted-a/0002-Second.patch': 'second',
      'lenses/planted-a/0001-First.patch': 'first',
    });
    const sample = join(room, 'lenses', 'planted-a');
    assert.deepEqual(escapedCaseIn(room, 'planted-a'), {
      order: join(sample, 'order.md'),
      key: keyOfLens('diff/test-design'),
      patches: ['0001-First.patch', '0002-Second.patch', '0010-Third.patch'].map((name) =>
        join(sample, name),
      ),
    });
  });

  const escapedTwin = {
    'escaped/twin/order.md': 'Order',
    'escaped/twin/key.json': key,
    'escaped/twin/case.json': JSON.stringify({ start, head }),
  };

  it('refuses a name that an escaped case and a sample with a key both have', () => {
    const room = roomWith({
      ...escapedTwin,
      'lenses/twin/order.md': 'Order',
      'lenses/twin/key.json': key,
      'lenses/twin/0001-First.patch': 'first',
    });
    assert.throws(
      () => escapedCaseIn(room, 'twin'),
      /^(?=[\s\S]*twin)(?=[\s\S]*escaped)(?=[\s\S]*(sample|lenses))/,
    );
  });

  it('reads the escaped case beside a sample of its name that has no key: regression test', () => {
    const room = roomWith({ ...escapedTwin, 'lenses/twin/0001-First.patch': 'first' });
    assert.ok('start' in escapedCaseIn(room, 'twin'));
  });

  it('finds no case in a folder that is not there, or in a sample with no key', () => {
    const room = roomWith({ 'lenses/planted-a/0001-First.patch': 'first' });
    assert.throws(() => escapedCaseIn(room, 'planted-a'), /no case planted-a/);
    assert.throws(() => escapedCaseIn(room, 'nowhere'), /no case nowhere/);
  });
});

describe('sampleCommitsOf', () => {
  const scratch = join(repo, '.foedrum', 'tmp', 'not-made', 'scratch');
  const patches = ['0001-Base.patch', '0002-Change.patch', '0003-More.patch'].map((name) =>
    join(repo, 'sample', name),
  );

  /** A git whose HEAD is named by how many patches it applied; it keeps what it was asked. */
  const gitOf = () => {
    const calls: { cwd: string; args: string[] }[] = [];
    const applied: string[] = [];
    const id = (count: number) => String(count).repeat(40);
    const git: RunGit = async (cwd, args) => {
      calls.push({ cwd, args });
      if (args.includes('am')) applied.push(...args.filter((arg) => arg.endsWith('.patch')));
      if (args[0] !== 'rev-parse' && args[0] !== 'log') return '';
      const back = args.map((arg) => /HEAD(?:~(\d+)|(\^+))/.exec(arg)).find((found) => found);
      const behind = Number(back?.[1] ?? back?.[2]?.length ?? 0);
      return `${id(applied.length - behind)}\n`;
    };
    return { git, calls, applied, id };
  };

  it('applies the patches in order: the first is the base, and the last makes the head', async () => {
    const { git, calls, applied, id } = gitOf();
    const made = await sampleCommitsOf(patches, scratch, git);
    assert.deepEqual(applied, patches);
    assert.deepEqual({ start: made.start, head: made.head }, { start: id(1), head: id(3) });
    const inScratch = (path: string) => !relative(scratch, path).startsWith('..');
    for (const { cwd } of calls) assert.ok(inScratch(cwd), cwd);
    // The repository that took the last patch holds both commits.
    assert.equal(calls.findLast(({ args }) => args.includes('am'))?.cwd, made.root);
  });
});

describe('escapedRunOf: the run the script brews', () => {
  const start = 'a'.repeat(40);
  const head = 'b'.repeat(40);
  const id = (number: number) => String(number).repeat(40);
  const escapedCase = (name: string, lens: string, commits = { start, head }) => ({
    [`escaped/${name}/order.md`]: 'Order',
    [`escaped/${name}/key.json`]: JSON.stringify(keyOfLens(lens)),
    [`escaped/${name}/case.json`]: JSON.stringify(commits),
  });
  const sample = {
    'lenses/planted-a/order.md': 'Order',
    'lenses/planted-a/key.json': JSON.stringify(keyOfLens('diff/test-design')),
    'lenses/planted-a/0001-Base.patch': 'base',
    'lenses/planted-a/0002-Change.patch': 'change',
    'lenses/planted-a/0003-More.patch': 'more',
  };
  const lensText = 'The new text of the lens.\n';

  /** The run of a changed text over an escaped case and a sample of a room beside the checkout. */
  const textRun = () => {
    const room = folderWith({ ...escapedCase('case-a', 'diff/correctness'), ...sample });
    const texts = folderWith({ 'diff/test-design.md': lensText });
    const checkout = folderWith({});
    const values = { cases: 'case-a,planted-a', texts, folder: 'new-1', room };
    return { room, checkout, run: escapedRunOf(escapedMode(values), checkout) };
  };

  /**
   * A git that keeps what it was asked. A patch's commit is named by the patch's number, and HEAD is
   * the last patch applied in its folder.
   */
  const gitOf = () => {
    const calls: { cwd: string; args: string[] }[] = [];
    const applied = new Map<string, string[]>();
    const git: RunGit = async (cwd, args) => {
      calls.push({ cwd, args });
      if (args.includes('am')) {
        const patches = args.filter((arg) => arg.endsWith('.patch'));
        const before = applied.get(cwd) ?? [];
        const again = before.includes(patches[0] ?? '');
        applied.set(cwd, again ? patches : [...before, ...patches]);
        return '';
      }
      if (args[0] === 'diff') return 'M\0src/a.mjs\0';
      if (args[0] === 'show') return `the text of ${args[1]}`;
      if (args.includes('--format=%s')) return 'The change\n';
      if (args[0] !== 'rev-parse' && args[0] !== 'log') return '';
      const named = args.map((arg) => /^([0-9a-f]{40})(\^\{commit\})?$/.exec(arg)).find(Boolean);
      if (named) return `${named[1]}\n`;
      const back = args.map((arg) => /HEAD(?:~(\d+)|(\^+))/.exec(arg)).find(Boolean);
      const behind = Number(back?.[1] ?? back?.[2]?.length ?? 0);
      const patch = (applied.get(cwd) ?? []).at(-1 - behind) ?? '';
      return `${id(Number(/(\d{4})-[^\\/]*$/.exec(patch)?.[1] ?? 0))}\n`;
    };
    return { git, calls };
  };

  /** Whether a call put `commit` of the repository at `from` on main of the run's bare remote. */
  const assertBase = (
    calls: ReturnType<typeof gitOf>['calls'],
    { commit, from, scratch }: { commit: string; from: string; scratch: string },
  ) => {
    const based = calls.find(({ args }) => args.includes(`${commit}:refs/heads/main`));
    assert.ok(based, JSON.stringify(calls));
    assert.ok(based.cwd === from || based.args.includes(from), JSON.stringify(based));
    assert.ok(
      calls.some(
        ({ cwd, args }) => cwd === scratch && args[0] === 'clone' && args.at(-1) === 'web',
      ),
      JSON.stringify(calls),
    );
  };

  it('brews one recipe of its cases’ lenses, with the lens files of the text', () => {
    const { run } = textRun();
    assert.deepEqual(run.names, ['case-a', 'planted-a']);
    assert.deepEqual(run.keys, {
      'case-a': keyOfLens('diff/correctness'),
      'planted-a': keyOfLens('diff/test-design'),
    });
    const files = run.breweryFiles();
    const text = files[`recipes/${run.recipe}.jsonc`] ?? '';
    assert.equal(Recipe.parse(parseJsonc(text)).name, run.recipe);
    for (const lens of ['diff/correctness', 'diff/test-design']) {
      assert.ok(lensesOfRecipe(text).includes(lens), `${lens}: ${lensesOfRecipe(text).join()}`);
    }
    assert.equal(files['lenses/diff/test-design.md'], lensText);
  });

  it('tastes through a lens a setup has a Taster for, though the text does not hold its file', () => {
    const room = folderWith(escapedCase('case-a', 'diff/necessity'));
    const texts = folderWith({ 'diff/test-design.md': lensText });
    const values = { cases: 'case-a', texts, folder: 'new-1', room };
    const run = escapedRunOf(escapedMode(values), folderWith({}));
    const tasted = lensesOfRecipe(run.breweryFiles()[`recipes/${run.recipe}.jsonc`] ?? '');
    assert.ok(tasted.includes('diff/necessity'), tasted.join());
  });

  it('reads each case’s order from the mode’s tasting room', () => {
    const { room, run } = textRun();
    assert.deepEqual(
      run.names.map((name) => run.order(name)),
      [join(room, 'escaped', 'case-a', 'order.md'), join(room, 'lenses', 'planted-a', 'order.md')],
    );
  });

  it('makes an escaped case’s target and head from its commits in the checkout', async () => {
    const { checkout, run } = textRun();
    const { git, calls } = gitOf();
    const scratch = folderWith({});
    await run.target('case-a', scratch, git);
    assertBase(calls, { commit: start, from: checkout, scratch });
    const brewed = await run.head('case-a', scratch, git);
    assert.equal(brewed.head, head);
    const diff = calls.find(({ args }) => args[0] === 'diff');
    assert.equal(diff?.cwd, checkout);
    assert.deepEqual(diff?.args.slice(-2), [start, head]);
  });

  it('makes a sample’s target and head from the commits of its patches', async () => {
    const { room, run } = textRun();
    const { git, calls } = gitOf();
    const scratch = folderWith({});
    await run.target('planted-a', scratch, git);
    const brewed = await run.head('planted-a', scratch, git);

    const patched = calls.filter(({ args }) => args.includes('am'));
    const repository = patched.at(-1)?.cwd ?? '';
    assert.ok(!relative(scratch, repository).startsWith('..'), repository);
    const patches = patched.flatMap(({ args }) => args.filter((arg) => arg.endsWith('.patch')));
    assert.deepEqual(
      [...new Set(patches)],
      ['0001-Base.patch', '0002-Change.patch', '0003-More.patch'].map((name) =>
        join(room, 'lenses', 'planted-a', name),
      ),
    );
    assertBase(calls, { commit: id(1), from: repository, scratch });

    assert.equal(brewed.head, id(3));
    assert.deepEqual(brewed.changed, ['src/a.mjs']);
    assert.equal(brewed.subject, 'The change');
    assert.deepEqual(await brewed.textsOf(brewed.changed), {
      'src/a.mjs': `the text of ${id(3)}:src/a.mjs`,
    });
    const diff = calls.find(({ args }) => args[0] === 'diff');
    assert.equal(diff?.cwd, repository);
    assert.deepEqual(diff?.args.slice(-2), [id(1), id(3)]);
    assert.equal(calls.find(({ args }) => args[0] === 'show')?.cwd, repository);
  });

  /** A checkout whose own tasting room holds `files`. */
  const checkoutWith = (files: Record<string, string>) =>
    folderWith(
      Object.fromEntries(
        Object.entries(files).map(([path, text]) => [`tasting-room/${path}`, text]),
      ),
    );

  it('runs by hand every escaped case of the checkout’s own room, and no sample', () => {
    const checkout = checkoutWith({
      ...escapedCase('case-c', 'diff/necessity'),
      ...escapedCase('case-b', 'diff/security', { start, head: id(3) }),
      ...escapedCase('case-a', 'diff/correctness'),
      ...sample,
    });
    const run = escapedRunOf(escapedMode({}), checkout);
    assert.deepEqual(run.names, ['case-a', 'case-b']);
    assert.deepEqual(run.keys, {
      'case-a': keyOf(defectOf('diff/correctness'), defectOf('diff/necessity')),
      'case-b': keyOfLens('diff/security'),
    });
    assert.equal(
      run.order('case-a'),
      join(checkout, 'tasting-room', 'escaped', 'case-a', 'order.md'),
    );
  });

  it('runs apart two cases that share a start but not a head', () => {
    const checkout = checkoutWith({
      ...escapedCase('case-a', 'diff/correctness'),
      ...escapedCase('case-b', 'diff/correctness', { start, head: id(3) }),
    });
    assert.deepEqual(escapedRunOf(escapedMode({}), checkout).names, ['case-a', 'case-b']);
  });

  it('runs apart two cases that share a head but not a start', () => {
    const checkout = checkoutWith({
      ...escapedCase('case-a', 'diff/correctness'),
      ...escapedCase('case-b', 'diff/correctness', { start: id(3), head }),
    });
    assert.deepEqual(escapedRunOf(escapedMode({}), checkout).names, ['case-a', 'case-b']);
  });

  it('brews each case of a changed text under its own name, though two share a change', () => {
    const room = folderWith({
      ...escapedCase('case-a', 'diff/correctness'),
      ...escapedCase('case-b', 'diff/correctness'),
    });
    const values = { texts: folderWith({}), folder: 'new-1', room };
    const run = escapedRunOf(escapedMode(values), folderWith({}));
    assert.deepEqual(run.names, ['case-a', 'case-b']);
  });
});

describe('the planted samples run by hand as before', () => {
  for (const sample of [
    'planted-acceptance',
    'planted-demo',
    'planted-drifted-fake',
    'planted-empty-passes',
    'planted-snapshot-only',
  ]) {
    it(`keeps the README and the numbered patches of ${sample}`, () => {
      const files = readdirSync(join(repo, 'tasting-room', 'lenses', sample));
      assert.ok(files.includes('README.md'), files.join());
      assert.ok(files.filter((name) => /^\d{4}-.+\.patch$/.test(name)).length >= 2, files.join());
    });
  }
});
