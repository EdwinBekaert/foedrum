// What `foedrum serve` needs to know, read from the Brewery's checkout and this machine:
// pure, over the files' text, the environment and doctor's diagnosis.

import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { modelOf } from '../../src/brewers/attempt-session.ts';
import { checksEnv } from '../../src/checks/setup.ts';
import { diagnose } from '../../src/cli/doctor.ts';
import {
  attemptBase,
  attemptClone,
  type ServeInputs,
  type ServeSetup,
  serveSetup,
  setupFileProblems,
} from '../../src/cli/serve-config.ts';
import type { BreweryFile } from '../../src/engine/recipe-files.ts';
import type { ModelLevel } from '../../src/schemas/models.ts';
import { brewerForcedEnv } from '../../src/schemas/runner-env.ts';
import { breweryConfig } from '../helpers/brewery-config.ts';
import { recipeText, writerFile } from '../helpers/brewery-files.ts';
import { linux, loggedIn, macos, ran, windows } from '../helpers/doctor-facts.ts';
import { agentsFile } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import {
  agentSetup,
  anthropicNames,
  brewerEnvOf,
  brewer as cellarman,
  clone,
  config,
  home,
  local,
  MACHINE_ANTHROPIC_ENV,
  models,
  recipe,
  root,
  serveInputs,
} from '../helpers/serve-brewery.ts';
import { assertLine, defaultInputs, type OwnFiles, ownCopy } from '../helpers/turned-off.ts';

const inputs = serveInputs;
// What the helper's foedrum.jsonc maps acme/web's checks to.
const webChecks = { build: null, typecheck: null, lint: null, format: null, test: 'npm test' };

const ready = (given: ServeInputs) => {
  const result = serveSetup(given);
  assert.equal(result.kind, 'ready', result.kind === 'refused' ? result.problems.join('\n') : '');
  return result.kind === 'ready' ? result.setup : assert.fail();
};
const refused = (given: ServeInputs): string[] => {
  const result = serveSetup(given);
  return result.kind === 'refused' ? result.problems : assert.fail('serve was not refused');
};

