// What the plan of the accepted proposals does where a clone reads no files at its base, as under
// `foedrum serve`: a rule is written, since its path has nothing to be checked against,
// and a proposal that changes a file of the base is left out with a reason that says the base was
// not read, never that the file is not there. Pure: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { planLearningChanges } from '../../src/engine/learning-changes.ts';
import { Lesson } from '../../src/schemas/lesson.ts';
import { cite, storeOf } from '../helpers/learning-store.ts';

const state = storeOf([{ batch: '1-1', handover: ['a handover line'] }]);

const rule = (repo: string) =>
  Lesson.parse({
    id: 'keep-errors',
    kind: 'rule',
    text: 'keep errors',
    sources: [cite('1-1')],
    repo,
    scope: { globs: ['src/**'] },
    ruleKind: 'semantic',
    recipe: 'stout',
  });
const retire = (repo: string) =>
  Lesson.parse({ id: 'drop-old', kind: 'retire', text: 'old', repo, rules: ['old-rule'] });
const guidance = Lesson.parse({
  id: 'say-more',
  kind: 'guidance',
  text: 'say more',
  sources: [cite('1-1')],
  recipe: 'stout',
  field: 'chooseWhen',
});

const planOf = (lesson: Lesson, brewery: Record<string, string> | undefined, web?: object) =>
  planLearningChanges({
    lessons: [lesson],
    accepted: [1],
    state,
    today: '2026-12-10',
    brewery,
    repositories: [
      { repo: 'acme/web', houseYeast: 'repo', files: web === undefined ? undefined : { ...web } },
    ],
  });

describe('a plan over a clone that reads no files at its base', () => {
  it('writes a rule of the Brewery, whose path has no base file to be checked against', () => {
    const { changes, leftOut } = planOf(rule('brewery'), undefined);
    assert.deepStrictEqual(leftOut, []);
    assert.deepStrictEqual(
      changes.map(({ repo, files }) => ({ repo, paths: files.map(({ path }) => path) })),
      [{ repo: 'brewery', paths: ['house-yeast/keep-errors.md'] }],
    );
  });

  it('writes a rule of a repository whose clone reads none, in its own folder', () => {
    const { changes, leftOut } = planOf(rule('acme/web'), {});
    assert.deepStrictEqual(leftOut, []);
    assert.deepStrictEqual(
      changes.map(({ repo, files }) => ({ repo, paths: files.map(({ path }) => path) })),
      [{ repo: 'acme/web', paths: ['.foedrum/house-yeast/keep-errors.md'] }],
    );
  });

  it('leaves out a retire of a rule, saying the base was not read and not that the rule is missing', () => {
    const { changes, leftOut } = planOf(retire('brewery'), undefined);
    assert.deepStrictEqual(changes, []);
    assert.equal(leftOut.length, 1);
    assert.match(leftOut[0]?.why ?? '', /reads no files at its base/);
    assert.doesNotMatch(leftOut[0]?.why ?? '', /not in the Brewery/);
  });

  it('leaves out a retire of a repository whose clone reads none, saying its base was not read', () => {
    const { changes, leftOut } = planOf(retire('acme/web'), {
      'house-yeast/old-rule.md': 'held',
    });
    assert.deepStrictEqual(changes, []);
    assert.match(leftOut[0]?.why ?? '', /reads no files at its base/);
  });

  it("writes a retire of a repository whose clone reads its files, though the Brewery's reads none", () => {
    const held = [
      '---',
      JSON.stringify({
        id: 'old-rule',
        scope: {},
        kind: 'semantic',
        source: 'a review',
        created: '2026-01-01',
        status: 'active',
      }),
      '---',
      'Old.',
      '',
    ].join('\n');
    const { changes, leftOut } = planOf(retire('acme/web'), undefined, {
      '.foedrum/house-yeast/old-rule.md': held,
    });
    assert.deepStrictEqual(leftOut, []);
    assert.deepStrictEqual(
      changes.map(({ repo, files }) => ({ repo, paths: files.map(({ path }) => path) })),
      [{ repo: 'acme/web', paths: ['.foedrum/house-yeast/old-rule.md'] }],
    );
  });

  it("leaves out a guidance change while the Brewery's clone reads none, though a repository's holds the recipe", () => {
    const { changes, leftOut } = planOf(guidance, undefined, {
      'defaults/recipes/stout.jsonc': 'held',
    });
    assert.deepStrictEqual(changes, []);
    assert.match(leftOut[0]?.why ?? '', /reads no files at its base/);
  });

  it("leaves out a guidance change while a repository's clone reads none, though the Brewery holds the recipe", () => {
    const { changes, leftOut } = planOf(guidance, { 'recipes/stout.jsonc': 'held' });
    assert.deepStrictEqual(changes, []);
    assert.match(leftOut[0]?.why ?? '', /reads no files at its base/);
    assert.doesNotMatch(leftOut[0]?.why ?? '', /no copy of recipe/);
  });
});
