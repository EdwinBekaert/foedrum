import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  BreweryConfig,
  githubHostOf,
  type RepositorySetup,
} from '../../src/schemas/brewery-config.ts';
import { readJsonc } from '../../src/schemas/read.ts';
import { breweryConfig, repositoryChecks, repositoryConfig } from '../helpers/brewery-config.ts';

const fixture = join(import.meta.dirname, '..', 'fixtures', 'config', 'foedrum.jsonc');

const checks = repositoryChecks({ lint: 'npm run lint', test: 'npm test' });

// A testChanged line is a command the brewers' shell may run, so the ceiling covers the runners the
// tests below name in one (#1957).
const config = (repository: Record<string, unknown>, fields: Record<string, unknown> = {}) =>
  breweryConfig({
    permissionCeiling: ['run(npm *)', 'run(npx vitest *)', 'run(vitest *)', 'run(vitest.cmd *)'],
    repositories: { 'acme/web': repositoryConfig({ checks, ...repository }) },
    ...fields,
  });

const accepted = (value: unknown): boolean => BreweryConfig.safeParse(value).success;

describe('BreweryConfig', () => {
  it('accepts the example foedrum.jsonc, with its comments and $schema', () => {
    const result = readJsonc(readFileSync(fixture, 'utf8'), BreweryConfig);
    assert.equal(result.valid, true, result.valid ? '' : result.reason);
  });

  it('fills in the defaults of a repository and the ceiling', () => {
    assert.deepEqual(
      BreweryConfig.parse(
        breweryConfig({ repositories: { 'acme/web': repositoryConfig({ checks }) } }),
      ),
      {
        permissionCeiling: [],
        repositories: { 'acme/web': { checks, tools: [], houseYeast: 'repo', testMap: 'repo' } },
      },
    );
  });

  it('accepts a Brewery without repositories', () => {
    assert.equal(accepted({ repositories: {} }), true);
  });

  it('takes a review key with a level, an effort, both or neither', () => {
    for (const review of [
      {},
      { model: 'light' },
      { effort: 'full' },
      { model: 'strong', effort: 'larger' },
    ]) {
      assert.equal(accepted(config({}, { review })), true, JSON.stringify(review));
    }
  });

  it('refuses a level, an effort and a field the review key does not know, each at its path', () => {
    const review = { model: 'opus', effort: 'high', efort: 'full' };
    const issues = BreweryConfig.safeParse(config({}, { review })).error?.issues ?? [];
    assert.deepEqual(issues.map(({ path }) => path.join('.')).sort(), [
      'review',
      'review.effort',
      'review.model',
    ]);
  });

  it('takes webAccess as a yes or a no', () => {
    assert.equal(accepted(config({}, { webAccess: false })), true);
    assert.equal(accepted(config({}, { webAccess: 'no' })), false);
  });

  it('accepts a TAP report on standard output or in a file, and a JUnit XML file', () => {
    for (const testReport of [
      { format: 'tap' },
      { format: 'tap', path: 'reports/tests.tap' },
      { format: 'junit', path: 'reports/junit.xml' },
    ]) {
      assert.equal(accepted(config({ testReport })), true, JSON.stringify(testReport));
    }
  });

  it('accepts repository tools within the permission ceiling', () => {
    assert.equal(accepted(config({ tools: ['run(npm test*)', 'run(npm run lint*)'] })), true);
  });

  it("refuses claude's Bash(npm test) in the ceiling and in a repository's tools, with the words it may use", () => {
    const result = BreweryConfig.safeParse(
      config({ tools: ['Bash(npm test)'] }, { permissionCeiling: ['Bash(npm test)'] }),
    );
    const issues = result.error?.issues ?? [];
    assert.deepEqual(issues.map(({ path }) => path.join('.')).sort(), [
      'permissionCeiling.0',
      'repositories.acme/web.tools.0',
    ]);
    for (const { message } of issues) assert.match(message, /web-fetch/);
  });

  // The ceiling bounds what a repository adds; it is not an allowlist.
  it('accepts a ceiling of every shell command, and rules that only look like gh', () => {
    assert.equal(
      accepted(config({ tools: ['run(npm test)'] }, { permissionCeiling: ['run(*)'] })),
      true,
    );
    assert.equal(
      accepted(
        config(
          {},
          {
            permissionCeiling: [
              'run(ghc *)',
              'run(cat gh.txt)',
              'powershell(npm run gh)',
              'run(env *)',
            ],
          },
        ),
      ),
      true,
    );
  });

  it('accepts a repository whose issues the intake polls, under a short alias (ADR 0043)', () => {
    const intake = { labels: ['foedrum', 'ready'], milestone: 'v2' };
    assert.deepEqual(BreweryConfig.parse(config({ alias: 'web', intake })).repositories, {
      'acme/web': { checks, alias: 'web', intake, tools: [], houseYeast: 'repo', testMap: 'repo' },
    });
    assert.equal(accepted(config({ alias: 'w2', intake: { labels: ['foedrum'] } })), true);
    assert.equal(accepted(config({ alias: 'a'.repeat(20) })), true);
  });

  it('accepts a testChanged command with {base} beside test (ADR 0242)', () => {
    const line = { ...checks, testChanged: 'npx vitest run --changed {base}' };
    assert.equal(accepted(config({ checks: line })), true);
    const lines = {
      ...checks,
      testChanged: { run: 'vitest --changed {base}', windows: 'vitest.cmd --changed {base}' },
    };
    assert.equal(accepted(config({ checks: lines })), true);
  });

  /** The path and message of each issue `checks` gets. */
  const issuesOf = (value: Record<string, unknown>) =>
    BreweryConfig.safeParse(config({ checks: value })).error?.issues.map(({ path, message }) => ({
      path,
      message,
    }));
  const noBase = 'Must hold {base}, where a check step puts the commit the change starts from';

  it('refuses a testChanged line without {base}, pointing at it (ADR 0242)', () => {
    assert.deepEqual(issuesOf({ ...checks, testChanged: 'npx vitest run --changed' }), [
      { path: ['repositories', 'acme/web', 'checks', 'testChanged'], message: noBase },
    ]);
  });

  it('refuses a testChanged whose platform line lacks {base}, though its run holds it (ADR 0242)', () => {
    const testChanged = { run: 'vitest --changed {base}', macos: 'vitest --changed' };
    assert.deepEqual(issuesOf({ ...checks, testChanged }), [
      { path: ['repositories', 'acme/web', 'checks', 'testChanged'], message: noBase },
    ]);
  });

  it('refuses a testChanged beside a test of null (ADR 0242)', () => {
    assert.deepEqual(issuesOf({ ...checks, test: null, testChanged: 'vitest --changed {base}' }), [
      {
        path: ['repositories', 'acme/web', 'checks', 'testChanged'],
        message: 'A testChanged needs a test check, which the pull request runs in full',
      },
    ]);
  });

  // The testChanged line is a rule the brewers' shell is allowed, so it stays within the ceiling
  // (#1957); {base} and {merged} are replaced by a commit id before the ceiling reads it, since a
  // star never stands for `{` or `}`.
  const changedLine = 'node scripts/test-changed.ts --base {base} --merged {merged}';
  const checkRule = ['repositories', 'acme/web', 'checks', 'testChanged'];
  const ceilingOf = (...permissionCeiling: string[]) => ({ permissionCeiling });
  const refusedAt = (checksOf: Record<string, unknown>, ceiling: string[]) =>
    BreweryConfig.safeParse(config({ checks: checksOf }, ceilingOf(...ceiling))).error?.issues.map(
      ({ path, message }) => ({ path, message }),
    );

  it('refuses a testChanged line outside the permission ceiling, pointing at it (#1957)', () => {
    const issues = refusedAt({ ...checks, testChanged: changedLine }, ['run(npm *)']);
    assert.deepEqual(
      issues?.map(({ path }) => path),
      [checkRule],
    );
    assert.match(issues?.[0]?.message ?? '', /outside the permission ceiling/);
  });

  it('refuses a testChanged line when the ceiling is empty (#1957)', () => {
    assert.deepEqual(
      refusedAt({ ...checks, testChanged: changedLine }, [])?.map(({ path }) => path),
      [checkRule],
    );
  });

  it('accepts the same testChanged line inside Bash(node scripts/test-changed.ts *): regression test', () => {
    assert.equal(
      accepted(
        config(
          { checks: { ...checks, testChanged: changedLine } },
          ceilingOf('run(node scripts/test-changed.ts *)'),
        ),
      ),
      true,
    );
  });

  it('accepts the testChanged line under a ceiling of every shell command: regression test', () => {
    const value = config({ checks: { ...checks, testChanged: changedLine } }, ceilingOf('run(*)'));
    assert.equal(accepted(value), true);
  });

  it('accepts a repository with no testChanged under an empty ceiling: regression test', () => {
    assert.equal(accepted(config({ checks }, ceilingOf())), true);
  });

  it('refuses a testChanged line that a ceiling star would stretch over a shell operator (#1957)', () => {
    const chained = `${changedLine} && echo done`;
    assert.deepEqual(
      refusedAt({ ...checks, testChanged: chained }, ['run(node scripts/test-changed.ts *)'])?.map(
        ({ path }) => path,
      ),
      [checkRule],
    );
  });

  it('refuses a testChanged whose line for one platform is outside the ceiling, pointing at testChanged (#1957)', () => {
    const testChanged = {
      run: changedLine,
      windows: 'node.exe scripts/test-changed.ts --base {base} --merged {merged}',
    };
    const issues = refusedAt({ ...checks, testChanged }, ['run(node scripts/test-changed.ts *)']);
    assert.equal(issues?.length, 1);
    assert.deepEqual(issues?.[0]?.path.slice(0, checkRule.length), checkRule);
  });

  it('accepts a testChanged given per platform when each line is inside the ceiling: regression test', () => {
    const testChanged = {
      run: changedLine,
      windows: 'node.exe scripts/test-changed.ts --base {base} --merged {merged}',
    };
    const value = config(
      { checks: { ...checks, testChanged } },
      ceilingOf('run(node scripts/test-changed.ts *)', 'run(node.exe scripts/test-changed.ts *)'),
    );
    assert.equal(accepted(value), true);
  });

  it('accepts a testChanged line with {base} and no {merged} inside the ceiling: regression test', () => {
    const value = config(
      { checks: { ...checks, testChanged: 'node scripts/test-changed.ts --base {base}' } },
      ceilingOf('run(node scripts/test-changed.ts *)'),
    );
    assert.equal(accepted(value), true);
  });

  it('accepts a testFiles command with {files} beside test, and beside testChanged (ADR 0431)', () => {
    const line = { ...checks, testFiles: 'node --test {files}' };
    assert.equal(accepted(config({ checks: line })), true);
    const lines = {
      ...checks,
      testChanged: 'vitest --changed {base}',
      testFiles: { run: 'vitest run {files}', windows: 'vitest.cmd run {files}' },
    };
    assert.equal(accepted(config({ checks: lines })), true);
  });

  const noFiles = 'Must hold {files}, where the mutant step puts the test files to run';

  it('refuses a testFiles line without {files}, pointing at it (ADR 0431)', () => {
    assert.deepEqual(issuesOf({ ...checks, testFiles: 'node --test' }), [
      { path: ['repositories', 'acme/web', 'checks', 'testFiles'], message: noFiles },
    ]);
  });

  it('refuses a testFiles whose platform line lacks {files}, though its run holds it (ADR 0431)', () => {
    const testFiles = { run: 'vitest run {files}', linux: 'vitest run' };
    assert.deepEqual(issuesOf({ ...checks, testFiles }), [
      { path: ['repositories', 'acme/web', 'checks', 'testFiles'], message: noFiles },
    ]);
  });

  it('refuses a testFiles beside a test of null (ADR 0431)', () => {
    assert.deepEqual(issuesOf({ ...checks, test: null, testFiles: 'node --test {files}' }), [
      {
        path: ['repositories', 'acme/web', 'checks', 'testFiles'],
        message: 'A testFiles needs a test check, whose tests it runs a few files of',
      },
    ]);
  });

  it('accepts a testMerged line beside test, as a command or one per platform, and beside testChanged and testFiles', () => {
    const line = { ...checks, testMerged: 'node --test' };
    assert.equal(accepted(config({ checks: line })), true);
    const lines = {
      ...checks,
      testChanged: 'vitest --changed {base}',
      testFiles: 'vitest run {files}',
      testMerged: { run: 'vitest run', windows: 'vitest.cmd run' },
    };
    assert.equal(accepted(config({ checks: lines })), true);
  });

  it('refuses a testMerged beside a test of null, pointing at it', () => {
    const issues = issuesOf({ ...checks, test: null, testMerged: 'node --test' });
    assert.deepEqual(
      issues?.map(({ path }) => path),
      [['repositories', 'acme/web', 'checks', 'testMerged']],
    );
  });

  it('accepts a command per test kind with {files}, beside test, testChanged and testFiles (#1175)', () => {
    const kinds = { integration: 'node --test {files}' };
    assert.equal(accepted(config({ checks: { ...checks, kinds } })), true);
    const lines = {
      ...checks,
      testChanged: 'vitest --changed {base}',
      testFiles: 'vitest run {files}',
      kinds: {
        integration: {
          run: 'vitest run -c it.config.ts {files}',
          windows: 'vitest.cmd run {files}',
        },
        e2e: 'playwright test {files}',
      },
    };
    assert.equal(accepted(config({ checks: lines })), true);
  });

  it('keeps the command of each kind under its name (#1175)', () => {
    const kinds = { integration: 'node --test {files}', e2e: 'playwright test {files}' };
    const result = BreweryConfig.safeParse(config({ checks: { ...checks, kinds } }));
    assert.equal(result.success, true, JSON.stringify(result.error?.issues));
    const parsed = result.data?.repositories['acme/web']?.checks;
    assert.deepEqual(parsed !== undefined && 'kinds' in parsed ? parsed.kinds : undefined, kinds);
  });

  const noKindFiles = /\{files\}/;

  it('refuses a kind command without {files}, pointing at the kind (#1175)', () => {
    const issues = issuesOf({ ...checks, kinds: { integration: 'node --test test/integration' } });
    assert.deepEqual(
      issues?.map(({ path }) => path),
      [['repositories', 'acme/web', 'checks', 'kinds', 'integration']],
    );
    assert.match(issues?.[0]?.message ?? '', noKindFiles);
  });

  it('refuses a kind command whose platform line lacks {files}, though its run holds it (#1175)', () => {
    const issues = issuesOf({
      ...checks,
      kinds: { integration: { run: 'node --test {files}', windows: 'node --test' } },
    });
    assert.deepEqual(
      issues?.map(({ path }) => path),
      [['repositories', 'acme/web', 'checks', 'kinds', 'integration']],
    );
    assert.match(issues?.[0]?.message ?? '', noKindFiles);
  });

  it('refuses a kind whose command is null, as a kind has no skipped check (#1175)', () => {
    const issues = issuesOf({ ...checks, kinds: { integration: null } });
    assert.deepEqual(
      issues?.map(({ path }) => path),
      [['repositories', 'acme/web', 'checks', 'kinds', 'integration']],
    );
  });

  it('refuses an alias two repositories share, pointing at the second', () => {
    const result = BreweryConfig.safeParse({
      repositories: {
        'acme/web': { checks, alias: 'app' },
        'acme/api': { checks, alias: 'app' },
      },
    });
    assert.equal(result.success, false);
    assert.deepEqual(
      result.error?.issues.map(({ path, message }) => ({ path, message })),
      [
        {
          path: ['repositories', 'acme/api', 'alias'],
          message: 'The alias app is already the alias of acme/web',
        },
      ],
    );
  });

  const missingCheck = Object.fromEntries(
    Object.entries(checks).filter(([key]) => key !== 'format'),
  );
  const invalid: [string, unknown][] = [
    ['no repositories', { permissionCeiling: [] }],
    ['an unknown field', { repositories: {}, parallelism: 2 }],
    ['a $schema that is not a string', { $schema: 1, repositories: {} }],
    ['a repository key that is not owner/name', { repositories: { web: { checks } } }],
    ['a repository key with a parent segment', { repositories: { 'acme/..': { checks } } }],
    [
      'two repositories that differ only in case',
      { repositories: { 'acme/web': { checks }, 'Acme/Web': { checks } } },
    ],
    ['a repository without checks', { repositories: { 'acme/web': {} } }],
    ['a missing check, which must be null when not available', config({ checks: missingCheck })],
    ['an unknown check', config({ checks: { ...checks, e2e: 'npm run e2e' } })],
    ['an empty check command', config({ checks: { ...checks, lint: '' } })],
    ['a check command of more than one line', config({ checks: { ...checks, lint: 'a\nb' } })],
    ['an unknown repository field', config({ release: 'tag' })],
    ['an unknown house-yeast location', config({ houseYeast: 'nowhere' })],
    ['an unknown test report format', config({ testReport: { format: 'xunit', path: 'r.xml' } })],
    ['a JUnit report without a path', config({ testReport: { format: 'junit' } })],
    ['an absolute report path', config({ testReport: { format: 'junit', path: '/tmp/r.xml' } })],
    [
      'a report path outside the worktree',
      config({ testReport: { format: 'tap', path: '../r.tap' } }),
    ],
    ['a report path with a backslash', config({ testReport: { format: 'tap', path: 'a\\r.tap' } })],
    [
      'a test report without a test check',
      config({ checks: { ...checks, test: null }, testReport: { format: 'tap' } }),
    ],
    ['a setup without a timeout', config({ setup: { command: 'npm ci' } })],
    ['a setup without a command', config({ setup: { timeout: '10m' } })],
    ['a setup with an invalid timeout', config({ setup: { command: 'npm ci', timeout: 'ten' } })],
    ['a setup as a plain command', config({ setup: 'npm ci' })],
    ['AskUserQuestion in the repository tools', config({ tools: ['AskUserQuestion'] })],
    ['an invalid tool rule', config({ tools: ['run(npm test*'] })],
    ['an invalid ceiling rule', config({}, { permissionCeiling: ['run('] })],
    ['an alias in upper case', config({ alias: 'Web' })],
    ['an alias that starts with a digit, as a Brewery batch id does', config({ alias: '1web' })],
    ['an alias with a hyphen, which would split its batch ids', config({ alias: 'my-web' })],
    ['an alias of more than 20 characters', config({ alias: 'a'.repeat(21) })],
    ['an intake without an alias', config({ intake: { labels: ['foedrum'] } })],
    ['an intake without labels', config({ alias: 'web', intake: { labels: [] } })],
    ['an intake with an empty label', config({ alias: 'web', intake: { labels: [''] } })],
    [
      'an intake with an empty milestone',
      config({ alias: 'web', intake: { labels: ['a'], milestone: '' } }),
    ],
    ['an unknown intake field', config({ alias: 'web', intake: { labels: ['a'], author: 'x' } })],
  ];
  for (const [what, value] of invalid) {
    it(`rejects ${what}`, () => {
      assert.equal(accepted(value), false);
    });
  }

  describe('afterRules, the command line that runs after the rules are written (ADR 1190b)', () => {
    type Read = { setup?: RepositorySetup; afterRules?: RepositorySetup } | undefined;
    const repositoryOf = (fields: Record<string, unknown>) =>
      BreweryConfig.parse(config(fields)).repositories['acme/web'] as Read;
    const afterRulesOf = (value: unknown) => repositoryOf({ afterRules: value })?.afterRules;
    /** Where the refusals of `afterRules` point: each at the field or inside it. */
    const pointedAt = (afterRules: unknown) =>
      BreweryConfig.safeParse(config({ afterRules })).error?.issues.map(({ path }) => path);
    const field = ['repositories', 'acme/web', 'afterRules'];

    it('reads a command and a timeout, as a setup has them', () => {
      assert.deepEqual(afterRulesOf({ command: 'npm run rules:write', timeout: '5m' }), {
        command: 'npm run rules:write',
        timeout: '5m',
      });
    });

    it('reads a command line per platform', () => {
      const command = { run: 'npm run rules:write', windows: 'npm.cmd run rules:write' };
      assert.deepEqual(afterRulesOf({ command, timeout: '5m' }), { command, timeout: '5m' });
    });

    // The hour itself is the longest timeout, however it is written.
    for (const timeout of ['1h', '60m', '3600s']) {
      it(`reads a timeout of exactly an hour, written ${timeout}`, () => {
        assert.deepEqual(afterRulesOf({ command: 'npm run rules:write', timeout }), {
          command: 'npm run rules:write',
          timeout,
        });
      });
    }

    it('leaves a repository without it with none, and reads its setup as before (regression test)', () => {
      const repository = repositoryOf({ setup: { command: 'npm ci', timeout: '10m' } });
      assert.equal(repository?.setup?.command, 'npm ci');
      assert.equal(repository?.afterRules, undefined);
      assert.equal('afterRules' in (repository ?? {}), false);
    });

    it('keeps it apart from the setup beside it', () => {
      const repository = repositoryOf({
        setup: { command: 'npm ci', timeout: '10m' },
        afterRules: { command: 'npm run rules:write', timeout: '5m' },
      });
      assert.equal(repository?.setup?.command, 'npm ci');
      assert.equal(repository?.afterRules?.command, 'npm run rules:write');
    });

    // Each refusal names the field's own part, so a refusal that is only an unknown field fails.
    const refused: [string, unknown, (string | number)[]][] = [
      ['without a timeout', { command: 'npm run rules:write' }, [...field, 'timeout']],
      ['without a command', { timeout: '5m' }, [...field, 'command']],
      [
        'with a timeout that is no duration',
        { command: 'x', timeout: 'five' },
        [...field, 'timeout'],
      ],
      ['with a timeout above an hour', { command: 'x', timeout: '2h' }, [...field, 'timeout']],
      ['with a timeout of 61 minutes', { command: 'x', timeout: '61m' }, [...field, 'timeout']],
      ['with a timeout of 3601 seconds', { command: 'x', timeout: '3601s' }, [...field, 'timeout']],
      ['with an empty command', { command: '', timeout: '5m' }, [...field, 'command']],
      [
        'with a command of more than one line',
        { command: 'a\nb', timeout: '5m' },
        [...field, 'command'],
      ],
      ['as a plain command line', 'npm run rules:write', field],
      ['with a field it does not know', { command: 'x', timeout: '5m', cwd: 'docs' }, field],
    ];
    for (const [what, value, path] of refused) {
      it(`refuses an afterRules ${what}, pointing into the field`, () => {
        assert.deepEqual(pointedAt(value), [path]);
      });
    }
  });

  // gh answers from the maintainer's login in the OS keyring, so neither the ceiling nor a
  // repository's tools name it, even under a ceiling of every command.
  const gh: [string, unknown, (string | number)[]][] = [
    [
      'gh in the ceiling',
      config({}, { permissionCeiling: ['run(gh *)'] }),
      ['permissionCeiling', 0],
    ],
    [
      'gh by path in the ceiling',
      config({}, { permissionCeiling: ['read', 'powershell(C:\\Tools\\gh.exe api *)'] }),
      ['permissionCeiling', 1],
    ],
    [
      'gh after a wrapper in the ceiling',
      config({}, { permissionCeiling: ['run(env gh pr list)'] }),
      ['permissionCeiling', 0],
    ],
    [
      'gh by path after a wrapper in the ceiling',
      config({}, { permissionCeiling: ['run(env /usr/bin/gh pr list)'] }),
      ['permissionCeiling', 0],
    ],
    // A star right after the name still names gh.
    [
      'gh with a star in the ceiling',
      config({}, { permissionCeiling: ['run(gh*)'] }),
      ['permissionCeiling', 0],
    ],
    [
      'gh by path with a star in the repository tools',
      config({ tools: ['run(/usr/bin/gh*)'] }, { permissionCeiling: ['run(*)'] }),
      ['repositories', 'acme/web', 'tools', 0],
    ],
    [
      'gh in the repository tools, under a ceiling of every command',
      config({ tools: ['run(npm test)', 'run(gh pr list)'] }, { permissionCeiling: ['run(*)'] }),
      ['repositories', 'acme/web', 'tools', 1],
    ],
  ];
  for (const [what, value, path] of gh) {
    it(`rejects ${what}, pointing at the rule`, () => {
      const result = BreweryConfig.safeParse(value);
      assert.equal(result.success, false);
      assert.deepEqual(
        result.error?.issues.map((issue) => issue.path),
        [path],
      );
      assert.match(result.error?.message ?? '', /only the engine talks to GitHub/);
    });
  }

  // A package manager's runner and its other subcommands are read as the program they run, so gh
  // behind them is named; the ceiling stays no allowlist.
  const refusesGh = (value: unknown, path: (string | number)[]): void => {
    const result = BreweryConfig.safeParse(value);
    assert.equal(result.success, false);
    assert.deepEqual(
      result.error?.issues.map((issue) => issue.path),
      [path],
    );
    assert.match(result.error?.message ?? '', /only the engine talks to GitHub/);
  };

  it('rejects gh after npm exec in the ceiling, pointing at the rule', () => {
    refusesGh(config({}, { permissionCeiling: ['run(npm exec gh *)'] }), ['permissionCeiling', 0]);
  });

  it('rejects gh after pnpm in the ceiling, pointing at the rule', () => {
    refusesGh(config({}, { permissionCeiling: ['run(pnpm gh *)'] }), ['permissionCeiling', 0]);
  });

  it('rejects gh after yarn dlx in the ceiling, pointing at the rule', () => {
    refusesGh(config({}, { permissionCeiling: ['run(yarn dlx gh pr list)'] }), [
      'permissionCeiling',
      0,
    ]);
  });

  it('rejects gh behind corepack and pnpm in the ceiling, pointing at the rule', () => {
    refusesGh(config({}, { permissionCeiling: ['run(corepack pnpm gh *)'] }), [
      'permissionCeiling',
      0,
    ]);
  });

  it('rejects gh after an equals sign in the ceiling, pointing at the rule', () => {
    refusesGh(config({}, { permissionCeiling: ['run(npx --call=gh auth token)'] }), [
      'permissionCeiling',
      0,
    ]);
  });

  it('rejects gh after bunx in the ceiling, pointing at the rule', () => {
    refusesGh(config({}, { permissionCeiling: ['powershell(bunx gh auth token)'] }), [
      'permissionCeiling',
      0,
    ]);
  });

  it('rejects gh after npm exec in the repository tools, under a ceiling of every command', () => {
    refusesGh(
      config(
        { tools: ['run(npm test)', 'run(npm exec gh pr list)'] },
        { permissionCeiling: ['run(*)'] },
      ),
      ['repositories', 'acme/web', 'tools', 1],
    );
  });

  it('rejects gh after pnpm in the repository tools, under a ceiling of every command', () => {
    refusesGh(config({ tools: ['run(pnpm gh pr list)'] }, { permissionCeiling: ['run(*)'] }), [
      'repositories',
      'acme/web',
      'tools',
      0,
    ]);
  });

  it('rejects gh after pnpm in the repository tools, under a ceiling of npm and pnpm', () => {
    refusesGh(
      config(
        { tools: ['run(pnpm gh pr list)'] },
        { permissionCeiling: ['run(npm *)', 'run(pnpm *)'] },
      ),
      ['repositories', 'acme/web', 'tools', 0],
    );
  });

  // Rules that load today and must keep loading: regression tests for the reading.
  it('accepts Bash(npm *) and Bash(pnpm *) in the ceiling, which is no allowlist', () => {
    assert.equal(accepted(config({}, { permissionCeiling: ['run(npm *)'] })), true);
    assert.equal(accepted(config({}, { permissionCeiling: ['run(pnpm *)'] })), true);
  });

  it('accepts npm and pnpm scripts in the repository tools, under their ceiling', () => {
    assert.equal(
      accepted(
        config(
          { tools: ['run(npm run lint)', 'run(pnpm run lint)'] },
          { permissionCeiling: ['run(npm *)', 'run(pnpm *)'] },
        ),
      ),
      true,
    );
  });

  const beyond: [string, unknown, (string | number)[]][] = [
    [
      'a tool broader than the ceiling',
      config({ tools: ['run(npm test*)', 'run(*)'] }),
      ['repositories', 'acme/web', 'tools', 1],
    ],
    [
      'a tool when the ceiling is empty',
      config({ tools: ['read'] }, { permissionCeiling: [] }),
      ['repositories', 'acme/web', 'tools', 0],
    ],
    [
      'a tool when there is no ceiling',
      { repositories: { 'acme/web': { checks, tools: ['run(npm test*)'] } } },
      ['repositories', 'acme/web', 'tools', 0],
    ],
  ];
  for (const [what, value, path] of beyond) {
    it(`rejects ${what}, pointing at the tool`, () => {
      const result = BreweryConfig.safeParse(value);
      assert.equal(result.success, false);
      assert.deepEqual(
        result.error?.issues.map((issue) => issue.path),
        [path],
      );
      assert.match(result.error?.message ?? '', /permission ceiling/);
    });
  }
});