describe('serveSetup', () => {
  it('reads everything serve needs, with the defaults of ADR 0063', () => {
    const setup = ready(inputs());
    const workRoot = join(home, '.foedrum', 'acme.brewery');
    assert.equal(setup.brewery, 'Acme/Brewery');
    assert.equal(setup.workRoot, workRoot);
    assert.equal(setup.store, join(root, '.foedrum', 'index.db'));
    assert.equal(setup.stateWorktree, join(workRoot, 'state'));
    assert.deepStrictEqual(setup.repositories, [
      {
        repo: 'acme/web',
        source: 'local',
        base: 'origin/main',
        clone,
        tools: ['run(npm test*)'],
        checks: webChecks,
      },
    ]);
    assert.deepStrictEqual(setup.github, { hostname: 'github.com' });
    assert.equal(setup.claude, '/home/brewer/.local/bin/claude');
    assert.equal(setup.sandbox, true);
    assert.deepStrictEqual(setup.brewerEnv, {
      base: { PATH: '/usr/bin', HOME: home },
      forced: brewerForcedEnv(),
    });
    assert.equal(setup.agent, 'claude_sub');
    assert.deepStrictEqual(setup.models, {
      kind: 'claude',
      models: { light: 'claude-haiku-5-5' },
      efforts: { small: 'low' },
      tasted: [],
    });
    assert.notEqual(setup.recipes.find('stout'), undefined);
    assert.equal(setup.brewers.find('stout', 'brew')?.brewer.name, 'cellarman');
    // The check steps of the recipes, which the check runner runs.
    assert.deepStrictEqual(setup.checks.find('porter', 'green'), ['test']);
    assert.equal(setup.checks.find('porter', 'brew'), undefined);
  });

  it("takes the machine's work root, the host of the Brewery's API and each repository's source and base", () => {
    const workRoot = resolve('work');
    const setup = ready(
      inputs({
        files: {
          ...inputs().files,
          config: config(
            { githubApi: 'https://ghe.example/api/v3' },
            { source: 'managed', base: 'develop' },
          ),
          local: local({ workRoot }),
        },
        diagnosis: diagnose(windows),
      }),
    );
    assert.equal(setup.workRoot, workRoot);
    assert.deepStrictEqual(setup.github, { hostname: 'ghe.example' });
    assert.deepStrictEqual(setup.repositories, [
      {
        repo: 'acme/web',
        source: 'managed',
        base: 'origin/develop',
        clone,
        tools: ['run(npm test*)'],
        checks: webChecks,
      },
    ]);
    assert.equal(setup.sandbox, false);
  });

  it("passes on the Brewery's house-yeast rule files and where each repository keeps its own (ADR 0169)", () => {
    const rules = [{ path: 'house-yeast/cents.md', text: 'cents' }];
    const setup = ready(
      inputs({
        files: {
          ...inputs().files,
          config: config({}, { houseYeast: 'brewery' }),
          houseYeast: rules,
        },
      }),
    );
    assert.deepStrictEqual(setup.houseYeast, rules);
    assert.equal(setup.repositories[0]?.houseYeast, 'brewery');
    assert.equal(ready(inputs()).repositories[0]?.houseYeast, undefined);
  });

  it("passes on the Brewery's test map of a repository whose map it keeps (ADR 0274)", () => {
    const testMaps = [
      { path: 'test-maps/acme/api.jsonc', text: 'the map of acme/api' },
      { path: 'test-maps/Acme/Web.jsonc', text: 'the map of acme/web' },
    ];
    const kept = (testMap: 'repo' | 'brewery', maps = testMaps) =>
      ready(
        inputs({
          files: { ...inputs().files, config: config({}, { testMap }), testMaps: maps },
        }),
      ).repositories[0]?.testMap;
    assert.deepStrictEqual(kept('brewery'), { text: 'the map of acme/web' });
    // The repository's own, read with git at each commit.
    assert.equal(kept('repo'), undefined);
    assert.deepStrictEqual(kept('brewery', testMaps.slice(0, 1)), {});
    const unreadable = [{ path: 'test-maps/acme/web.jsonc', unreadable: 'EACCES' }];
    assert.deepStrictEqual(
      refused(
        inputs({
          files: {
            ...inputs().files,
            config: config({}, { testMap: 'brewery' }),
            testMaps: unreadable,
          },
        }),
      ),
      ['test-maps/acme/web.jsonc: the test map of acme/web cannot be read: EACCES'],
    );
  });

  it('refuses a Brewery whose test-maps folder cannot be read, for a repository whose map it keeps (review of #715)', () => {
    const keptIn = (testMap: 'repo' | 'brewery') =>
      serveSetup(
        inputs({
          files: {
            ...inputs().files,
            config: config({}, { testMap }),
            testMaps: [{ path: 'test-maps', unreadable: 'ENOTDIR' }],
          },
        }),
      );
    const refusedHere = keptIn('brewery');
    assert.deepStrictEqual(refusedHere.kind === 'refused' ? refusedHere.problems : [], [
      'test-maps: the test map of acme/web cannot be read: ENOTDIR',
    ]);
    // A repository that keeps its own map reads no Brewery map.
    assert.equal(keptIn('repo').kind, 'ready');
  });

  it("passes on each repository's sensitive paths, and none when it names none (ADR 0201)", () => {
    const sensitivePaths = ['.github/workflows/**', 'src/auth/**'];
    const setup = ready(
      inputs({ files: { ...inputs().files, config: config({}, { sensitivePaths }) } }),
    );
    assert.deepStrictEqual(setup.repositories[0]?.sensitivePaths, sensitivePaths);
    assert.equal(ready(inputs()).repositories[0]?.sensitivePaths, undefined);
  });

  it('finds the clone of a repository whose name the two files spell in another case', () => {
    const setup = ready(
      inputs({
        files: {
          ...inputs().files,
          config: config().replace('"acme/web"', '"Acme/Web"'),
          local: JSON.stringify({ clones: { 'acme/WEB': clone } }),
        },
      }),
    );
    assert.equal(setup.repositories[0]?.clone, clone);
  });

  it("names the clone a repository's attempt worktrees are added to, as serve does (ADR 0092)", () => {
    const files = { config: config(), local: local() };
    assert.equal(attemptClone(files, home, 'acme/web'), clone);
    // Another spelling of the name is the same repository.
    assert.equal(attemptClone(files, home, 'Acme/WEB'), clone);
    const managed = { config: config({}, { source: 'managed' }), local: undefined };
    assert.equal(
      attemptClone(managed, home, 'acme/web'),
      join(home, '.foedrum', 'acme.brewery', 'acme.web', 'clone.git'),
    );
    const workRoot = resolve('work');
    assert.equal(
      attemptClone({ ...managed, local: local({ workRoot }) }, home, 'acme/web'),
      join(workRoot, 'acme.web', 'clone.git'),
    );
  });

  it("names the ref of a repository's base in its clone, main unless the file names another", () => {
    assert.equal(attemptBase(config(), 'acme/web'), 'refs/remotes/origin/main');
    // Another spelling of the name is the same repository.
    const other = config({}, { base: 'develop' });
    assert.equal(attemptBase(other, 'Acme/WEB'), 'refs/remotes/origin/develop');
  });

  it('names no base for a repository the file does not name, or a file that does not read', () => {
    assert.equal(attemptBase(config(), 'acme/other'), undefined);
    assert.equal(attemptBase(undefined, 'acme/web'), undefined);
    assert.equal(attemptBase('{ not jsonc', 'acme/web'), undefined);
  });

  it('names no clone for a repository the files do not name, or files that do not read', () => {
    const files = { config: config(), local: local() };
    assert.equal(attemptClone(files, home, 'acme/other'), undefined);
    assert.equal(attemptClone({ ...files, local: undefined }, home, 'acme/web'), undefined);
    assert.equal(attemptClone({ ...files, config: undefined }, home, 'acme/web'), undefined);
    assert.equal(attemptClone({ ...files, config: '{ not jsonc' }, home, 'acme/web'), undefined);
    assert.equal(attemptClone({ ...files, local: '{ "clones": 1 }' }, home, 'acme/web'), undefined);
    // A managed clone lies in the work root, which needs the Brewery's name.
    const noBrewery = config({ brewery: undefined }, { source: 'managed' });
    assert.equal(
      attemptClone({ config: noBrewery, local: undefined }, home, 'acme/web'),
      undefined,
    );
  });

  it('runs without .foedrum/local.jsonc when every repository is managed', () => {
    const setup = ready(
      inputs({
        files: { ...inputs().files, config: config({}, { source: 'managed' }), local: undefined },
      }),
    );
    assert.deepStrictEqual(setup.repositories, [
      {
        repo: 'acme/web',
        source: 'managed',
        base: 'origin/main',
        tools: ['run(npm test*)'],
        checks: webChecks,
      },
    ]);
  });

  it('refuses with one line per problem, all at once', () => {
    // models.jsonc is optional, so the second problem is a file that does not read.
    const problems = refused(
      inputs({
        env: {},
        files: { ...inputs().files, config: undefined, models: '{' },
      }),
    );
    assert.equal(problems.length, 2);
    assert.equal(
      problems[0],
      `foedrum.jsonc: not found in ${root}; run foedrum serve in the Brewery's checkout`,
    );
    assert.match(problems[1] ?? '', /^models\.jsonc: /);
  });

  it('refuses a config without the Brewery, and a local repository without its clone', () => {
    assert.deepStrictEqual(
      refused(
        inputs({
          files: { ...inputs().files, config: config({ brewery: undefined }), local: undefined },
        }),
      ),
      [
        'foedrum.jsonc: name the Brewery with "brewery": "<owner>/<name>"',
        '.foedrum/local.jsonc: acme/web has the source local, so name its clone in "clones"',
      ],
    );
  });

  it('refuses files that do not pass their schemas', () => {
    const problems = refused(
      inputs({
        files: {
          ...inputs().files,
          config: '{ "repositories": 1 }',
          local: '{ "workRoot": "relative" }',
          models: '{ "claude_sub": { "kind": "claude", "models": { "Light": "x" } } }',
        },
      }),
    );
    assert.deepStrictEqual(
      problems.map((problem) => problem.split(':')[0]),
      ['foedrum.jsonc', '.foedrum/local.jsonc', 'models.jsonc'],
    );
  });

  it('refuses a Brewery without a repository: no attempt could get a worktree', () => {
    const empty = JSON.stringify(
      breweryConfig({ brewery: 'acme/brewery', users: ['ann'], repositories: {} }),
    );
    assert.deepStrictEqual(refused(inputs({ files: { ...inputs().files, config: empty } })), [
      'foedrum.jsonc: list at least one repository under "repositories" for foedrum serve',
    ]);
  });

  describe('the schedules of foedrum.jsonc (#1893)', () => {
    const withSchedules = (...schedules: unknown[]) =>
      inputs({ files: { ...inputs().files, config: config({ schedules }) } });
    const good = { recipe: 'stout', every: '7d', repository: 'acme/web' };

    it("serves a Brewery whose schedules name the Brewery's recipes and repositories", () => {
      ready(withSchedules(good, { recipe: 'porter', every: '28d' }));
    });

    it('refuses an entry whose recipe the Brewery does not have, with one line that names it', () => {
      ready(withSchedules(good));
      const problems = refused(withSchedules(good, { recipe: 'nap', every: '7d' }));
      assert.equal(problems.length, 1, problems.join('\n'));
      assert.match(problems[0] ?? '', /^foedrum\.jsonc: .*schedule/);
      assert.match(problems[0] ?? '', /\bnap\b/);
      assert.equal((problems[0] ?? '').includes('\n'), false);
    });

    it("refuses an entry whose repository is not one of the Brewery's, with one line that names it", () => {
      ready(withSchedules(good));
      const problems = refused(
        withSchedules(good, { recipe: 'stout', every: '7d', repository: 'acme/other' }),
      );
      assert.equal(problems.length, 1, problems.join('\n'));
      assert.match(problems[0] ?? '', /^foedrum\.jsonc: .*schedule/);
      assert.match(problems[0] ?? '', /acme\/other/);
      assert.equal((problems[0] ?? '').includes('\n'), false);
    });

    it('gives one line for each entry that is refused', () => {
      ready(withSchedules(good));
      const problems = refused(
        withSchedules({ recipe: 'nap', every: '7d' }, good, {
          recipe: 'stout',
          every: '7d',
          repository: 'acme/other',
        }),
      );
      assert.equal(problems.length, 2, problems.join('\n'));
    });
  });

  it('refuses a brewer whose model level models.jsonc does not have', () => {
    assert.deepStrictEqual(
      refused(inputs({ files: { ...inputs().files, models: models('strong') } })),
      [
        'recipes/stout.jsonc: step "brew" of the brewer "cellarman" names the level "light", which the agent "claude_sub" in models.jsonc has no model for',
        'recipes/porter.jsonc: step "brew" of the brewer "cellarman" names the level "light", which the agent "claude_sub" in models.jsonc has no model for',
      ],
    );
  });

  it("refuses recipe files that do not load, with doctor's line", () => {
    const problems = refused(
      inputs({
        files: {
          ...inputs().files,
          brewery: { recipes: [{ path: 'recipes/stout.jsonc', text: '{' }], brewers: [] },
        },
      }),
    );
    assert.equal(problems.length, 1);
    assert.match(
      problems[0] ?? '',
      /^the Brewery's recipes are not valid: recipes\/stout\.jsonc: /,
    );
  });

  // Foedrum reaches GitHub only through gh's own login.
  it('refuses without a gh login for its host, with the line to run', () => {
    const facts = linux();
    facts.github = {
      ...loggedIn('ghe.example'),
      login: ran(
        '',
        'You are not logged into any GitHub hosts. To log in, run: gh auth login\n',
        1,
      ),
    };
    assert.deepStrictEqual(refused(inputs({ diagnosis: diagnose(facts) })), [
      'gh is not logged in to ghe.example: run gh auth login --hostname ghe.example',
    ]);
  });

  it("refuses what doctor finds missing, with doctor's fix", () => {
    const problems = refused(inputs({ diagnosis: diagnose(linux({ claude: undefined })) }));
    assert.equal(problems.length, 1);
    assert.match(problems[0] ?? '', /^claude/);
  });

  // Foedrum reaches GitHub only through gh's own login.
  it('needs no GitHub token, and keeps none that the environment has', () => {
    const without = ready(inputs({ env: {} }));
    assert.deepStrictEqual(without.github, { hostname: 'github.com' });
    const withTokens = ready(inputs({ env: { GH_TOKEN: 'ghp_x', GITHUB_TOKEN: 'ghp_y' } }));
    assert.doesNotMatch(JSON.stringify(withTokens), /ghp_x|ghp_y/);
  });

  it("keeps no GitHub token in the brewers' environment", () => {
    const setup = ready(
      inputs({ env: { PATH: '/usr/bin', GH_TOKEN: 'ghp_x', GITHUB_TOKEN: 'ghp_y' } }),
    );
    assert.deepStrictEqual(setup.brewerEnv.base, { PATH: '/usr/bin' });
  });

  describe("the machine's own claude variables", () => {
    const machine = { PATH: '/usr/bin', HOME: home };

    it("a key in the machine's environment does not reach a brewer", () => {
      const env = brewerEnvOf(
        agentSetup(undefined, { ...machine, ANTHROPIC_API_KEY: 'a key of the machine' }),
      );
      assert.deepStrictEqual(anthropicNames(env), []);
      assert.equal(env.PATH, '/usr/bin');
    });

    it("a token, a profile and an address in the machine's environment do not reach a brewer", () => {
      const { ANTHROPIC_API_KEY: _, ...others } = MACHINE_ANTHROPIC_ENV;
      const env = brewerEnvOf(agentSetup(undefined, { ...machine, ...others }));
      assert.deepStrictEqual(anthropicNames(env), []);
      assert.equal(env.PATH, '/usr/bin');
    });

    it("gives check steps and a repository's setup no ANTHROPIC_* variable of the machine: regression test", () => {
      const setup = agentSetup(undefined, { ...machine, ...MACHINE_ANTHROPIC_ENV });
      const env = checksEnv(setup.brewerEnv, 'linux');
      assert.deepStrictEqual(anthropicNames(env), []);
      assert.equal(env.PATH, '/usr/bin');
    });
  });

  // With it set, claude runs in the permission mode "default", which a background attempt cannot use.
  it('forces no CLAUDE_CODE_SUBPROCESS_ENV_SCRUB for an agent with a login in its env', () => {
    const { forced } = agentSetup({ env: { ANTHROPIC_API_KEY: 'a login of the agent' } }).brewerEnv;
    assert.equal(forced.GIT_TERMINAL_PROMPT, '0');
    assert.equal('CLAUDE_CODE_SUBPROCESS_ENV_SCRUB' in forced, false);
  });

  it('runs the intake for the allow-listed users, one batch at a time, polling every minute (ADR 0068)', () => {
    assert.deepStrictEqual(ready(inputs()).intake, {
      users: ['ann'],
      capacity: 1,
      openOrders: 3,
      pollEveryMs: 60_000,
      repositories: [],
    });
  });

  it("takes the concurrency, the polling interval and each repository's intake from foedrum.jsonc", () => {
    const setup = ready(
      inputs({
        files: {
          ...inputs().files,
          config: config(
            { users: ['ann', 'bob'], concurrency: 3, openOrders: 4, pollEvery: '5m' },
            { alias: 'web', intake: { labels: ['foedrum'], milestone: 'M1' } },
          ),
        },
      }),
    );
    assert.deepStrictEqual(setup.intake, {
      users: ['ann', 'bob'],
      capacity: 3,
      openOrders: 4,
      pollEveryMs: 300_000,
      repositories: [
        { repo: 'acme/web', alias: 'web', filter: { labels: ['foedrum'], milestone: 'M1' } },
      ],
    });
  });

  it('takes the cap on check steps from foedrum.jsonc, and none when it sets none (ADR 0526)', () => {
    const capped = inputs({
      files: { ...inputs().files, config: config({ checkConcurrency: 2 }) },
    });
    assert.equal(ready(capped).checkConcurrency, 2);
    assert.equal(ready(inputs()).checkConcurrency, undefined);
  });

  it('takes lessonRepeats from foedrum.jsonc, and 2 when it sets none (ADR 0908e)', () => {
    const repeated = (lessonRepeats: number) =>
      ready(
        inputs({ files: { ...inputs().files, config: config({ lessonRepeats }) } }),
      ) as unknown as { lessonRepeats?: number };
    assert.equal(repeated(1).lessonRepeats, 1);
    assert.equal(repeated(4).lessonRepeats, 4);
    assert.equal((ready(inputs()) as unknown as { lessonRepeats?: number }).lessonRepeats, 2);
  });

  it('takes planning.subOrderLines from foedrum.jsonc, and 1500 when it sets none (#1802)', () => {
    const sized = (subOrderLines: number) =>
      ready(
        inputs({ files: { ...inputs().files, config: config({ planning: { subOrderLines } }) } }),
      ) as unknown as { subOrderLines?: number };
    assert.equal(sized(800).subOrderLines, 800);
    assert.equal(sized(2400).subOrderLines, 2400);
    assert.equal((ready(inputs()) as unknown as { subOrderLines?: number }).subOrderLines, 1500);
  });

  it('serve passes subOrderMostLines from the Brewery config, 2500 when unset', () => {
    const most = (planning: Record<string, number>) =>
      ready(inputs({ files: { ...inputs().files, config: config({ planning }) } })) as unknown as {
        subOrderMostLines?: number;
      };
    assert.equal(most({ subOrderMostLines: 3200 }).subOrderMostLines, 3200);
    assert.equal(most({ subOrderLines: 900 }).subOrderMostLines, 2500);
    assert.equal(
      (ready(inputs()) as unknown as { subOrderMostLines?: number }).subOrderMostLines,
      2500,
    );
  });

  it('refuses a Brewery without an allow-listed user: nothing could be ordered', () => {
    for (const users of [undefined, []]) {
      const problems = refused(inputs({ files: { ...inputs().files, config: config({ users }) } }));
      assert.deepStrictEqual(problems, [
        'foedrum.jsonc: list the GitHub users who may order work under "users"',
      ]);
    }
  });
});

