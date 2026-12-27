// What a project's brewer is held to: no rule of its file names a path outside its worktree, its
// file inputs follow no link out of it, and its attempt's settings block what is outside.

import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { AttemptPlansOptions } from '../../src/brewers/attempt-plans-options.ts';
import { attemptSettings } from '../../src/brewers/attempt-settings.ts';
import { loadProjects } from '../../src/engine/project-files.ts';
import type { BreweryFile, BreweryFiles, LoadedRecipes } from '../../src/engine/recipe-files.ts';
import { shelfOf } from '../../src/engine/shelf.ts';
import type { Event } from '../../src/schemas/events.ts';
import { brewerFile, recipeFile } from '../helpers/brewery-files.ts';
import { eventBuilders } from '../helpers/events.ts';
import { about, ownFiles, valid } from '../helpers/project-files.ts';
import {
  APP,
  fakeFiles,
  planned,
  plansOver,
  SESSION,
  startedOn,
  WORKTREE,
} from '../helpers/project-plans.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const house: BreweryFiles = {
  recipes: [recipeFile('pale', [brewerStep('only', 'brewmaster')])],
  brewers: [brewerFile('brewmaster')],
};

/** The load of APP with a recipe `mild` whose one brewer, `cooper`, is the project's `file`. */
const loadWith = (file: BreweryFile, brewery: BreweryFiles = house): LoadedRecipes => {
  const own = ownFiles({
    recipes: [recipeFile('mild', [brewerStep('only', 'cooper')])],
    brewers: [file],
  });
  return loadProjects(brewery, new Map([[APP, own]]), { unsandboxed: false })({ repo: APP });
};

const allowing = (...allow: string[]): BreweryFile => brewerFile('cooper', { tools: { allow } });

