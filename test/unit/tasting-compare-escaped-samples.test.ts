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
  escapedTastingOf,
  sampleCommitsOf,
} from '../../scripts/tasting-compare/escaped.ts';
import type { RunGit } from '../../scripts/tasting-compare/harness.ts';
import { tastingModeOf } from '../../scripts/tasting-compare/options.ts';
import { parseJsonc } from '../../src/formats/jsonc.ts';
import { Recipe } from '../../src/schemas/recipe.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';
import { lensesOfRecipe } from '../helpers/text-comparison.ts';

const repo = join(import.meta.dirname, '..', '..');
const DIFF_LENSES = readdirSync(join(repo, 'defaults', 'lenses', 'diff'))
  .filter((name) => name.endsWith('.md'))
  .map((name) => `diff/${name.slice(0, -'.md'.length)}`)
  .sort();

/** A key of one defect of `lens`. */
const keyOf = (lens: string): Key => ({
  defects: [{ id: 'one', lens, file: 'a.mjs', lines: [[1, 1]], what: 'x', severity: 'major' }],
});

type Values = Parameters<typeof tastingModeOf>[0];
const escapedMode = (values: Record<string, unknown>) => {
  const mode = tastingModeOf({ escaped: true, ...values } as Values);
  assert.ok(mode.kind === 'escaped', JSON.stringify(mode));
  return mode;
};

describe('escapedTastingOf: a run of a changed text', () => {
  const mode = () => escapedMode({ cases: 'case-a', texts: 'lenses', folder: 'new-1' });

  it('tastes through the changed lens, whichever shipped diff lens it is', () => {
    assert.ok(DIFF_LENSES.includes('diff/test-design'), DIFF_LENSES.join());
    for (const lens of DIFF_LENSES) {
      const { name, text } = escapedTastingOf(mode(), { 'case-a': keyOf(lens) });
      const recipe = Recipe.parse(parseJsonc(text));
      assert.equal(recipe.name, name);
      assert.ok(lensesOfRecipe(text).includes(lens), `${lens}: ${lensesOfRecipe(text).join()}`);
    }
  });
});

describe('escapedTastingOf: a run by hand of the set', () => {
  it('still tastes through the four lenses pint ships', () => {
    const { text } = escapedTastingOf(escapedMode({}), {
      'case-a': keyOf('diff/test-design'),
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

describe('escapedCaseIn', () => {
  let dir: TempDir | undefined;
  afterEach(() => dir?.remove());
  const roomWith = (files: Record<string, string>): string => {
    dir = makeTempDir('tasting-room');
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir.path, path)), { recursive: true });
      writeFileSync(join(dir.path, path), text);
    }
    return dir.path;
  };
  const key = JSON.stringify(keyOf('diff/test-design'));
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
      key: keyOf('diff/test-design'),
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
      key: keyOf('diff/test-design'),
      patches: ['0001-First.patch', '0002-Second.patch', '0010-Third.patch'].map((name) =>
        join(sample, name),
      ),
    });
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