describe("setupFileProblems: the Brewery's own files, as foedrum recipe and foedrum order check them (#1174)", () => {
  /** doctor's diagnosis of a machine where gh has no login for the Brewery's host. */
  const noLogin = () => {
    const facts = linux();
    facts.github = {
      ...loggedIn('github.com'),
      login: ran(
        '',
        'You are not logged into any GitHub hosts. To log in, run: gh auth login\n',
        1,
      ),
    };
    return diagnose(facts);
  };

  it('finds nothing in files that pass', () => {
    assert.deepStrictEqual(setupFileProblems(inputs()), []);
  });

  it('finds nothing wrong without a gh login, so an order can be placed offline', () => {
    assert.deepStrictEqual(setupFileProblems(inputs({ diagnosis: noLogin() })), []);
    // The same machine refuses serve, which does need the login.
    assert.equal(serveSetup(inputs({ diagnosis: noLogin() })).kind, 'refused');
  });

  it('refuses a models.jsonc that does not pass, with its line', () => {
    const problems = setupFileProblems(
      inputs({
        files: {
          ...inputs().files,
          models: '{ "claude_sub": { "kind": "claude", "models": { "Light": "x" } } }',
        },
      }),
    );
    assert.equal(problems.length, 1);
    assert.match(problems[0] ?? '', /^models\.jsonc: /);
  });

  it('refuses a brewer whose model level models.jsonc does not have, as serve does', () => {
    assert.deepStrictEqual(
      setupFileProblems(inputs({ files: { ...inputs().files, models: models('strong') } })),
      [
        'recipes/stout.jsonc: step "brew" of the brewer "cellarman" names the level "light", which the agent "claude_sub" in models.jsonc has no model for',
        'recipes/porter.jsonc: step "brew" of the brewer "cellarman" names the level "light", which the agent "claude_sub" in models.jsonc has no model for',
      ],
    );
  });

  it('refuses a foedrum.jsonc that is not there and a local.jsonc that does not read, all at once', () => {
    const problems = setupFileProblems(
      inputs({ files: { ...inputs().files, config: undefined, local: '{' } }),
    );
    assert.equal(problems.length, 2);
    assert.equal(
      problems[0],
      `foedrum.jsonc: not found in ${root}; run foedrum serve in the Brewery's checkout`,
    );
    assert.match(problems[1] ?? '', /^\.foedrum\/local\.jsonc: /);
  });

  it('refuses a local repository without its clone', () => {
    assert.deepStrictEqual(
      setupFileProblems(inputs({ files: { ...inputs().files, local: '{}' } })),
      ['.foedrum/local.jsonc: acme/web has the source local, so name its clone in "clones"'],
    );
  });

  it('names only the files when the files and the login are both wrong', () => {
    const problems = setupFileProblems(
      inputs({
        diagnosis: noLogin(),
        files: { ...inputs().files, models: '{' },
      }),
    );
    assert.equal(problems.length, 1);
    assert.match(problems[0] ?? '', /^models\.jsonc: /);
  });
});