/** The fields `serve` reads. */
interface ServeFields {
  brewery?: string;
  githubApi?: string;
  repositories: Record<string, { source?: string; base?: string }>;
}

describe('BreweryConfig for foedrum serve (ADR 0063)', () => {
  it('names the Brewery and the GitHub API, and each repository its source and base', () => {
    const parsed = BreweryConfig.safeParse(
      config(
        { source: 'managed', base: 'release/2.x' },
        { brewery: 'acme/brewery', githubApi: 'https://github.example.com/api/v3' },
      ),
    ).data as ServeFields | undefined;
    assert.equal(parsed?.brewery, 'acme/brewery');
    assert.equal(parsed?.githubApi, 'https://github.example.com/api/v3');
    assert.equal(parsed?.repositories['acme/web']?.source, 'managed');
    assert.equal(parsed?.repositories['acme/web']?.base, 'release/2.x');
  });

  it('leaves them out when the file does, so a config without them stays valid', () => {
    const parsed = BreweryConfig.parse(config({})) as ServeFields;
    assert.equal(parsed.brewery, undefined);
    assert.equal(parsed.githubApi, undefined);
    assert.equal(parsed.repositories['acme/web']?.source, undefined);
    assert.equal(parsed.repositories['acme/web']?.base, undefined);
  });

  it('refuses a Brewery that is not owner/name', () => {
    assert.equal(accepted(config({}, { brewery: 'brewery' })), false);
  });

  it('refuses a source other than local or managed', () => {
    assert.equal(accepted(config({ source: 'remote' })), false);
  });

  it('refuses a base git would read as an option, a range or no branch', () => {
    for (const base of [
      '-main',
      'main..dev',
      'feat//x',
      'main/',
      'main.lock',
      'a b',
      '',
      'x@{1}',
    ]) {
      assert.equal(accepted(config({ base })), false, base);
    }
  });

  // gh takes a host, not a URL: only an API root gh works out from a host will do.
  it('takes only an API root gh reaches by its host, and names that host', () => {
    for (const [githubApi, host] of [
      ['https://api.github.com', 'github.com'],
      ['https://api.github.com/', 'github.com'],
      ['https://ghe.example/api/v3', 'ghe.example'],
      ['https://GHE.example/api/v3/', 'ghe.example'],
      ['http://api.github.localhost', 'github.localhost'],
    ]) {
      assert.equal(accepted(config({}, { githubApi })), true, githubApi);
      assert.equal(githubHostOf(githubApi ?? ''), host, githubApi);
    }
    for (const githubApi of [
      'http://127.0.0.1:4000',
      'http://localhost:4000/api',
      'http://api.github.com',
      'https://api.github.com/api/v3',
      'https://ghe.example',
      'https://ghe.example/api',
      'https://ghe.example:8443/api/v3',
      'https://api.github.localhost',
      'https://github.localhost/api/v3',
      'https://x.github.localhost/api/v3',
      'ftp://api.github.com',
      'https://user:secret@api.github.com',
      'https://api.github.com/?x=1',
      'not a url',
    ]) {
      assert.equal(accepted(config({}, { githubApi })), false, githubApi);
      assert.equal(githubHostOf(githubApi), undefined, githubApi);
    }
  });
});

