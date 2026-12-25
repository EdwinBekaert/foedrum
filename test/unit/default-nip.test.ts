// Nip, the recipe for a change whose effect stays inside the code it changes (#1877): the Maltster's
// map, one strong brewer, the nipper, that works test-first, merges main, reviews its own change once
// in a subagent through every diff lens and fixes what it agrees with, then green and the pull
// request. No test can show the nipper does it: these pin the recipe's shape, the brewer file's
// grants and inputs, the routes the fake runner walks, and the words the docs and the guidance use.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { attemptLimits } from '../../src/brewers/attempt-session.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { fold } from '../../src/engine/fold.ts';
import { pullRequestText, stepReports } from '../../src/engine/pull-request.ts';
import { type LoadedRecipes, loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Recipe } from '../../src/engine/recipes.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { parseJsonc } from '../../src/formats/jsonc.ts';
import type { Event } from '../../src/schemas/events.ts';
import { createBrewing, defaultLimits } from '../helpers/brewing.ts';
import { type Behaviour, behave, fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';
import { shippedBrewer } from '../helpers/shipped-brewer.ts';

const noFiles = readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));
const root = join(FOEDRUM_DEFAULTS, '..');

const loaded = (): Extract<LoadedRecipes, { valid: true }> => {
  const result = loadRecipes(noFiles);
  assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
  return result;
};

const nip = (): Recipe => loaded().recipes.find('nip') ?? assert.fail('the defaults ship no nip');

/** The steps `events` started, in order. */
const startedIn = (events: readonly Event[]): string[] =>
  events.flatMap((event) => (event.type === 'step.started' ? [event.stepId] : []));

/** An order brewed with the default nip; `scripts` play the steps, as the fake runner plays them. */
const brewNip = async (
  scripts: Record<string, readonly Behaviour[]>,
  limits?: Parameters<typeof createBrewing>[0]['limits'],
): Promise<Event[]> => {
  const store = openSqliteEventStore(':memory:');
  try {
    const brewing = createBrewing({
      store,
      runner: fakeBrewerRunner({ ...scripts }),
      recipes: loaded().recipes,
      clock: () => new Date('2026-12-16T12:00:00.000Z'),
      ...(limits === undefined ? {} : { limits }),
    });
    assert.ok(brewing.command({ kind: 'order', batchId: 'b1', order: { issue: 1 } }));
    const route = { kind: 'route', batchId: 'b1', recipe: 'nip', reason: 'label' } as const;
    assert.ok(brewing.command({ ...route, source: 'label' }));
    await brewing.drive();
    return [...brewing.events()];
  } finally {
    store.close();
  }
};