describe('serveSetup: the isolation level of check steps (ADR 0076)', () => {
  const requires = (minimum: string) => config({ isolation: { minimum } });

  it('refuses a Brewery that requires the sandboxed level when its check steps would run below it, and only then', () => {
    const files = inputs().files;
    const problems = refused(
      inputs({
        platform: 'win32',
        files: { ...files, config: requires('sandboxed') },
        diagnosis: diagnose(windows),
      }),
    );
    assert.deepStrictEqual(problems, [
      'foedrum.jsonc requires the sandboxed isolation level, and check steps would run at permissions only (native Windows has no sandbox for shell commands)',
    ]);
    // Where the level is sandboxed, where the Brewery requires no more, or without a check step.
    ready(inputs({ files: { ...files, config: requires('sandboxed') } }));
    const onWindows = { platform: 'win32', diagnosis: diagnose(windows) } as const;
    ready(inputs({ ...onWindows, files: { ...files, config: requires('permissions only') } }));
    const stoutOnly = { ...files.brewery, recipes: files.brewery.recipes.slice(0, 1) };
    ready(
      inputs({
        ...onWindows,
        files: { ...files, config: requires('sandboxed'), brewery: stoutOnly },
      }),
    );
  });

  // A setup runs in the check sandbox, network kept, wherever a check does; on Linux in a network
  // namespace of its own, away from the host's abstract Unix sockets.
  it("meets a sandboxed minimum with a repository's setup on macOS and Linux, and refuses it with the checks' line on Windows", () => {
    const files = inputs().files;
    const sandboxed = config(
      { isolation: { minimum: 'sandboxed' } },
      {
        setup: { command: 'npm ci', timeout: '10m' },
      },
    );
    ready(
      inputs({
        platform: 'darwin',
        files: { ...files, config: sandboxed },
        diagnosis: diagnose(macos),
      }),
    );
    ready(inputs({ files: { ...files, config: sandboxed } }));
    // Without a setup, or without the minimum, Linux starts too.
    ready(inputs({ files: { ...files, config: requires('sandboxed') } }));
    ready(
      inputs({
        files: { ...files, config: config({}, { setup: { command: 'npm ci', timeout: '10m' } }) },
      }),
    );
    const problems = refused(
      inputs({
        platform: 'win32',
        files: { ...files, config: sandboxed },
        diagnosis: diagnose(windows),
      }),
    );
    assert.deepStrictEqual(problems, [
      'foedrum.jsonc requires the sandboxed isolation level, and check steps would run at permissions only (native Windows has no sandbox for shell commands)',
    ]);
  });

  // A setup also runs before every fresh brewer attempt, so a recipe without a check step runs it
  // too.
  it("refuses a sandboxed minimum with a repository's setup on native Windows without a check step, and meets it on Linux and macOS", () => {
    const files = inputs().files;
    const stoutOnly = { ...files.brewery, recipes: files.brewery.recipes.slice(0, 1) };
    const sandboxed = config(
      { isolation: { minimum: 'sandboxed' } },
      { setup: { command: 'npm ci', timeout: '10m' } },
    );
    const noChecks = { ...files, config: sandboxed, brewery: stoutOnly };
    ready(inputs({ files: noChecks }));
    assert.deepStrictEqual(
      refused(inputs({ platform: 'win32', files: noChecks, diagnosis: diagnose(windows) })),
      [
        "foedrum.jsonc requires the sandboxed isolation level, and acme/web's setup runs outside a sandbox on native Windows",
      ],
    );
    ready(inputs({ platform: 'darwin', files: noChecks, diagnosis: diagnose(macos) }));
  });

  it('says that check steps run unsandboxed on native Windows only', () => {
    assert.equal(ready(inputs()).unsandboxedChecks, false);
    const windowsSetup = ready(inputs({ platform: 'win32', diagnosis: diagnose(windows) }));
    assert.equal(windowsSetup.unsandboxedChecks, true);
    // Linux below the sandboxed level still runs checks in bwrap, or not at all.
    const bare = ready(
      inputs({
        diagnosis: { ...diagnose(linux()), isolation: { level: 'permissions only', why: 'x' } },
      }),
    );
    assert.equal(bare.unsandboxedChecks, false);
  });
});

// Foedrum's defaults map their own model levels and efforts, and a Brewery's models.jsonc merges
// over them entry by entry.
describe("serveSetup: Foedrum's default models (ADR 0153)", () => {
  // A default Gauger that names `model`, brewing the one step of a Brewery recipe.
  const gauger = cellarman.replace('"name": "cellarman"', '"name": "gauger"');
  // Recipe stout's one step, the Gauger's on `model`.
  const gaugerRecipe = (model: ModelLevel) =>
    JSON.stringify({
      ...JSON.parse(recipe),
      steps: [
        brewerStep('brew', 'gauger', { model, effort: 'small' }),
        { action: 'openPullRequest' },
      ],
    });
  const defaultModels = (
    claude: Record<string, unknown> = { models: { standard: 'sonnet' } },
  ): BreweryFile => ({
    path: 'defaults/models.jsonc',
    text: agentsFile({ claude_sub: { efforts: { small: 'low' }, ...claude } }),
  });
  const own = (models: Record<string, string>) => agentsFile({ claude_sub: { models } });

  /** serve's inputs for a Brewery with the default Gauger, `own` as its models.jsonc. */
  const withGauger = (
    own: string | undefined,
    defaults: { model?: ModelLevel; models?: BreweryFile } = {},
  ) => {
    const { model = 'standard', models: defaultFile = defaultModels() } = defaults;
    return inputs({
      files: {
        ...inputs().files,
        models: own,
        brewery: {
          recipes: [{ path: 'recipes/stout.jsonc', text: gaugerRecipe(model) }],
          brewers: [],
          defaults: {
            brewers: [{ path: 'defaults/brewers/gauger.md', text: gauger }],
            models: defaultFile,
          },
        },
      },
    });
  };
  const gaugerModel = (setup: ServeSetup): string => {
    const found = setup.brewers.find('stout', 'brew');
    assert.ok(found !== undefined, 'the recipe has no brew step');
    return modelOf(setup.models, found.brewer);
  };

  it('is ready without models.jsonc, and the Gauger resolves the default standard: sonnet', () => {
    const setup = ready(withGauger(undefined));
    assert.equal(gaugerModel(setup), 'sonnet');
    assert.deepStrictEqual(setup.models.models, { standard: 'sonnet' });
  });

  it('lets a Brewery entry replace the default of its level and keeps every other default level', () => {
    const setup = ready(
      withGauger(own({ standard: 'claude-sonnet-5-5' }), {
        models: defaultModels({ models: { standard: 'sonnet', strong: 'opus' } }),
      }),
    );
    assert.equal(gaugerModel(setup), 'claude-sonnet-5-5');
    assert.deepStrictEqual(setup.models.models, {
      standard: 'claude-sonnet-5-5',
      strong: 'opus',
    });
  });

  it('keeps the default standard for a Brewery that maps only another level, and resolves that level too', () => {
    const setup = ready(withGauger(own({ strong: 'claude-opus-5-5' })));
    assert.equal(gaugerModel(setup), 'sonnet');
    assert.deepStrictEqual(setup.models.models, {
      standard: 'sonnet',
      strong: 'claude-opus-5-5',
    });
    // A brewer that names the Brewery's level resolves it.
    const strong = ready(withGauger(own({ strong: 'claude-opus-5-5' }), { model: 'strong' }));
    assert.equal(gaugerModel(strong), 'claude-opus-5-5');
  });

  it('refuses a step whose level neither the default nor the Brewery maps, by its recipe file', () => {
    const line =
      'recipes/stout.jsonc: step "brew" of the brewer "gauger" names the level "strong", which the agent "claude_sub" in models.jsonc has no model for';
    assert.deepStrictEqual(refused(withGauger(undefined, { model: 'strong' })), [line]);
    assert.deepStrictEqual(
      refused(withGauger(own({ light: 'claude-haiku-5-5' }), { model: 'strong' })),
      [line],
    );
  });

  it('needs no models.jsonc, but refuses one that does not pass the schema or does not read, with its line', () => {
    ready(withGauger(undefined));
    for (const text of [
      '{ "claude_sub": { "kind": "claude", "models": { "Light": "x" } } }',
      '{',
    ]) {
      const problems = refused(withGauger(text));
      assert.equal(problems.length, 1, problems.join('\n'));
      assert.match(problems[0] ?? '', /^models\.jsonc: /);
    }
  });

  it('refuses a default models.jsonc that does not pass, does not read or cannot be read, with a line naming its defaults/ path (ADR 0098)', () => {
    const mapped = own({ standard: 'claude-sonnet-5-5' });
    const broken: BreweryFile[] = [
      { path: 'defaults/models.jsonc', text: '{' },
      {
        path: 'defaults/models.jsonc',
        text: '{ "claude_sub": { "kind": "claude", "models": { "Standard": "sonnet" } } }',
      },
      { path: 'defaults/models.jsonc', unreadable: 'EACCES' },
    ];
    for (const file of broken) {
      // With the Brewery's own file mapping standard, only the default is at fault.
      for (const text of [mapped, undefined]) {
        const problems = refused(withGauger(text, { models: file }));
        assert.ok(
          problems.some((problem) => problem.startsWith('defaults/models.jsonc: ')),
          problems.join('\n'),
        );
      }
    }
  });

  it('refuses a broken default and a broken Brewery models.jsonc with a line each, at once', () => {
    const problems = refused(
      withGauger('{', { models: { path: 'defaults/models.jsonc', text: '{' } }),
    );
    assert.ok(
      problems.some((problem) => problem.startsWith('defaults/models.jsonc: ')),
      problems.join('\n'),
    );
    assert.ok(
      problems.some((problem) => problem.startsWith('models.jsonc: ')),
      problems.join('\n'),
    );
  });
});