describe('BreweryConfig for the intake in foedrum serve (ADR 0068)', () => {
  it('names the allow-listed users, the concurrency and how often the intake polls', () => {
    const result = BreweryConfig.safeParse(
      config({}, { users: ['ann', 'Bob-2'], concurrency: 3, pollEvery: '2m' }),
    );
    assert.equal(result.success, true, result.error?.message);
    assert.deepStrictEqual(
      [result.data?.users, result.data?.concurrency, result.data?.pollEvery],
      [['ann', 'Bob-2'], 3, '2m'],
    );
  });

  it('leaves them out when the file does, so a config without them stays valid', () => {
    const parsed = BreweryConfig.parse(config({}));
    assert.deepStrictEqual(
      [parsed.users, parsed.concurrency, parsed.pollEvery],
      [undefined, undefined, undefined],
    );
  });

  it('refuses a user that is no GitHub login', () => {
    for (const user of ['', '-ann', 'ann-', 'an--n', 'ann bob', 'a'.repeat(40), 'ann/x']) {
      assert.equal(accepted(config({}, { users: [user] })), false, user);
    }
    assert.equal(accepted(config({}, { users: ['a'.repeat(39)] })), true);
  });

  it('takes a concurrency of 1 to 20 whole batches', () => {
    for (const concurrency of [1, 20]) {
      assert.equal(accepted(config({}, { concurrency })), true, String(concurrency));
    }
    for (const concurrency of [0, 21, 1.5, -1, '2']) {
      assert.equal(accepted(config({}, { concurrency })), false, String(concurrency));
    }
  });

  it('takes an openOrders of 1 to 20 whole orders, and leaves it out when the file does (ADR 0217)', () => {
    for (const openOrders of [1, 20]) {
      const parsed = BreweryConfig.parse(config({}, { openOrders })) as { openOrders?: number };
      assert.equal(parsed.openOrders, openOrders, String(openOrders));
    }
    for (const openOrders of [0, 21, 1.5, -1, '2']) {
      assert.equal(accepted(config({}, { openOrders })), false, String(openOrders));
    }
    const parsed = BreweryConfig.parse(config({})) as { openOrders?: number };
    assert.equal(parsed.openOrders, undefined);
  });

  it('says in the description of openOrders that orders being planned or built count, and that the default is 3', () => {
    const schema = JSON.parse(
      readFileSync(join(import.meta.dirname, '..', '..', 'schemas', 'foedrum.json'), 'utf8'),
    ) as { properties?: { openOrders?: { description?: string } } };
    const description = schema.properties?.openOrders?.description ?? '';
    assert.match(description, /\b(planned|built|brew)/i);
    assert.match(description, /default 3\b/);
  });

  it('takes a checkConcurrency of 1 to 20 check steps, and leaves it out when the file does (ADR 0526)', () => {
    for (const checkConcurrency of [1, 20]) {
      const parsed = BreweryConfig.safeParse(config({}, { checkConcurrency }));
      assert.equal(parsed.success, true, String(checkConcurrency));
      const data = parsed.data as { checkConcurrency?: number };
      assert.equal(data.checkConcurrency, checkConcurrency);
    }
    for (const checkConcurrency of [0, 21, 1.5, '2']) {
      const parsed = BreweryConfig.safeParse(config({}, { checkConcurrency }));
      assert.deepEqual(
        parsed.error?.issues.map(({ path }) => path),
        [['checkConcurrency']],
        String(checkConcurrency),
      );
    }
    const parsed = BreweryConfig.safeParse(config({}));
    assert.equal((parsed.data as { checkConcurrency?: number }).checkConcurrency, undefined);
  });

  it('takes a lessonRepeats of 1 or more whole batches, and leaves it out when the file does (ADR 0908e)', () => {
    for (const lessonRepeats of [1, 2, 5]) {
      const parsed = BreweryConfig.safeParse(config({}, { lessonRepeats }));
      assert.equal(parsed.success, true, String(lessonRepeats));
      assert.equal((parsed.data as { lessonRepeats?: number }).lessonRepeats, lessonRepeats);
    }
    for (const lessonRepeats of [0, -1, 1.5, '2']) {
      const parsed = BreweryConfig.safeParse(config({}, { lessonRepeats }));
      assert.deepEqual(
        parsed.error?.issues.map(({ path }) => path),
        [['lessonRepeats']],
        String(lessonRepeats),
      );
    }
    const parsed = BreweryConfig.safeParse(config({}));
    assert.equal(parsed.success, true);
    assert.equal((parsed.data as { lessonRepeats?: number }).lessonRepeats, undefined);
  });

  it('takes planning.subOrderLines, the changed lines a plan aims a sub-order at, as a whole number of 1 or more (#1802)', () => {
    for (const subOrderLines of [1, 800, 1500, 2500]) {
      const parsed = BreweryConfig.safeParse(config({}, { planning: { subOrderLines } }));
      assert.equal(parsed.success, true, String(subOrderLines));
      assert.deepEqual(
        (parsed.data as { planning?: { subOrderLines?: number } }).planning,
        { subOrderLines },
        String(subOrderLines),
      );
    }
  });

  it('refuses a planning.subOrderLines that is no whole number of 1 or more, pointing at it (#1802)', () => {
    for (const subOrderLines of [0, -1, 1.5, '1500', null]) {
      const parsed = BreweryConfig.safeParse(config({}, { planning: { subOrderLines } }));
      assert.deepEqual(
        parsed.error?.issues.map(({ path }) => path),
        [['planning', 'subOrderLines']],
        String(subOrderLines),
      );
    }
  });

  it('subOrderMostLines defaults to 2500 and is refused below subOrderLines', () => {
    const read = (planning: Record<string, unknown>) =>
      BreweryConfig.safeParse(config({}, { planning }));
    for (const planning of [
      { subOrderMostLines: 2500 },
      { subOrderMostLines: 1500 },
      { subOrderLines: 2500 },
      { subOrderLines: 800, subOrderMostLines: 800 },
      { subOrderLines: 3000, subOrderMostLines: 4000 },
    ]) {
      const parsed = read(planning);
      assert.equal(parsed.success, true, JSON.stringify(planning));
      assert.deepEqual(
        (parsed.data as { planning?: unknown }).planning,
        planning,
        JSON.stringify(planning),
      );
    }
    // Below the aim the Brewery sets, or below the 1500 it aims at when it sets none; and an aim
    // past the 2500 a Brewery that sets no most holds.
    for (const planning of [
      { subOrderLines: 1000, subOrderMostLines: 999 },
      { subOrderMostLines: 1499 },
      { subOrderLines: 2501 },
      { subOrderMostLines: 0 },
      { subOrderMostLines: 1.5 },
    ]) {
      assert.deepEqual(
        read(planning).error?.issues.map(({ path }) => path),
        [['planning', 'subOrderMostLines']],
        JSON.stringify(planning),
      );
    }
  });

  it('says in its refusal what the aim and the most are, and when the most was not set', () => {
    const said = (planning: Record<string, unknown>) =>
      BreweryConfig.safeParse(config({}, { planning })).error?.issues.map(({ message }) => message);
    assert.deepEqual(said({ subOrderLines: 1000, subOrderMostLines: 999 }), [
      'Must be at least subOrderLines (1000); it is 999',
    ]);
    assert.deepEqual(said({ subOrderLines: 2501 }), [
      'Must be at least subOrderLines (2501); it is 2500 when it is not set',
    ]);
  });

  it("leaves planning out when the file does, so the default is the reader's: regression test", () => {
    const parsed = BreweryConfig.safeParse(config({}));
    assert.equal(parsed.success, true);
    assert.equal((parsed.data as { planning?: unknown }).planning, undefined);
  });

  it('takes the name of the agent every brewer step runs on, and leaves it out when the file does (ADR 1597)', () => {
    for (const agent of ['claude_sub', 'claude_api', 'a']) {
      const parsed = BreweryConfig.safeParse(config({}, { agent }));
      assert.equal(parsed.success, true, agent);
      assert.equal((parsed.data as { agent?: string }).agent, agent);
    }
    const parsed = BreweryConfig.safeParse(config({}));
    assert.equal(parsed.success, true);
    assert.equal((parsed.data as { agent?: string }).agent, undefined);
  });

  it('refuses an agent that is no name a models.jsonc key can be, naming the field (ADR 1597)', () => {
    for (const agent of ['', 'Claude_API', 'claude api', '../claude', 3, null]) {
      const parsed = BreweryConfig.safeParse(config({}, { agent }));
      assert.deepEqual(
        parsed.error?.issues.map(({ path }) => path),
        [['agent']],
        String(agent),
      );
    }
  });

  it('polls every 30 seconds at most and every hour at least', () => {
    for (const pollEvery of ['30s', '60s', '5m', '1h', '3600s']) {
      assert.equal(accepted(config({}, { pollEvery })), true, pollEvery);
    }
    for (const pollEvery of ['29s', '10s', '61m', '2h', '1d', '60', 'soon']) {
      assert.equal(accepted(config({}, { pollEvery })), false, pollEvery);
    }
  });
});