describe('the default nip recipe (#1877)', () => {
  it('is the file defaults/recipes/nip.jsonc, a recipe of type brew named nip that is not test-first', () => {
    const text = readFileSync(join(FOEDRUM_DEFAULTS, 'recipes', 'nip.jsonc'), 'utf8');
    const read = parseJsonc(text) as { name?: string; testFirst?: boolean };
    assert.equal(read.name, 'nip');
    // The brewer writes its own failing test, so no Gauger, red proof or survey runs before it.
    assert.equal(read.testFirst, false);
    assert.equal(nip().type, 'brew');
    assert.ok(
      loaded().defaults.includes('defaults/recipes/nip.jsonc'),
      loaded().defaults.join(', '),
    );
  });

  it('runs the map, the nipper, green, the docs step and the pull request, in that order', () => {
    const recipe = nip();
    assert.deepEqual(recipe.steps, ['map', 'nip', 'green', 'docs', 'open-pull-request']);
    assert.equal(recipe.firstStep, 'map');
    assert.equal(recipe.action('open-pull-request'), 'openPullRequest');
  });

  it("gives the map to the Maltster's map brewer and the change to the strong nipper at moderate effort", () => {
    const { brewers } = loaded();
    const map = brewers.find('nip', 'map')?.brewer;
    assert.deepEqual([map?.name, map?.model, map?.effort], ['maltster-map', 'light', 'moderate']);
    const step = brewers.find('nip', 'nip')?.brewer;
    assert.deepEqual([step?.name, step?.model, step?.effort], ['nipper', 'strong', 'moderate']);
  });

  it('has no Gauger, Cellarman, Finer, Brett or Taster step: the nipper does the cycle in one step', () => {
    const { brewers } = loaded();
    const names = nip()
      .steps.map((id) => brewers.find('nip', id)?.brewer.name)
      .filter((name) => name !== undefined);
    assert.deepEqual(names, ['maltster-map', 'nipper', 'scrivener-docs']);
    assert.equal(nip().children('taste'), undefined);
    assert.equal(loaded().checks.redProof('nip'), undefined);
  });

  it("runs pint's green checks, and sends a failed one back to the nipper, twice at most", () => {
    const { checks } = loaded();
    const recipe = nip();
    assert.deepEqual(checks.find('nip', 'green'), checks.find('pint', 'green'));
    assert.ok((checks.find('nip', 'green') ?? []).length > 0);
    assert.equal(recipe.routesTo('green', 'failed'), 'nip');
    assert.equal(recipe.maxRounds('green', 'failed'), 2);
  });

  it("sends a failing check of the pull request back to the nipper, as pint's goes back to Cellarman: two rounds", () => {
    const recipe = nip();
    assert.equal(recipe.routesTo('open-pull-request', 'pull_request'), 'nip');
    assert.equal(recipe.maxRounds('open-pull-request', 'pull_request'), 2);
  });
});