// foedrum.jsonc names the agent every brewer step runs on; models.jsonc holds each agent's own
// levels, efforts, tasted list and extra settings, merged over Foedrum's defaults of the same name.
describe('serveSetup: the agent the Brewery names (ADR 1597)', () => {
  /** The level and effort the recipes of the helper Brewery name, mapped as an agent must map them. */
  const mapped = { models: { light: 'claude-haiku-5-5' }, efforts: { small: 'low' } };
  const tasted = {
    brewer: 'cellarman',
    recipe: 'stout',
    level: 'light',
    effort: 'small',
    model: 'claude-haiku-5-5',
    passed: 9,
    runs: 10,
    baseline: { passed: 8, runs: 10, model: 'claude-sonnet-5-5' },
    tokensPerOrder: 1000,
    tokensPerOrderSplit: { output: 100, cacheRead: 700, cacheWrite: 100, input: 100 },
    date: '2026-11-20',
  };
  const helper = '/home/ann/bin/anthropic-key-helper';
  /** serve's inputs for a Brewery that names `agent` (none when undefined) over `own` and Foedrum's `defaults`. */
  const named = (agent: string | undefined, own: string | undefined, defaults?: string) =>
    inputs({
      files: {
        ...inputs().files,
        config: config(agent === undefined ? {} : { agent }),
        models: own,
        brewery: {
          ...inputs().files.brewery,
          ...(defaults === undefined
            ? {}
            : {
                defaults: {
                  brewers: [],
                  models: { path: 'defaults/models.jsonc', text: defaults },
                },
              }),
        },
      },
    });
  const both = agentsFile({
    claude_sub: { ...mapped, tasted: [tasted] },
    claude_api: {
      settings: { apiKeyHelper: helper },
      models: { light: 'claude-sonnet-5-5', strong: 'claude-opus-5-5' },
      efforts: { small: 'max' },
    },
  });

  it('takes the agent foedrum.jsonc names, with its own levels, efforts, tasted list and settings', () => {
    const setup = ready(named('claude_api', both));
    assert.equal(setup.agent, 'claude_api');
    assert.deepStrictEqual(setup.models, {
      kind: 'claude',
      settings: { apiKeyHelper: helper },
      models: { light: 'claude-sonnet-5-5', strong: 'claude-opus-5-5' },
      efforts: { small: 'max' },
      tasted: [],
    });
  });

  it('takes claude_sub when foedrum.jsonc names none, and its settings only when it names some', () => {
    const setup = ready(named(undefined, both));
    assert.equal(setup.agent, 'claude_sub');
    assert.deepStrictEqual(setup.models, { kind: 'claude', ...mapped, tasted: [tasted] });
    assert.equal('settings' in setup.models, false);
  });

  it('keeps every agent a full copy: an agent of the Brewery’s own inherits no level or effort from claude_sub', () => {
    const own = agentsFile({
      claude_sub: mapped,
      claude_api: { models: { light: 'claude-sonnet-5-5' } },
    });
    const problems = refused(named('claude_api', own));
    assert.deepStrictEqual(problems, [
      'recipes/stout.jsonc: step "brew" of the brewer "cellarman" names the effort "small", which the agent "claude_api" in models.jsonc has no effort for',
      'recipes/porter.jsonc: step "brew" of the brewer "cellarman" names the effort "small", which the agent "claude_api" in models.jsonc has no effort for',
    ]);
    assert.equal(ready(named('claude_sub', own)).agent, 'claude_sub');
  });

  it('checks each step’s level and effort against the named agent’s maps, not another’s', () => {
    const own = agentsFile({
      claude_sub: mapped,
      claude_api: { models: { strong: 'claude-opus-5-5' }, efforts: { larger: 'high' } },
    });
    const problems = refused(named('claude_api', own));
    assert.equal(problems.length, 4, problems.join('\n'));
    assert.ok(
      problems.every((problem) =>
        problem.includes('the agent "claude_api" in models.jsonc has no'),
      ),
      problems.join('\n'),
    );
  });

  it('refuses an agent models.jsonc does not define, naming it and the agents it does define', () => {
    const problems = refused(named('claude_api', agentsFile({ claude_sub: mapped })));
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.match(problems[0] ?? '', /^foedrum\.jsonc: .*"claude_api"/);
    assert.match(problems[0] ?? '', /models\.jsonc defines claude_sub\b/);
    const two = refused(named('nope', both));
    assert.match(two[0] ?? '', /^foedrum\.jsonc: .*"nope"/);
    assert.match(two[0] ?? '', /models\.jsonc defines claude_api, claude_sub\b/);
  });

  it('refuses an agent no models.jsonc and no default defines, as setupFileProblems does', () => {
    const files = named('claude_api', undefined);
    assert.equal(refused(files).length, 1);
    assert.deepStrictEqual(setupFileProblems(files), refused(files));
  });

  it('accepts the default agent of a Brewery with no models.jsonc, whose recipes the default maps', () => {
    const defaults = agentsFile({ claude_sub: mapped });
    assert.equal(ready(named(undefined, undefined, defaults)).agent, 'claude_sub');
    assert.equal(ready(named('claude_sub', undefined, defaults)).agent, 'claude_sub');
  });

  describe('merged over Foedrum’s defaults of the same name', () => {
    const defaults = agentsFile({
      claude_sub: {
        models: { light: 'claude-haiku-5-5', strong: 'opus' },
        efforts: { small: 'low' },
      },
      claude_api: {
        models: { light: 'claude-sonnet-5-5', strong: 'claude-opus-5-5' },
        efforts: { small: 'max', larger: 'high' },
        tasted: [tasted],
      },
    });

    it('puts the Brewery’s entries of the named agent over the default entries of that agent only', () => {
      const own = agentsFile({
        claude_api: { models: { strong: 'claude-opus-5-6' }, efforts: { larger: 'xhigh' } },
        claude_sub: { models: { light: 'claude-haiku-5-6' } },
      });
      const setup = ready(named('claude_api', own, defaults));
      assert.deepStrictEqual(setup.models, {
        kind: 'claude',
        models: { light: 'claude-sonnet-5-5', strong: 'claude-opus-5-6' },
        efforts: { small: 'max', larger: 'xhigh' },
        tasted: [tasted],
      });
      assert.deepStrictEqual(ready(named('claude_sub', own, defaults)).models.models, {
        light: 'claude-haiku-5-6',
        strong: 'opus',
      });
    });

    it('takes the settings of the Brewery’s agent block, and leaves a default agent’s settings alone', () => {
      const own = agentsFile({ claude_api: { settings: { apiKeyHelper: helper } } });
      assert.deepStrictEqual(ready(named('claude_api', own, defaults)).models.settings, {
        apiKeyHelper: helper,
      });
      assert.equal('settings' in ready(named('claude_sub', own, defaults)).models, false);
    });

    it('takes an agent only the Brewery defines whole, with no default level or effort under it', () => {
      const own = agentsFile({ claude_local: mapped });
      const setup = ready(named('claude_local', own, defaults));
      assert.equal(setup.agent, 'claude_local');
      assert.deepStrictEqual(setup.models, { kind: 'claude', ...mapped, tasted: [] });
    });

    it('is ready with the default agent of Foedrum alone, a Brewery’s other agents unread by it', () => {
      const own = agentsFile({ claude_local: { models: { standard: 'sonnet' } } });
      const setup = ready(named(undefined, own, agentsFile({ claude_sub: mapped })));
      assert.equal(setup.agent, 'claude_sub');
      assert.deepStrictEqual(setup.models.models, mapped.models);
    });
  });
});