describe('BreweryConfig: where the test map is kept (ADR 0274)', () => {
  it('keeps the test map in the repository or the Brewery, nowhere else', () => {
    const kept = (testMap: unknown): unknown => {
      const web = BreweryConfig.safeParse(config({ testMap })).data?.repositories['acme/web'];
      return ({ ...web } as { testMap?: unknown }).testMap;
    };
    assert.equal(kept('brewery'), 'brewery');
    assert.equal(kept('repo'), 'repo');
    assert.equal(accepted(config({ testMap: 'git' })), false);
    assert.equal(accepted(config({ testMap: true })), false);
  });

  it("keeps houseYeast's own fallback beside the test map's: regression test", () => {
    const parsed = BreweryConfig.parse(config({ houseYeast: 'brewery' }));
    assert.equal(parsed.repositories['acme/web']?.houseYeast, 'brewery');
  });
});

describe('BreweryConfig: sensitive paths (ADR 0201)', () => {
  it('takes a list of path globs in a repository, kept as written', () => {
    const sensitivePaths = [
      '.github/workflows/**',
      'src/auth/**',
      'db/migrations/*.sql',
      'a b/[ab]*',
      // Near-misses of the refusals: two dots inside a name, a ! past the start.
      'a..b/**',
      'src/[!x]*.ts',
    ];
    const parsed = BreweryConfig.parse(config({ sensitivePaths }));
    assert.deepEqual(parsed.repositories['acme/web']?.sensitivePaths, sensitivePaths);
  });

  it('has no default: a repository without the field names none', () => {
    const parsed = BreweryConfig.parse(config({}));
    assert.equal(parsed.repositories['acme/web']?.sensitivePaths, undefined);
    assert.equal(accepted(config({ sensitivePaths: [] })), true);
  });

  it('refuses a glob that would match nothing git names, or not what it seems to, with one line', () => {
    for (const glob of [
      '',
      ' ',
      '/src/**',
      '!src/auth/**',
      'src\\auth\\**',
      '../x',
      'src/./a',
      'src/../a',
      'src/..',
    ]) {
      const result = BreweryConfig.safeParse(config({ sensitivePaths: ['ok/**', glob] }));
      assert.equal(result.success, false, glob);
      assert.deepEqual(
        result.error?.issues.map(({ path, message }) => ({ path, message })),
        [
          {
            path: ['repositories', 'acme/web', 'sensitivePaths', 1],
            message:
              'Must be a path glob relative to the repository, with / between folders, such as "src/auth/**"',
          },
        ],
        glob,
      );
    }
  });

  it('refuses a list that is not one of strings', () => {
    assert.equal(accepted(config({ sensitivePaths: 'src/**' })), false);
    assert.equal(accepted(config({ sensitivePaths: [1] })), false);
  });
});