describe("loadProjects: a project brewer's rule for a path outside its worktree", () => {
  const FILE = '.foedrum/brewers/cooper.md';
  const assertRefused = (rule: string): void => {
    const problems = about(loadWith(allowing('read', rule)), FILE);
    assert.ok(problems.includes(rule), `${rule} is not named in: ${problems}`);
  };

  for (const [form, rules] of [
    ['an absolute path', ['read(/etc/**)', 'read(//etc/**)', 'edit(//srv/app/**)']],
    ['the home folder', ['read(~/notes.md)']],
    ['a parent folder', ['read(../**)', 'edit(src/../../notes.md)']],
    ['a glob that can match a parent folder', ['read(.*/notes.md)', 'read({.,..}/notes.md)']],
    ['a class that spells a parent folder', ['search([.][.]/notes.md)']],
  ] as const) {
    for (const rule of rules) {
      it(`breaks the project for ${form}, naming the file and the rule ${rule}`, () => {
        assertRefused(rule);
      });
    }
  }

  for (const rule of [
    'run(cat /etc/passwd)',
    'run(cat ~/notes.md)',
    'run(cat $HOME/notes.md)',
    'run(cat ../notes.md)',
    'run(cat "/etc/passwd")',
    'run(node --import=/srv/hook.mjs test/a.test.ts)',
    'run(/opt/tool/bin/check)',
    'powershell(Get-Content C:\\Users\\ada\\notes.md)',
  ]) {
    it(`breaks the project for a shell command, naming the file and the rule ${rule}`, () => {
      assertRefused(rule);
    });
  }

  it('breaks the project for a brewer only a recipe of the Brewery names', () => {
    const own = ownFiles({
      brewers: [brewerFile('brewmaster', { tools: { allow: ['read(/etc/**)'] } })],
    });
    const load = loadProjects(house, new Map([[APP, own]]), { unsandboxed: false });
    assert.match(about(load({ repo: APP }), '.foedrum/brewers/brewmaster.md'), /read\(\/etc/);
  });

  for (const rule of [
    'read',
    'read(src/**)',
    'read(./src/**)',
    'read(.github/**)',
    'read(docs/a..b.md)',
    'read(..config/**)',
    'read(src/{a,b}/*.ts)',
    'edit(plan.md)',
    'run(npm test)',
    'run(node --test test/unit/a.test.ts)',
    'run(./scripts/check.sh)',
    'run(git log main..HEAD)',
    'run(curl *)',
  ]) {
    it(`loads a brewer whose rule stays in the worktree, ${rule}: regression test`, () => {
      const loaded = valid(loadWith(allowing(rule)));
      assert.deepStrictEqual(loaded.brewers.find('mild', 'only')?.brewer.tools.allow, [rule]);
    });
  }

  it("loads a Brewery's own brewer whose rule reads outside: regression test", () => {
    const tools = { allow: ['read(//srv/styles/**)'] };
    const brewery = {
      ...house,
      brewers: [...house.brewers, brewerFile('maltster', { tools })],
    };
    const loaded = valid(loadWith(allowing('read'), brewery));
    assert.ok(loaded.recipes.find('mild') !== undefined);
  });
});

describe("createAttemptPlans: a project's brewer", () => {
  let dir: TempDir;
  beforeEach(() => {
    dir = makeTempDir('project-bounds');
  });
  afterEach(() => dir.remove());

  const brewersOf = (file: BreweryFile) => shelfOf(valid(loadWith(file))).brewers;
  const TOOLS = { allow: ['read', 'run(npm test)'] };
  const cooper = brewerFile('cooper', { tools: TOOLS });

  /** The settings of the step's attempt `attempt` after `events`. */
  const settingsOf = async (
    events: readonly Event[],
    options?: Partial<AttemptPlansOptions>,
    attempt = 1,
  ) => {
    const plans = plansOver(events, brewersOf(cooper), {
      files: fakeFiles,
      ...options,
    });
    const plan = await planned(plans, 'only', 'b1', attempt);
    return attemptSettings(plan.permissions);
  };

  it('has reads outside its worktree blocked where no sandbox runs, and no folder added', async () => {
    const settings = await settingsOf(startedOn('mild', 'only'));
    assert.equal(settings.permissions.blockReadsOutsideWorkingDirectories, true);
    assert.equal(settings.permissions.additionalDirectories, undefined);
  });

  it('has its edit tool scoped to its worktree where no sandbox runs: regression test', async () => {
    const file = brewerFile('cooper', { tools: { allow: ['edit'] } });
    const plans = plansOver(startedOn('mild', 'only'), brewersOf(file));
    const settings = attemptSettings((await planned(plans, 'only')).permissions);
    assert.equal(settings.sandbox, undefined);
    assert.deepStrictEqual(
      settings.permissions.allow.filter((rule) => rule.startsWith('Edit')),
      ['Edit(./**)'],
    );
  });

  it('keeps that block in the session a retry resumes', async () => {
    const reason = 'claude crashed';
    const events: Event[] = [
      ...startedOn('mild', 'only'),
      eventBuilders['step.finished']({
        stepId: 'only',
        outcome: { kind: 'failed', retryable: true, reason },
      }),
      eventBuilders['step.scheduled']({ stepId: 'only', attempt: 2, retry: true }),
      eventBuilders['step.started']({
        stepId: 'only',
        attempt: 2,
        session: { id: SESSION, agent: 'claude_sub', resumes: SESSION, worktree: WORKTREE },
      }),
    ];
    const settings = await settingsOf(events, undefined, 2);
    assert.equal(settings.permissions.blockReadsOutsideWorkingDirectories, true);
  });

  it('reads the toolchain folders every brewer reads in the sandbox: regression test', async () => {
    const bin = '/home/ada/.nvm/versions/node/v24/bin';
    const settings = await settingsOf(startedOn('mild', 'only'), {
      sandbox: true,
      env: { base: { HOME: '/home/ada', PATH: `${bin}:/usr/bin` }, forced: {} },
    });
    assert.equal(settings.permissions.blockReadsOutsideWorkingDirectories, true);
    assert.deepStrictEqual(settings.sandbox?.filesystem?.allowRead, [
      '/home/ada/.nvm/versions/node/v24',
    ]);
    assert.ok(!('allowWrite' in (settings.sandbox?.filesystem ?? {})));
    assert.equal(settings.permissions.additionalDirectories, undefined);
  });

  it('gets no file that a link leads out of its worktree: regression test', async () => {
    const worktree = join(dir.path, 'worktree');
    mkdirSync(worktree, { recursive: true });
    mkdirSync(join(dir.path, 'outside'));
    writeFileSync(join(dir.path, 'outside', 'notes.md'), 'not for this brewer');
    symlinkSync(join(dir.path, 'outside'), join(worktree, 'docs'), 'junction');
    const file = brewerFile('cooper', {
      inputs: [{ name: 'notes', from: 'file:docs/notes.md', trusted: false }],
    });
    const events = startedOn('mild', 'only', worktree);
    const plans = plansOver(events, brewersOf(file), { workRoot: dir.path });
    await assert.rejects(planned(plans, 'only'), /the input "notes" was not read: .*outside/);
  });
});