// The `barkeeper` key of foedrum.jsonc names what the session of `foedrum barkeeper` runs as: its
// agent, default the Brewery's, its level, default strong, and its effort, default moderate.
describe('serveSetup: what the barkeeper key of foedrum.jsonc names', () => {
  /** What the recipes of the helper Brewery name, and no more. */
  const steps = { models: { light: 'claude-haiku-5-5' }, efforts: { small: 'low' } };
  const all = {
    models: {
      light: 'claude-haiku-5-5',
      strong: 'claude-opus-5-5',
      extreme: 'claude-opus-5-6',
    },
    efforts: { small: 'low', moderate: 'medium', full: 'max' },
  };
  const agents = agentsFile({ claude_sub: all, team: steps, other: all });
  const given = (fields: Record<string, unknown>) =>
    inputs({ files: { ...inputs().files, config: config(fields), models: agents } });

  it('refuses a barkeeper agent models.jsonc does not define, in one line that names it', () => {
    const problems = refused(given({ barkeeper: { agent: 'nobody' } }));
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.match(problems[0] ?? '', /^foedrum\.jsonc: .*"nobody"/);
  });

  it("refuses a barkeeper level and effort the Brewery's agent has no translation for, a line each", () => {
    const barkeeper = { model: 'extreme', effort: 'full' };
    const problems = refused(given({ agent: 'team', barkeeper }));
    assert.equal(problems.length, 2, problems.join('\n'));
    for (const named of [/\bextreme\b/, /\bfull\b/]) {
      assertLine(problems, /^foedrum\.jsonc: /, /\bbarkeeper\b/, /\bteam\b/, named);
    }
  });

  it("refuses a barkeeper agent with no translation for the session's own level and effort", () => {
    const problems = refused(given({ barkeeper: { agent: 'team' } }));
    assert.equal(problems.length, 2, problems.join('\n'));
    for (const named of [/\bstrong\b/, /\bmoderate\b/]) {
      assertLine(problems, /^foedrum\.jsonc: /, /\bbarkeeper\b/, /\bteam\b/, named);
    }
  });

  it("is ready where the barkeeper's own agent has the level and effort the Brewery's agent lacks", () => {
    assert.equal(ready(given({ agent: 'team', barkeeper: { agent: 'other' } })).agent, 'team');
  });
});

// The `review` key of foedrum.jsonc names the level and effort of a review, on the Brewery's agent.
describe('serveSetup: what the review key of foedrum.jsonc names', () => {
  const steps = { models: { light: 'claude-haiku-5-5' }, efforts: { small: 'low' } };
  const all = {
    models: { light: 'claude-haiku-5-5', extreme: 'claude-opus-5-6' },
    efforts: { small: 'low', full: 'max' },
  };
  const agents = agentsFile({ claude_sub: all, team: steps });
  const review = { model: 'extreme', effort: 'full' };
  const given = (fields: Record<string, unknown>) =>
    inputs({ files: { ...inputs().files, config: config(fields), models: agents } });

  it("refuses a review level and effort the Brewery's agent has no translation for, a line each", () => {
    const problems = refused(given({ agent: 'team', review }));
    assert.equal(problems.length, 2, problems.join('\n'));
    for (const named of [/\bextreme\b/, /\bfull\b/]) {
      assertLine(problems, /^foedrum\.jsonc: /, /\breview\b/, /\bteam\b/, named);
    }
  });

  it('refuses a review level and effort a backup of the chain has no translation for, a line each', () => {
    const models = agentsFile({
      claude_sub: { ...all, backup: 'next' },
      next: { ...all, backup: 'last' },
      last: steps,
    });
    const files = { ...inputs().files, config: config({ review }), models };
    const problems = refused(inputs({ files }));
    assert.equal(problems.length, 2, problems.join('\n'));
    for (const named of [/\bextreme\b/, /\bfull\b/]) {
      assertLine(problems, /^foedrum\.jsonc: /, /\breview\b/, /"last"/, named);
    }
  });

  it("is ready where the Brewery's agent has the level and effort the review key names", () => {
    assert.equal(ready(given({ review })).agent, 'claude_sub');
  });

  // The agent has no strong level and no moderate effort, which a left-out half must not ask of it.
  it('is ready where the review key names a level alone', () => {
    assert.equal(ready(given({ review: { model: 'extreme' } })).agent, 'claude_sub');
  });

  it('is ready where the review key names an effort alone', () => {
    assert.equal(ready(given({ review: { effort: 'full' } })).agent, 'claude_sub');
  });
});

describe('serveSetup: the notify command (#1062)', () => {
  const given = (machine: Record<string, unknown>, more: Partial<ServeInputs> = {}) =>
    inputs({ ...more, files: { ...inputs().files, local: local(machine) } });

  it('takes the command and the quiet hours from .foedrum/local.jsonc', () => {
    const quietHours = { from: '22:00', to: '07:00' };
    assert.deepStrictEqual(ready(given({ notify: 'send', quietHours })).notify, {
      command: 'send',
      quietHours,
    });
  });

  it('takes the command line of its platform, and `run` where it has none', () => {
    const notify = { run: 'send', windows: 'send.cmd' };
    const onWindows = { platform: 'win32', diagnosis: diagnose(windows) } as const;
    assert.equal(ready(given({ notify }, onWindows)).notify?.command, 'send.cmd');
    assert.equal(ready(given({ notify })).notify?.command, 'send');
  });

  it('the Barkeeper cannot change the command: only local.jsonc names it, never the committed foedrum.jsonc', () => {
    assert.equal(ready(given({ notify: 'mine' })).notify?.command, 'mine');
    const committed = inputs({
      files: {
        ...inputs().files,
        config: config({ notify: 'theirs' }),
        local: local({ notify: 'mine' }),
      },
    });
    assert.match(refused(committed).join('\n'), /notify/);
  });
});

describe('serveSetup: keeping the machine awake (ADR 0195)', () => {
  const keepAwake = (brewery: Record<string, unknown>, machine: Record<string, unknown>) =>
    ready(inputs({ files: { ...inputs().files, config: config(brewery), local: local(machine) } }))
      .keepAwake;

  it('keeps the machine awake by default', () => {
    assert.equal(keepAwake({}, {}), true);
  });

  it('takes keepAwake from foedrum.jsonc, and from .foedrum/local.jsonc before it', () => {
    assert.equal(keepAwake({ keepAwake: false }, {}), false);
    assert.equal(keepAwake({}, { keepAwake: false }), false);
    assert.equal(keepAwake({ keepAwake: false }, { keepAwake: true }), true);
    assert.equal(keepAwake({ keepAwake: true }, { keepAwake: false }), false);
  });
});

describe("serveSetup: the lenses the setup's brewers give", () => {
  it('gives a lens of the files by its name, one that nothing reads yet too', () => {
    const malt = { path: 'lenses/diff/malt.md', text: 'Mind the malt.\n' };
    const { brewers } = ready(defaultInputs({}, { lenses: [malt] }));
    assert.equal(brewers.lens?.('diff/malt')?.text, 'Mind the malt.\n');
  });
});

