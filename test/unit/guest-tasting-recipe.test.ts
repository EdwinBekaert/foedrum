// The default recipe guest-tasting: the recipe a claimed pull request is brewed with, which
// only reviews it. It loads from the defaults, builds nothing from what a stranger wrote, has its
// Tasters read the change through all seven diff lenses and sends no finding anywhere that writes;
// the docs and the decision record say so. Pure: the defaults as files, no process.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { PULL_REQUEST_RECIPE } from '../../src/engine/pull-request-claims.ts';
import { type LoadedRecipes, loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Recipe } from '../../src/engine/recipes.ts';
import { parseJsonc } from '../../src/formats/jsonc.ts';

const root = join(FOEDRUM_DEFAULTS, '..');
const NAME = 'guest-tasting';

const loaded = (): Extract<LoadedRecipes, { valid: true }> => {
  const result = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
  assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
  return result;
};

const guest = (): Recipe =>
  loaded().recipes.find(NAME) ?? assert.fail('the defaults ship no recipe guest-tasting');

/** The ids of the recipe's steps that run a Taster. */
const tasters = (): string[] => {
  const { brewers } = loaded();
  return guest().steps.filter((id) => brewers.find(NAME, id)?.brewer.name === 'taster');
};

describe('the default recipe guest-tasting (ADR 1208b)', () => {
  it('is the file defaults/recipes/guest-tasting.jsonc, the recipe a claimed pull request is brewed with', () => {
    const files = readdirSync(join(FOEDRUM_DEFAULTS, 'recipes'));
    assert.ok(files.includes('guest-tasting.jsonc'), files.join(', '));
    const text = readFileSync(join(FOEDRUM_DEFAULTS, 'recipes', 'guest-tasting.jsonc'), 'utf8');
    const read = parseJsonc(text) as { name?: string };
    assert.equal(read.name, NAME);
    assert.equal(PULL_REQUEST_RECIPE, NAME);
    assert.ok(
      loaded().defaults.includes('defaults/recipes/guest-tasting.jsonc'),
      loaded().defaults.join(', '),
    );
  });

  it("is a recipe of type brew with test-first off: no Gauger, no red proof, no survey of the stranger's tests", () => {
    const result = loaded();
    assert.equal(guest().type, 'brew');
    assert.ok(!result.testFirst.includes(NAME), result.testFirst.join(', '));
    assert.equal(result.checks.redProof(NAME), undefined);
  });

  it('writes nothing from the pull request: no brewer that commits, and no action that opens a pull request', () => {
    const { brewers } = loaded();
    const recipe = guest();
    for (const id of recipe.steps) {
      const found = brewers.find(NAME, id);
      assert.notEqual(found?.brewer.produces, 'commits', `${id} commits`);
      assert.notEqual(found?.brewer.access, 'write', `${id} writes`);
      assert.notEqual(recipe.action(id), 'openPullRequest', `${id} opens a pull request`);
    }
  });

  it('has Tasters, and each of its Tasters runs on a brewer that is read-only', () => {
    const { brewers } = loaded();
    const found = tasters();
    assert.ok(found.length > 0, guest().steps.join(', '));
    for (const id of found) assert.equal(brewers.find(NAME, id)?.brewer.access, 'read', id);
  });

  it('has its Tasters read the change through all seven diff lenses, each lens once', () => {
    const { brewers } = loaded();
    const shipped = readdirSync(join(FOEDRUM_DEFAULTS, 'lenses', 'diff'))
      .filter((file) => file.endsWith('.md'))
      .map((file) => `diff/${file.replace(/\.md$/, '')}`)
      .sort();
    assert.equal(shipped.length, 7);
    const read = tasters().flatMap((id) => [...(brewers.find(NAME, id)?.lenses?.keys() ?? [])]);
    assert.deepEqual([...read].sort(), shipped);
  });

  it('runs a check step before its Tasters, so the Tasters read the checks as they ended', () => {
    const { checks } = loaded();
    const recipe = guest();
    const first = tasters()
      .map((id) => recipe.steps.indexOf(id))
      .sort((a, b) => a - b)[0];
    assert.ok(first !== undefined);
    const before = recipe.steps.slice(0, first);
    assert.ok(
      before.some((id) => checks.find(NAME, id) !== undefined),
      `no check step before the first Taster: ${recipe.steps.join(', ')}`,
    );
  });

  it('runs the system of a proven bump at a check step `run` between its checks and its Taster, which sends nothing back', () => {
    const { checks } = loaded();
    const recipe = guest();
    assert.deepEqual(recipe.steps.slice(0, 3), ['checks', 'run', 'taste']);
    assert.equal(recipe.check('run'), true);
    assert.equal(checks.runsSystem?.(NAME, 'run'), true);
    assert.equal(checks.runsSystem?.(NAME, 'checks'), false);
    assert.equal(checks.runsSystem?.(NAME, 'taste'), false);
    assert.equal(recipe.routesTo('run', 'failed'), undefined);
  });

  it('sends no finding of a Taster anywhere, since nothing in the recipe could write a fix', () => {
    const recipe = guest();
    for (const id of tasters()) assert.equal(recipe.routesTo(id, 'findings'), undefined, id);
  });

  it('does not send a failed check back to any step: a failed check goes on', () => {
    const { checks } = loaded();
    const recipe = guest();
    for (const id of recipe.steps.filter((step) => checks.find(NAME, step) !== undefined)) {
      assert.equal(recipe.routesTo(id, 'failed'), undefined, id);
    }
  });

  it('is never offered as a choice by the Innkeeper or the Brewmaster: regression test', () => {
    const { brewers } = loaded();
    const offered = [
      ...(brewers.find('mash-in', 'innkeep')?.choices ?? []),
      ...(brewers.find('mash', 'plan')?.choices ?? []),
    ].map(({ name }) => name);
    assert.ok(offered.length > 0, 'no recipe is offered');
    assert.ok(!offered.includes(NAME), offered.join(', '));
  });
});