describe('the recipe nip, brewed with the fake runner (#1877)', () => {
  const done = behave.succeed();
  const all = {
    map: [done],
    nip: [done],
    green: [done],
    docs: [done],
    'open-pull-request': [done],
  };

  it('starts the map, the nipper, green, the docs step and the pull request in order, and ends the batch there', async () => {
    const events = await brewNip(all);
    assert.deepEqual(startedIn(events), ['map', 'nip', 'green', 'docs', 'open-pull-request']);
    assert.notEqual(fold(events).batches.get('b1')?.lane.kind, 'stuck');
  });

  it('sends a failed green check back to the nipper, then runs green again', async () => {
    const events = await brewNip({
      ...all,
      nip: [done, done],
      green: [behave.fail(false), done],
    });
    assert.deepEqual(startedIn(events), [
      'map',
      'nip',
      'green',
      'nip',
      'green',
      'docs',
      'open-pull-request',
    ]);
    assert.deepEqual(
      events.flatMap((event) =>
        event.type === 'step.scheduled' && event.route !== undefined
          ? [`${event.stepId}#${event.attempt} from ${event.route.from}`]
          : [],
      ),
      ['nip#2 from green'],
    );
  });

  it('goes no further, Stuck, when green still fails after two rounds back to the nipper', async () => {
    const events = await brewNip({
      ...all,
      nip: [done, done, done, done],
      green: [behave.fail(false), behave.fail(false), behave.fail(false), done],
    });
    const started = startedIn(events);
    assert.equal(started.filter((step) => step === 'green').length, 3, started.join(', '));
    assert.equal(started.filter((step) => step === 'nip').length, 3, started.join(', '));
    assert.ok(!started.includes('open-pull-request'), started.join(', '));
    assert.equal(fold(events).batches.get('b1')?.lane.kind, 'stuck');
  });

  it('puts the findings the nipper did not fix in the pull request body, each with its why', async () => {
    const unfixed = [
      {
        file: 'src/wait.ts',
        line: 12,
        severity: 'major',
        finding: 'the wait has no deadline',
        why: 'the order sets none, and a deadline is a new behaviour',
      },
    ];
    const events = await brewNip({ ...all, nip: [behave.succeedWith({ unfixed })] }, (stepId) =>
      stepId === 'nip' ? attemptLimits({ brewer: shippedBrewer('nipper').brewer }) : defaultLimits,
    );
    assert.equal(startedIn(events).at(-1), 'open-pull-request');
    const batch = fold(events).batches.get('b1');
    assert.ok(batch !== undefined);
    const { body } = pullRequestText({ title: 'Fix the wait', reports: stepReports(batch) });
    assert.match(body, /^## Findings not fixed$/m);
    assert.match(body, /src\/wait\.ts:12/);
    assert.match(body, /the wait has no deadline/);
    assert.match(body, /a deadline is a new behaviour/);
  });
});

describe('the nipper, the default brewer of nip (#1877)', () => {
  const lenses = readdirSync(join(FOEDRUM_DEFAULTS, 'lenses', 'diff'))
    .filter((file) => file.endsWith('.md'))
    .map((file) => `diff/${file.replace(/\.md$/, '')}`)
    .sort();

  it('writes and commits in the task tree, and the engine checks it wrote an out doc and commits', () => {
    const { brewer } = shippedBrewer('nipper');
    assert.equal(brewer.access, 'write');
    assert.equal(brewer.tree, 'task');
    assert.equal(brewer.produces, 'commits');
    assert.equal(brewer.git.commit, true);
    assert.ok(brewer.guards.includes('requiresOutDoc'), JSON.stringify(brewer.guards));
    assert.ok(brewer.guards.includes('requiresCommits'), JSON.stringify(brewer.guards));
  });

  it('may change the tests it writes itself, so no testsUnchanged guard holds it as it holds Cellarman', () => {
    assert.ok(!shippedBrewer('nipper').brewer.guards.includes('testsUnchanged'));
    assert.ok(shippedBrewer('cellarman').brewer.guards.includes('testsUnchanged'));
  });

  it('gets the repository checks before it ends, and the Brewery house rules', () => {
    const { brewer } = shippedBrewer('nipper');
    assert.equal(brewer.checksBeforeEnd, true);
    assert.equal(brewer.houseYeast, true);
  });

  it("answers with the pull request's sections and the findings it did not fix, its out doc schema nip", () => {
    assert.equal(shippedBrewer('nipper').brewer.output.schema, 'nip');
  });

  it("reads the order and the Maltster's map, and no Gauger's tests", () => {
    const froms = shippedBrewer('nipper').brewer.inputs.map(({ from }) => from);
    assert.ok(froms.includes('order'), froms.join(', '));
    assert.ok(froms.includes('step:map'), froms.join(', '));
    assert.ok(!froms.includes('step:gauge'), froms.join(', '));
  });

  it('reads all seven diff lenses, the files the Tasters read, as one input', () => {
    assert.equal(lenses.length, 7);
    const lensInputs = shippedBrewer('nipper').brewer.inputs.filter(({ from }) =>
      from.startsWith('lens:'),
    );
    assert.equal(lensInputs.length, 1, JSON.stringify(lensInputs));
    const named = lensInputs[0]?.from.slice('lens:'.length).split(',') ?? [];
    assert.deepEqual([...named].sort(), lenses);
  });

  it('can start a subagent and read, search and edit, with no Bash rule of its own: git comes from its grant', () => {
    const { brewer } = shippedBrewer('nipper');
    const allowed = brewer.tools?.allow ?? [];
    for (const tool of ['Read', 'Edit', 'Write', 'Grep', 'Glob']) {
      assert.ok(allowed.includes(tool), `${tool} is not allowed: ${allowed.join(', ')}`);
    }
    // Claude Code's init event reports the subagent tool as Task, and the start check compares names exactly.
    assert.ok(allowed.includes('Task'), allowed.join(', '));
    assert.ok(!allowed.some((tool) => tool.startsWith('Bash')), allowed.join(', '));
  });

  it('names the lens input and the map input in its prompt, so it knows where to read', () => {
    const { brewer, instructions } = shippedBrewer('nipper');
    for (const from of [
      'step:map',
      ...brewer.inputs.map(({ from }) => from).filter((f) => f.startsWith('lens:')),
    ]) {
      const input = brewer.inputs.find((each) => each.from === from);
      assert.ok(input !== undefined, from);
      assert.ok(instructions.includes(`{${input.name}}`), `no {${input.name}}`);
    }
  });

  it('says in its prompt what the order asks of it, in the order it does it', () => {
    const { instructions } = shippedBrewer('nipper');
    let at = -1;
    for (const word of [/failing test/i, /merge/i, /subagent/i]) {
      const found = instructions.search(word);
      assert.ok(found > at, `${word} is missing or out of order in the prompt`);
      at = found;
    }
    // Main is merged in, the review runs once, and each finding left alone is listed as unfixed.
    for (const word of [/\bmain\b/, /\bonce\b/i, /`unfixed`/]) {
      assert.match(instructions, word);
    }
  });

  it('keeps the rules every brewer that commits keeps: no key as a literal, -m for a message, no whole-suite run', () => {
    const { instructions } = shippedBrewer('nipper');
    assert.match(instructions, /git commit -F/);
    assert.match(instructions, /whole test suite/i);
    assert.match(instructions, /as a literal/);
    assert.match(instructions, /\{houseYeast\}/);
  });
});

describe("nip's guidance (ADR 0366, #1877)", () => {
  const choices = () => loaded().brewers.find('mash-in', 'innkeep')?.choices ?? [];
  const guidance = () =>
    choices().find(({ name }) => name === 'nip')?.guidance ?? assert.fail('nip is not offered');

  it('is offered with a description, for a change whose effect stays inside the code it changes', () => {
    const offered = choices().find(({ name }) => name === 'nip');
    assert.match(offered?.description ?? '', /\S/);
    assert.match(guidance().chooseWhen, /stays inside the code it changes/);
  });

  it('sends a change that can reach a lot to deep-brew, one that wants separate writers and reviewers to pint and a bug report nobody confirmed to infection-check', () => {
    const { notWhen, bestUsed } = guidance();
    const text = `${notWhen} ${bestUsed}`;
    assert.match(text, /\bpint\b/);
    assert.match(text, /\bdeep-brew\b/);
    assert.match(text, /infection-check/);
    assert.match(notWhen, /can reach a lot/);
  });
});

describe('nip in the docs and the decision record (#1877)', () => {
  const read = (...path: string[]) => readFileSync(join(root, ...path), 'utf8');

  it('has a new ADR 1877 that names the recipe, its brewer and what a Brewery with its own nip keeps', () => {
    const name = readdirSync(join(root, 'docs', 'adr')).find((file) => file.startsWith('1877-'));
    assert.ok(name !== undefined, 'no docs/adr/1877-*.md');
    const text = read('docs', 'adr', name);
    assert.match(text, /^# 1877\. /m);
    assert.match(text, /^Date: .* · Status: /m);
    assert.match(text, /nipper/);
    // The name is free; a Brewery's own recipes/nip.jsonc still shadows the default.
    assert.match(text, /recipes\/nip\.jsonc/);
    const status = text.split('\n').find((line) => line.startsWith('Date: ')) ?? '';
    const linked = [...status.matchAll(/\]\((\d{4}-[^)]+\.md)\)/g)].map((match) => match[1] ?? '');
    for (const file of linked) {
      assert.ok(readdirSync(join(root, 'docs', 'adr')).includes(file), file);
    }
  });

  it('is in the default recipes page, as a recipe row and a brewer row, with its files', () => {
    const text = read('docs', 'design', 'recipes', 'defaults.md');
    assert.match(text, /^\| Nip \|/m);
    assert.match(text, /^\| Nipper \|/m);
    assert.match(text, /defaults\/recipes\/nip\.jsonc/);
    assert.match(text, /defaults\/brewers\/nipper\.md/);
  });

  it("is in the page's list of the recipes that carry guidance, and the Nipper's row is strong at moderate", () => {
    const text = read('docs', 'design', 'recipes', 'defaults.md');
    const guided = text.split('\n').find((line) => line.includes('each carry guidance')) ?? '';
    assert.match(guided.split('each carry guidance')[0] ?? '', /Nip\b/);
    const row = text.split('\n').find((line) => line.startsWith('| Nipper |')) ?? '';
    assert.match(row, /strong \(opus\)/);
    assert.match(row, /moderate \(medium\)/);
  });

  it('is in the README, beside the other build recipes', () => {
    const text = read('README.md');
    assert.match(text, /\bNip\b/);
  });
});