describe('serveSetup: what foedrum.jsonc turns off', () => {
  const lens = (name: string) => ({
    path: `lenses/diff/${name}.md`,
    text: `# ${name}\n\nMind the ${name}.\n`,
  });
  const roaster = writerFile('roaster');
  // It reads two lenses in one input.
  const reader = writerFile('roaster', {
    inputs: [{ name: 'rules', from: 'lens:diff/malt,diff/hops' }],
  });
  const sniff = brewerStep('sniff', 'taster', {
    lens: 'diff/hops',
    onFindings: { goto: 'malting', maxRounds: 2 },
  });
  /** A recipe of the Brewery's own: the roaster's step, then `more`. */
  const amber = (...more: unknown[]) => ({
    path: 'recipes/amber.jsonc',
    text: recipeText(
      'amber',
      [brewerStep('malting', 'roaster'), ...more, { action: 'openPullRequest' }],
      { testFirst: false },
    ),
  });
  const turningOff = (turnedOff: Record<string, string[]>, own: OwnFiles = {}) =>
    defaultInputs({ turnedOff }, own);

  it('takes a file of the Brewery and a default turned off, of each kind', () => {
    const setup = ready(
      turningOff(
        {
          recipes: ['stout', 'deep-mash'],
          brewers: ['roaster', 'lab-tech'],
          lenses: ['diff/malt', 'plan/security'],
        },
        { brewers: [roaster], lenses: [lens('malt')] },
      ),
    );
    for (const name of ['stout', 'deep-mash']) {
      assert.notEqual(setup.recipes.find(name), undefined, `${name} is no longer found`);
    }
  });

  it('refuses a name to turn off that no file has, naming its kind and the name', () => {
    const problems = refused(
      turningOff({ recipes: ['phantom'], brewers: ['wraith'], lenses: ['diff/spectre'] }),
    );
    assertLine(problems, /\brecipes?\b/, /\bphantom\b/);
    assertLine(problems, /\bbrewers?\b/, /\bwraith\b/);
    assertLine(problems, /\blens(es)?\b/, /\bdiff\/spectre\b/);
  });

  it('refuses a name to turn off as a brewer that only a recipe has', () => {
    assertLine(refused(turningOff({ brewers: ['stout'] })), /\bbrewers?\b/, /\bstout\b/);
  });

  it('refuses turning off a brewer that a recipe in use names, naming the recipe and its step', () => {
    const own = { brewers: [roaster], recipes: [amber()] };
    ready(defaultInputs({}, own));
    const problems = refused(turningOff({ brewers: ['roaster', 'cellarman'] }, own));
    assertLine(problems, /\broaster\b/, /\bamber\b/, /\bmalting\b/);
    assertLine(problems, /\bcellarman\b/, /\bstout\b/, /\bbrew\b/);
  });

  it('refuses turning off a lens that a step of a recipe in use names, naming the recipe and its step', () => {
    const own = { brewers: [roaster], lenses: [lens('hops')], recipes: [amber(sniff)] };
    ready(defaultInputs({}, own));
    const problems = refused(turningOff({ lenses: ['diff/hops'] }, own));
    assertLine(problems, /\bdiff\/hops\b/, /\bamber\b/, /\bsniff\b/);
  });

  it('refuses turning off a lens that a brewer in use names in an input, naming the brewer', () => {
    const own = { brewers: [reader], lenses: [lens('malt'), lens('hops')], recipes: [amber()] };
    ready(defaultInputs({}, own));
    const problems = refused(turningOff({ lenses: ['diff/hops'] }, own));
    assertLine(problems, /\bdiff\/hops\b/, /\broaster\b/);
  });

  it('takes turning off a brewer and a lens that only recipes turned off with them name', () => {
    ready(
      turningOff(
        {
          recipes: ['amber', 'pilot-batch'],
          brewers: ['roaster', 'pilot-formulate', 'pilot-trial', 'panelist'],
          lenses: ['diff/malt', 'diff/hops'],
        },
        { brewers: [reader], lenses: [lens('malt'), lens('hops')], recipes: [amber(sniff)] },
      ),
    );
  });

  it('refuses to turn off what a setting names, and names the setting', () => {
    // Left out, each setting names its default.
    const defaults: [string, string][] = [
      ['defaultRecipe', 'mash-in'],
      ['pullRequestRecipe', 'guest-tasting'],
      ['barkeeperRecipe', 'nip'],
      ['evaluationRecipe', 'split-batch'],
      ['sanitizerBrewer', 'sanitizer'],
    ];
    const written: [string, string][] = [
      ['pullRequestRecipe', 'house-guest'],
      ['barkeeperRecipe', 'house-nip'],
      ['evaluationRecipe', 'house-split'],
      ['sanitizerBrewer', 'house-sanitizer'],
    ];
    const own = {
      recipes: [
        ownCopy('recipes', 'guest-tasting', 'house-guest'),
        ownCopy('recipes', 'nip', 'house-nip'),
        ownCopy('recipes', 'split-batch', 'house-split'),
      ],
      brewers: [ownCopy('brewers', 'sanitizer', 'house-sanitizer')],
    };
    for (const [settings, named] of [
      [{}, defaults],
      [Object.fromEntries(written), written],
    ] as const) {
      const off = (brewer: boolean) =>
        named.map(([, name]) => name).filter((name) => name.endsWith('sanitizer') === brewer);
      const problems = refused(
        defaultInputs({ ...settings, turnedOff: { recipes: off(false), brewers: off(true) } }, own),
      );
      for (const [setting, name] of named) {
        assertLine(problems, new RegExp(`\\b${setting}\\b`), new RegExp(`\\b${name}\\b`));
      }
    }
  });

  it('turns mash-in off once defaultRecipe names another recipe', () => {
    const own = { recipes: [ownCopy('recipes', 'mash-in', 'house-mash')] };
    const fields = { defaultRecipe: 'house-mash', turnedOff: { recipes: ['mash-in'] } };
    const given = defaultInputs(fields, own);
    ready(given);
    // doctor checks what is turned off against the roles the file names, as serve does.
    const { config: file, models: agents, brewery } = given.files;
    const { problems } = diagnose({ ...linux(), config: file, models: agents, brewery });
    assert.deepEqual(
      problems.filter(({ required }) => required),
      [],
    );
  });

  it("turns off each other role's default once its setting names another", () => {
    const own = {
      recipes: [
        ownCopy('recipes', 'guest-tasting', 'house-guest'),
        ownCopy('recipes', 'nip', 'house-nip'),
        ownCopy('recipes', 'split-batch', 'house-split'),
      ],
      brewers: [ownCopy('brewers', 'sanitizer', 'house-sanitizer')],
    };
    ready(
      defaultInputs(
        {
          pullRequestRecipe: 'house-guest',
          barkeeperRecipe: 'house-nip',
          evaluationRecipe: 'house-split',
          sanitizerBrewer: 'house-sanitizer',
          turnedOff: {
            recipes: ['guest-tasting', 'nip', 'split-batch'],
            brewers: ['sanitizer'],
          },
        },
        own,
      ),
    );
  });

  it('repitch can be turned off once its schedules entry is gone', () => {
    const turnedOff = { recipes: ['repitch', 'rack'] };
    ready(defaultInputs({ turnedOff }));
    for (const recipe of turnedOff.recipes) {
      const schedules = [{ recipe, every: '28d' }];
      const problems = refused(defaultInputs({ schedules, turnedOff: { recipes: [recipe] } }));
      assert.equal(problems.length, 1, problems.join('\n'));
      assertLine(problems, /\bschedules\b/, /\bentry\b/, new RegExp(`\\b${recipe}\\b`));
    }
  });

  it('refuses turning off the recipe defaultRecipe names, naming that setting', () => {
    const problems = refused(
      defaultInputs({ defaultRecipe: 'mash', turnedOff: { recipes: ['mash'] } }),
    );
    assertLine(problems, /\bdefaultRecipe\b/, /\bmash\b(?!-)/);
  });

  it('refuses turning off a recipe of schedules, naming that setting', () => {
    const schedules = [{ recipe: 'stout', every: '7d' }];
    const problems = refused(defaultInputs({ schedules, turnedOff: { recipes: ['stout'] } }));
    assertLine(problems, /\bschedules\b/, /\bstout\b/);
  });
});