describe('guest-tasting in the docs and the decision record (ADR 1208b)', () => {
  const read = (...path: string[]) => readFileSync(join(root, ...path), 'utf8');

  it('has a new ADR 1208b that names the recipe and amends 1208a, whose rule that no input gives a brewer the head it changes', () => {
    const adrs = readdirSync(join(root, 'docs', 'adr'));
    const name = adrs.find((file) => file.startsWith('1208b-'));
    assert.ok(name !== undefined, 'no docs/adr/1208b-*.md');
    const text = read('docs', 'adr', name);
    assert.match(text, /^# 1208b\. /m);
    assert.match(text, /^Date: .* · Status: /m);
    assert.match(text, /guest-tasting/);
    const status = text.split('\n').find((line) => line.startsWith('Date: ')) ?? '';
    assert.match(status, /Amends[^·]*\[1208a\]\(1208a-[^)]+\.md\)/);
    const linked = [...status.matchAll(/\]\((\d{4}[a-z]?-[^)]+\.md)\)/g)].map(
      (match) => match[1] ?? '',
    );
    for (const file of linked) assert.ok(adrs.includes(file), file);
  });

  it('names the Dependabot skip and the refusal on the unsandboxed levels in that record', () => {
    const adrs = readdirSync(join(root, 'docs', 'adr'));
    const name = adrs.find((file) => file.startsWith('1208b-')) ?? assert.fail('no 1208b');
    const text = read('docs', 'adr', name);
    assert.match(text, /Dependabot/);
    assert.match(text, /permissions-only/);
    assert.match(text, /native Windows/);
  });

  it('names web-flow as the committer of a Dependabot commit in that record', () => {
    const adrs = readdirSync(join(root, 'docs', 'adr'));
    const name = adrs.find((file) => file.startsWith('1208b-')) ?? assert.fail('no 1208b');
    assert.match(read('docs', 'adr', name), /web-flow/);
  });

  it('is in the security design page, which names the guest-tasting recipe, the Dependabot skip and web-flow', () => {
    const text = read('docs', 'design', 'security.md');
    assert.match(text, /guest-tasting/);
    assert.match(text, /Dependabot/);
    assert.match(text, /web-flow/);
  });

  it('is in the default recipes page, in its table row with the file that ships it and the seven diff lenses', () => {
    const text = read('docs', 'design', 'recipes', 'defaults.md');
    const row = text.split('\n').find((line) => line.startsWith('| Guest tasting |')) ?? '';
    assert.match(row, /defaults\/recipes\/guest-tasting\.jsonc/);
    assert.match(row, /seven diff lenses|all seven/);
    assert.match(row, /Dependabot/);
  });

  it('is in the trust boundaries, which name the Dependabot skip and the recipe that runs a stranger head', () => {
    const text = read('docs', 'trust-boundaries.md');
    assert.match(text, /Dependabot/);
    assert.match(text, /guest-tasting|guest tasting/i);
  });
});

describe('the later round of a guest tasting in the decision record (ADR 1209)', () => {
  it('has a new ADR 1209 that amends 1208b, whose Taster reads from the base, and names the refusal of a Brewery’s own pull request', () => {
    const adrs = readdirSync(join(root, 'docs', 'adr'));
    const name = adrs.find((file) => file.startsWith('1209-'));
    assert.ok(name !== undefined, 'no docs/adr/1209-*.md');
    const text = readFileSync(join(root, 'docs', 'adr', name), 'utf8');
    assert.match(text, /^# 1209\. /m);
    const status = text.split('\n').find((line) => line.startsWith('Date: ')) ?? '';
    assert.match(status, /Status: .*Amends[^·]*\[1208b\]\(1208b-[^)]+\.md\)/);
    assert.match(text, /later round/i);
    assert.match(text, /foedrum pr/);
    assert.match(text, /Brewery/);
  });
});