describe('BreweryConfig: turnedOff', () => {
  const turnedOff = (value: Record<string, unknown>) => config({}, { turnedOff: value });
  const names = { recipes: ['dry-hop'], brewers: ['panelist'], lenses: ['plan/security'] };

  it('takes the names turned off of each kind, recipes, brewers and lenses, each left out at will', () => {
    for (const value of [names, { recipes: ['dry-hop'] }, { lenses: ['diff/security'] }, {}]) {
      const result = BreweryConfig.safeParse(turnedOff(value));
      assert.ok(result.success, JSON.stringify(result.error?.issues));
      assert.deepEqual((result.data as { turnedOff?: unknown }).turnedOff, value);
    }
  });

  it('refuses a kind of file it does not know under turnedOff', () => {
    assert.equal(accepted(turnedOff(names)), true);
    const result = BreweryConfig.safeParse(turnedOff({ ...names, models: ['claude_sub'] }));
    assert.deepEqual(
      result.error?.issues.map(({ path }) => path.join('.')),
      ['turnedOff'],
    );
  });
});

describe('BreweryConfig: schedules (#1893)', () => {
  const schedules = (...entries: unknown[]) => config({}, { schedules: entries });
  // The paths of the issues a refused value raises, so a refusal is checked on its own field.
  const refusedAt = (value: unknown): string[] => {
    const result = BreweryConfig.safeParse(value);
    assert.equal(result.success, false);
    return result.success ? [] : [...new Set(result.error.issues.map((i) => i.path.join('.')))];
  };

  it('accepts the default entry, and keeps it as written', () => {
    const entry = { recipe: 'repitch', every: '28d' };
    assert.deepEqual((BreweryConfig.parse(schedules(entry)) as { schedules?: unknown }).schedules, [
      entry,
    ]);
  });

  it('accepts an entry with every field, and several entries, and none', () => {
    const full = {
      recipe: 'stocktake',
      every: '7d',
      on: 'mon',
      at: '09:00',
      repository: 'acme/web',
      body: 'lenses: design-conformance',
    };
    assert.equal(accepted(schedules(full)), true);
    assert.deepEqual(
      (
        BreweryConfig.parse(schedules(full, { recipe: 'repitch', every: '28d' })) as {
          schedules?: unknown[];
        }
      ).schedules?.length,
      2,
    );
    assert.equal(accepted(schedules()), true);
  });

  it('accepts any whole number of days', () => {
    for (const every of ['1d', '7d', '28d', '365d']) {
      assert.equal(accepted(schedules({ recipe: 'repitch', every })), true, every);
    }
  });

  it('refuses an `every` that is not a whole number of days', () => {
    // The same entry with a good `every` is accepted: a refusal here is the value's.
    assert.equal(accepted(schedules({ recipe: 'repitch', every: '7d' })), true);
    for (const every of ['12h', '30m', '90s', '0d', '1.5d', '-1d', '7', 'weekly', '', 7]) {
      assert.deepEqual(
        refusedAt(schedules({ recipe: 'repitch', every })),
        ['schedules.0.every'],
        String(every),
      );
    }
  });

  it('accepts each weekday as three lowercase letters, and refuses another `on`', () => {
    for (const on of ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']) {
      assert.equal(accepted(schedules({ recipe: 'repitch', every: '7d', on })), true, on);
    }
    for (const on of ['funday', 'Mon', 'monday', '', 1]) {
      assert.deepEqual(
        refusedAt(schedules({ recipe: 'repitch', every: '7d', on })),
        ['schedules.0.on'],
        String(on),
      );
    }
  });

  it('accepts `at` as HH:MM on a 24-hour clock, and refuses another', () => {
    for (const at of ['00:00', '09:30', '12:00', '23:59']) {
      assert.equal(accepted(schedules({ recipe: 'repitch', every: '7d', at })), true, at);
    }
    for (const at of ['9:30', '24:00', '09:60', '09:30:00', '9am', '0930', '', 9]) {
      assert.deepEqual(
        refusedAt(schedules({ recipe: 'repitch', every: '7d', at })),
        ['schedules.0.at'],
        String(at),
      );
    }
  });

  it('accepts a repository as owner/name, and refuses another', () => {
    assert.equal(
      accepted(schedules({ recipe: 'repitch', every: '7d', repository: 'acme/web' })),
      true,
    );
    for (const repository of ['web', 'acme/web/extra', '', 1]) {
      assert.deepEqual(
        refusedAt(schedules({ recipe: 'repitch', every: '7d', repository })),
        ['schedules.0.repository'],
        String(repository),
      );
    }
  });

  it('accepts a body of text, and refuses one that is not text', () => {
    assert.equal(accepted(schedules({ recipe: 'repitch', every: '7d', body: 'a\nb' })), true);
    assert.deepEqual(refusedAt(schedules({ recipe: 'repitch', every: '7d', body: 1 })), [
      'schedules.0.body',
    ]);
  });

  it('refuses an entry without a recipe or without `every`, and one with a field it does not know', () => {
    assert.equal(accepted(schedules({ recipe: 'repitch', every: '7d' })), true);
    assert.deepEqual(refusedAt(schedules({ every: '7d' })), ['schedules.0.recipe']);
    assert.deepEqual(refusedAt(schedules({ recipe: 'repitch' })), ['schedules.0.every']);
    assert.deepEqual(refusedAt(schedules({ recipe: 'repitch', every: '7d', weekly: true })), [
      'schedules.0',
    ]);
    assert.deepEqual(refusedAt(schedules({ recipe: 7, every: '7d' })), ['schedules.0.recipe']);
    // The second entry is the broken one: the path names its place in the list.
    assert.deepEqual(refusedAt(schedules({ recipe: 'repitch', every: '7d' }, { recipe: 'rack' })), [
      'schedules.1.every',
    ]);
  });

  it('refuses a `schedules` that is not a list', () => {
    assert.equal(accepted(schedules({ recipe: 'repitch', every: '7d' })), true);
    assert.deepEqual(refusedAt(config({}, { schedules: { recipe: 'repitch', every: '7d' } })), [
      'schedules',
    ]);
    assert.deepEqual(refusedAt(config({}, { schedules: 'repitch' })), ['schedules']);
  });
});

describe("BreweryConfig: a repository's description (ADR 0317)", () => {
  it('accepts one line of at most 200 characters, and refuses a line break, an empty one or a longer one (regression test)', () => {
    assert.equal(accepted(config({ description: 'the greet library' })), true);
    assert.equal(accepted(config({ description: 'd'.repeat(200) })), true);
    assert.equal(accepted(config({ description: 'd'.repeat(201) })), false);
    assert.equal(accepted(config({ description: ' ' })), false);
    for (const end of ['\n', '\r', String.fromCodePoint(0x2028), String.fromCodePoint(0x2029)]) {
      assert.equal(accepted(config({ description: `one${end}two` })), false, JSON.stringify(end));
    }
  });
});