describe('serveSetup: the schedules entry another entry runs after', () => {
  const entry = (recipe: string, after?: string, more: Record<string, unknown> = {}) => ({
    recipe,
    every: '28d',
    ...(after === undefined ? {} : { after }),
    ...more,
  });
  /** The setup's line that matches `patterns`, which recipe, order and doctor give too. */
  const lineEverywhere = (given: ServeInputs, ...patterns: RegExp[]): string => {
    const line = refused(given).find((each) => patterns.every((pattern) => pattern.test(each)));
    assert.ok(line !== undefined, `no line matches ${patterns.join(' and ')}`);
    assert.ok(setupFileProblems(given).includes(line), 'recipe and order do not give the line');
    const { config: file, models: agents, brewery } = given.files;
    const printed = diagnose({ ...linux(), config: file, models: agents, brewery })
      .problems.filter(({ required }) => required)
      .map(({ what, fix }) => `${what}: ${fix}`);
    assert.ok(printed.includes(line), `doctor does not print the line:\n${printed.join('\n')}`);
    return line;
  };
  const renamed = {
    recipes: [ownCopy('recipes', 'repitch', 'learn'), ownCopy('recipes', 'rack', 'sweep')],
  };

  it('serve and doctor refuse a cleanup entry that does not run after the learning entry', () => {
    for (const schedules of [
      [entry('repitch'), entry('rack')],
      [entry('repitch'), entry('stout'), entry('rack', 'stout')],
      [entry('rack')],
    ]) {
      lineEverywhere(defaultInputs({ schedules }), /\brack\b/, /\bafter\b/, /\brepitch\b/);
    }
    // Cleanup and learning by their steps, whatever their names.
    const turnedOff = { recipes: ['repitch', 'rack'] };
    const schedules = [entry('learn'), entry('sweep')];
    lineEverywhere(
      defaultInputs({ schedules, turnedOff }, renamed),
      /\bsweep\b/,
      /\bafter\b/,
      /\blearn\b/,
    );
    ready(
      defaultInputs({ schedules: [entry('learn'), entry('sweep', 'learn')], turnedOff }, renamed),
    );
  });

  it('refuses entries that wait for each other', () => {
    lineEverywhere(
      defaultInputs({ schedules: [entry('repitch', 'rack'), entry('rack', 'repitch')] }),
      /\brepitch\b/,
      /\brack\b/,
      /\bafter\b/,
    );
    lineEverywhere(
      defaultInputs({
        schedules: [entry('stout', 'porter'), entry('porter', 'pint'), entry('pint', 'stout')],
      }),
      /\bafter\b/,
      /circle|each other/i,
    );
    // An entry that only leads into a circle is not in it, and the walk from it still ends.
    const into = defaultInputs({
      schedules: [entry('stout', 'porter'), entry('porter', 'pint'), entry('pint', 'porter')],
    });
    lineEverywhere(into, /\bporter, pint\b/, /circle|each other/i);
    assert.equal(refused(into).length, 1, refused(into).join('\n'));
  });

  it('refuses an after that names no other entry of the same repository, a line for each', () => {
    // No entry of that recipe, and its own entry.
    const two = defaultInputs({
      schedules: [entry('stout', 'pint'), entry('porter', 'porter')],
    });
    lineEverywhere(two, /\bstout\b/, /\bafter\b/, /\bpint\b/);
    lineEverywhere(two, /\bporter\b/, /\bafter\b/);
    assert.equal(refused(two).length, 2, refused(two).join('\n'));
    const elsewhere = [
      entry('porter', undefined, { repository: 'acme/web' }),
      entry('stout', 'porter'),
    ];
    lineEverywhere(defaultInputs({ schedules: elsewhere }), /\bstout\b/, /\bafter\b/, /\bporter\b/);
  });

  it('takes an after whose entry spells the same repository in another case', () => {
    const schedules = [
      entry('porter', undefined, { repository: 'acme/web' }),
      entry('stout', 'porter', { repository: 'Acme/Web' }),
    ];
    ready(defaultInputs({ schedules }));
  });

  it('takes a cleanup entry with no after once the learning recipe is turned off', () => {
    ready(defaultInputs({ schedules: [entry('rack')], turnedOff: { recipes: ['repitch'] } }));
  });

  it('takes a cleanup entry after the learning entry, and one with no after where nothing learns: regression test', () => {
    ready(defaultInputs({ schedules: [entry('repitch'), entry('rack', 'repitch')] }));
    const { files } = inputs();
    ready(
      inputs({
        files: {
          ...files,
          config: config({ schedules: [entry('sweep')] }),
          brewery: {
            ...files.brewery,
            recipes: [...files.brewery.recipes, ownCopy('recipes', 'rack', 'sweep')],
          },
        },
      }),
    );
  });
});

describe('serveSetup: the recipe or brewer foedrum.jsonc gives each role', () => {
  /** `name` as a whole word, which `mash-in` is not of `mash`. */
  const word = (name: string): RegExp => new RegExp(`(?<![\\w-])${name}(?![\\w-])`);

  it('refuses a pullRequestRecipe that is no guest recipe', () => {
    for (const name of ['stout', 'phantom']) {
      const problems = refused(defaultInputs({ pullRequestRecipe: name }));
      assertLine(problems, /\bpullRequestRecipe\b/, word(name), /"guest"|\bguest\b/i);
    }
  });

  it('refuses a barkeeperRecipe, an evaluationRecipe and a sanitizerBrewer that cannot do the role', () => {
    // Each setting with what it names, and what its line asks of the name.
    const cases: [string, string, RegExp][] = [
      ['barkeeperRecipe', 'mash', /pull request|openPullRequest/i],
      // Of type brew and no guest's, and it opens no pull request.
      ['barkeeperRecipe', 'rack', /pull request|openPullRequest/i],
      ['barkeeperRecipe', 'guest-tasting', /pull request|openPullRequest|guest/i],
      ['barkeeperRecipe', 'phantom', /pull request|openPullRequest/i],
      ['evaluationRecipe', 'mash', /measureText/],
      ['evaluationRecipe', 'stout', /measureText/],
      ['evaluationRecipe', 'phantom', /measureText/],
      ['sanitizerBrewer', 'cellarman', /\bsanitized\b/],
      ['sanitizerBrewer', 'phantom', /\bsanitized\b/],
    ];
    for (const [setting, name, asked] of cases) {
      const problems = refused(defaultInputs({ [setting]: name }));
      assertLine(problems, new RegExp(`\\b${setting}\\b`), word(name), asked);
    }
    // All three at once, as recipe and order check them too.
    const wrong = defaultInputs({
      barkeeperRecipe: 'rack',
      evaluationRecipe: 'stout',
      sanitizerBrewer: 'cellarman',
    });
    for (const problems of [refused(wrong), setupFileProblems(wrong)]) {
      assertLine(problems, /\bbarkeeperRecipe\b/, word('rack'));
      assertLine(problems, /\bevaluationRecipe\b/, word('stout'));
      assertLine(problems, /\bsanitizerBrewer\b/, word('cellarman'));
    }
    // One fault alone: a copy that could do the role but for being a guest's, or for its type.
    const copy = (name: string, as: string, field: string) => {
      const { path, text } = ownCopy('recipes', name, as);
      return { path, text: text.replace('"type": "brew",', field) };
    };
    const guest = '"type": "brew",\n  "guest": true,';
    const mashType = '"type": "mash",';
    const nearMisses: [string, ReturnType<typeof copy>, string, RegExp][] = [
      ['barkeeperRecipe', copy('nip', 'visitor-nip', guest), 'visitor-nip', /\bguest\b/i],
      ['barkeeperRecipe', copy('nip', 'planning-nip', mashType), 'planning-nip', /\bbrew\b/],
      [
        'evaluationRecipe',
        copy('split-batch', 'visitor-split', guest),
        'visitor-split',
        /\bguest\b/i,
      ],
      [
        'evaluationRecipe',
        copy('split-batch', 'planning-split', mashType),
        'planning-split',
        /\bbrew\b/,
      ],
    ];
    for (const [setting, recipe, name, asked] of nearMisses) {
      const own = { recipes: [recipe] };
      // The Brewery loads with the file: only naming it for the role is refused.
      ready(defaultInputs({}, own));
      const problems = refused(defaultInputs({ [setting]: name }, own));
      assertLine(problems, new RegExp(`\\b${setting}\\b`), word(name), asked);
    }
  });

  it('a claimed issue is cleaned by the brewer sanitizerBrewer names', () => {
    const { path, text } = ownCopy('brewers', 'sanitizer', 'house-sanitizer');
    const own = { brewers: [{ path, text: `${text}\nKeep the house style.\n` }] };
    const { sanitizer } = ready(defaultInputs({ sanitizerBrewer: 'house-sanitizer' }, own));
    assert.equal(sanitizer?.brewer.name, 'house-sanitizer');
    assert.match(sanitizer?.instructions ?? '', /Keep the house style\./);
  });

  it("takes each role setting that names the Brewery's own copy of the default: regression test", () => {
    const own = {
      recipes: [
        ownCopy('recipes', 'guest-tasting', 'house-guest'),
        ownCopy('recipes', 'nip', 'house-nip'),
        ownCopy('recipes', 'split-batch', 'house-split'),
      ],
      brewers: [ownCopy('brewers', 'sanitizer', 'house-sanitizer')],
    };
    const fields = {
      pullRequestRecipe: 'house-guest',
      barkeeperRecipe: 'house-nip',
      evaluationRecipe: 'house-split',
      sanitizerBrewer: 'house-sanitizer',
    };
    ready(defaultInputs(fields, own));
  });

  it("loads a Brewery whose own file under a left-out setting's name cannot do the role: regression test", () => {
    const own = {
      recipes: [ownCopy('recipes', 'mash-in', 'nip'), ownCopy('recipes', 'mash-in', 'split-batch')],
    };
    ready(defaultInputs({}, own));
  });
});
