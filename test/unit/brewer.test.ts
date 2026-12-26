import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { BrewerFrontmatter } from '../../src/schemas/brewer.ts';
import { readDoc } from '../../src/schemas/read.ts';

const fixture = join(import.meta.dirname, '..', 'fixtures', 'brewers', 'cellarman.md');

const taster = {
  name: 'taster',
  description: 'Reviews a diff through one lens',
  version: 1,
  output: { doc: 'review.md', schema: 'review' },
  produces: 'report',
  tools: { allow: ['read', 'search', 'run(git diff*)'] },
  access: 'read',
  tree: 'task',
  deadline: '20m',
  maxAttempts: 2,
};

const cooper = {
  ...taster,
  name: 'cooper',
  description: 'Fixes review findings',
  output: { doc: 'fix-report.md', schema: 'fixReport' },
  produces: 'commits',
  access: 'write',
  git: { commit: true },
};

const accepted = (value: unknown): boolean => BrewerFrontmatter.safeParse(value).success;

/** The path and code of each issue that refuses `value`, in path order; none when it is accepted. */
const issuesOf = (value: unknown): { path: string; code: string }[] => {
  const read = BrewerFrontmatter.safeParse(value);
  if (read.success) return [];
  return read.error.issues
    .map(({ path, code }) => ({ path: path.join('.'), code }))
    .sort((a, b) => a.path.localeCompare(b.path));
};

describe('BrewerFrontmatter', () => {
  it('accepts the example brewer of brewers-and-recipes §1.2', () => {
    const result = readDoc(readFileSync(fixture, 'utf8'), BrewerFrontmatter);
    assert.equal(result.valid, true, result.valid ? '' : result.reason);
    assert.match(result.valid ? result.body : '', /^Implement the plan in \{plan\}/);
  });

  it('fills in the defaults of a read-only brewer', () => {
    assert.deepEqual(BrewerFrontmatter.parse(taster), {
      ...taster,
      inputs: [],
      houseYeast: false,
      tools: { allow: taster.tools.allow, deny: [] },
      skills: [],
      mcp: [],
      context: 'lean',
      env: {},
      retryMode: 'fresh',
      guards: [],
    });
  });

  it('refuses a houseYeast that is none of true, false and "everywhere" (regression test)', () => {
    assert.deepEqual(
      issuesOf({ ...taster, houseYeast: 'always' }).map(({ path }) => path),
      ['houseYeast'],
    );
  });

  it('accepts a writing brewer that commits', () => {
    assert.equal(accepted(cooper), true);
  });

  it('defaults a writing brewer to not committing', () => {
    const { git: _, ...noGit } = cooper;
    const parsed = BrewerFrontmatter.parse({ ...noGit, produces: 'report' });
    assert.deepEqual((parsed as { git?: unknown }).git, { commit: false });
  });

  it('accepts environment variables', () => {
    assert.equal(accepted({ ...taster, env: { DEBUG: '1', MY_VAR: 'x', _UNDER: '' } }), true);
  });

  it('accepts a stall rule with one limit', () => {
    assert.equal(accepted({ ...taster, stall: { minutes: 5 } }), true);
  });

  // The stall is a hung process, no line from claude's stream for N minutes. Claude
  // Code's --max-turns is the only turn limit, so the stall has no turns.
  it('refuses the turns of a stall rule beside its minutes, at the stall', () => {
    assert.equal(accepted({ ...taster, stall: { minutes: 5 } }), true);
    assert.deepEqual(issuesOf({ ...taster, stall: { turns: 10, minutes: 5 } }), [
      { path: 'stall', code: 'unrecognized_keys' },
    ]);
  });

  it('refuses a stall rule of turns alone: it has no minutes, and its turns are no field', () => {
    assert.deepEqual(issuesOf({ ...taster, stall: { turns: 10 } }), [
      { path: 'stall', code: 'unrecognized_keys' },
      { path: 'stall.minutes', code: 'invalid_type' },
    ]);
  });

  it('refuses a stall rule without minutes, at its minutes', () => {
    assert.deepEqual(issuesOf({ ...taster, stall: {} }), [
      { path: 'stall.minutes', code: 'invalid_type' },
    ]);
  });

  it('accepts every tree for a read-only brewer', () => {
    for (const tree of ['task', 'integration', 'checkout', 'scratch']) {
      assert.equal(accepted({ ...taster, tree }), true, tree);
    }
  });

  it('accepts inputs from the order, a step and a repository file', () => {
    const inputs = [
      { name: 'order', from: 'order' },
      { name: 'plan', from: 'step:plan', trusted: false },
      { name: 'readme', from: 'file:docs/README.md' },
    ];
    assert.equal(accepted({ ...taster, inputs }), true);
  });

  it('accepts an input from a lens of lenses/diff/ or lenses/plan/ (ADR 0098, ADR 0143)', () => {
    for (const from of ['lens:diff/test-design', 'lens:plan/coverage']) {
      assert.equal(accepted({ ...taster, inputs: [{ name: 'focus', from }] }), true, from);
    }
  });

  it('refuses an input from a lens of lenses/code/, since a Stocktaker reads the diff/ lenses (ADR 0143)', () => {
    for (const lens of ['code/dead-code', 'code/security']) {
      const inputs = [{ name: 'focus', from: `lens:${lens}` }];
      assert.deepEqual(issuesOf({ ...taster, inputs }), [
        { path: 'inputs.0.from', code: 'custom' },
      ]);
      const diffLens = [{ name: 'focus', from: `lens:diff/${lens.slice('code/'.length)}` }];
      assert.equal(accepted({ ...taster, inputs: diffLens }), true, lens);
    }
  });

  it('names diff/ and plan/ and no third folder when it refuses an input from a lens of no folder (ADR 0143)', () => {
    const read = BrewerFrontmatter.safeParse({
      ...taster,
      inputs: [{ name: 'x', from: 'lens:src/security' }],
    });
    assert.equal(read.success, false);
    const message = read.error?.issues[0]?.message ?? '';
    assert.match(message, /diff\/<name>/);
    assert.match(message, /plan\/<name>/);
    assert.doesNotMatch(message, /code\/<name>/);
  });

  it('accepts an input from the plan entry a sub-order was ordered from (ADR 0290)', () => {
    const inputs = [{ name: 'planEntry', from: 'plan-entry' }];
    assert.equal(accepted({ ...taster, inputs }), true);
  });

  it('accepts an input from the sections an earlier attempt of the step wrote (#947)', () => {
    const inputs = [{ name: 'earlierSections', from: 'earlier-sections' }];
    assert.equal(accepted({ ...taster, inputs }), true);
  });

  it("accepts an input from the repository's testChanged line (ADR 0417)", () => {
    const inputs = [{ name: 'testChanged', from: 'test-changed' }];
    assert.equal(accepted({ ...taster, inputs }), true);
  });

  it('accepts an input from the older test files the change reaches (#1612)', () => {
    const inputs = [{ name: 'olderTests', from: 'older-tests' }];
    assert.equal(accepted({ ...taster, inputs }), true);
  });

  it('accepts an input from the learnings of every batch in the store (#234)', () => {
    const inputs = [{ name: 'learnings', from: 'learnings' }];
    assert.equal(accepted({ ...taster, inputs }), true);
  });

  it("accepts an input from the Brewery's other claimed orders (#1733)", () => {
    const inputs = [{ name: 'orders', from: 'orders' }];
    assert.equal(accepted({ ...taster, inputs }), true);
  });

  it("accepts an input from the open pull requests of the order's repository (#1733)", () => {
    const inputs = [{ name: 'openPullRequests', from: 'open-pull-requests' }];
    assert.equal(accepted({ ...taster, inputs }), true);
  });

  it('refuses a source that only starts like one of the new two', () => {
    for (const from of ['orders:1', 'open-pull-request', 'order-s', 'open-pull-requests:acme']) {
      assert.equal(accepted({ ...taster, inputs: [{ name: 'x', from }] }), false, from);
    }
  });

  it('names the plan entry, the release and the Brewery lists among the sources when it refuses an unknown one (ADR 0290, ADR 0291, #1733)', () => {
    const read = BrewerFrontmatter.safeParse({
      ...taster,
      inputs: [{ name: 'x', from: 'web:x' }],
    });
    assert.equal(read.success, false);
    assert.match(
      read.error?.issues[0]?.message ?? '',
      /"plan", "plan-entry", "release", "checks", "test-line", "test-changed", "older-tests", "learnings", "orders", "open-pull-requests", "step:<step id>"/,
    );
  });

  it('defaults an input to untrusted', () => {
    const parsed = BrewerFrontmatter.parse({
      ...taster,
      inputs: [{ name: 'plan', from: 'step:plan' }],
    });
    assert.deepEqual((parsed as { inputs?: unknown }).inputs, [
      { name: 'plan', from: 'step:plan', trusted: false },
    ]);
  });

  const invalid: [string, unknown][] = [
    [
      'setup, which moved to the repository in foedrum.jsonc (ADR 0023)',
      { ...cooper, setup: 'npm ci' },
    ],
    ['setup with a timeout', { ...cooper, setup: { command: 'npm ci', timeout: '10m' } }],
    ['an unknown field', { ...taster, temperature: 0.2 }],
    ['no name', { ...taster, name: undefined }],
    ['a name that is not path-safe', { ...taster, name: 'Taster' }],
    ['an empty description', { ...taster, description: '' }],
    ['version zero', { ...taster, version: 0 }],
    ['a fractional version', { ...taster, version: 1.5 }],
    ['a model alias rather than a level', { ...taster, model: 'reviewer' }],
    ['an upper-case model level', { ...taster, model: 'Strong' }],
    ['a Claude Code effort word', { ...taster, effort: 'high' }],
    [
      'an output doc that is not path-safe',
      { ...taster, output: { doc: '../x.md', schema: 'review' } },
    ],
    [
      'an output schema name with a dash',
      { ...taster, output: { doc: 'r.md', schema: 'my-review' } },
    ],
    ['an unknown product', { ...taster, produces: 'pullRequest' }],
    ['AskUserQuestion in the allowlist', { ...taster, tools: { allow: ['AskUserQuestion'] } }],
    ['an invalid allowlist rule', { ...taster, tools: { allow: ['run(git diff*'] } }],
    ['no allowlist', { ...taster, tools: { deny: ['web-fetch'] } }],
    ['an unknown context', { ...taster, context: 'full' }],
    ['an unknown access', { ...taster, access: 'admin' }],
    ['an unknown tree', { ...taster, tree: 'main' }],
    ['a writing brewer in a read-only checkout', { ...cooper, tree: 'checkout' }],
    ['git settings on a read-only brewer', { ...taster, git: { commit: false } }],
    ['commits from a read-only brewer', { ...taster, produces: 'commits' }],
    ['commits from a brewer that does not commit', { ...cooper, git: { commit: false } }],
    [
      'requiresCommits on a brewer that produces no commits',
      { ...taster, guards: ['requiresCommits'] },
    ],
    ['an unknown guard', { ...taster, guards: ['noSecrets'] }],
    ['a guard listed twice', { ...taster, guards: ['scope', 'scope'] }],
    ['no deadline', { ...taster, deadline: undefined }],
    ['an invalid deadline', { ...taster, deadline: '20' }],
    ['zero attempts', { ...taster, maxAttempts: 0 }],
    ['zero turns', { ...taster, maxTurns: 0 }],
    ['zero denials', { ...taster, maxDenials: 0 }],
    ['a stall rule without a limit', { ...taster, stall: {} }],
    ['an unknown retry mode', { ...taster, retryMode: 'again' }],
    ['an environment variable name with a dash', { ...taster, env: { 'MY-VAR': '1' } }],
    ['an environment variable value that is not a string', { ...taster, env: { DEBUG: 1 } }],
    ['an input from an unknown source', { ...taster, inputs: [{ name: 'x', from: 'web:x' }] }],
    [
      'an input from a step id that is not path-safe',
      { ...taster, inputs: [{ name: 'x', from: 'step:Plan' }] },
    ],
    [
      'an input from a file outside the worktree',
      { ...taster, inputs: [{ name: 'x', from: 'file:../x' }] },
    ],
    [
      'an input from a lens name that is not path-safe',
      { ...taster, inputs: [{ name: 'x', from: 'lens:diff/../security' }] },
    ],
    [
      'an input from a lens name in capitals',
      { ...taster, inputs: [{ name: 'x', from: 'lens:diff/Bad' }] },
    ],
    [
      'an input from a lens without its folder (ADR 0143)',
      { ...taster, inputs: [{ name: 'x', from: 'lens:test-design' }] },
    ],
    [
      'an input from a lens with text before its folder (ADR 0143)',
      { ...taster, inputs: [{ name: 'x', from: 'lens:xdiff/security' }] },
    ],
    [
      'an input from a lens named like a Windows device (ADR 0143)',
      { ...taster, inputs: [{ name: 'x', from: 'lens:diff/con' }] },
    ],
    [
      'an input from a lens named like a Windows device with an extension (ADR 0143)',
      { ...taster, inputs: [{ name: 'x', from: 'lens:plan/nul.x' }] },
    ],
    [
      'an input from a lens of another folder (ADR 0143)',
      { ...taster, inputs: [{ name: 'x', from: 'lens:src/security' }] },
    ],
    [
      'a trusted order, which is always untrusted',
      { ...taster, inputs: [{ name: 'o', from: 'order', trusted: true }] },
    ],
    // Out docs are model output that read the order; a trusted source needs an ADR first.
    [
      'a trusted step input',
      { ...taster, inputs: [{ name: 'plan', from: 'step:plan', trusted: true }] },
    ],
    [
      'a trusted repository file, which is repository content (ADR 0018)',
      { ...taster, inputs: [{ name: 'readme', from: 'file:README.md', trusted: true }] },
    ],
    [
      'an input name that is not a variable name',
      { ...taster, inputs: [{ name: 'the plan', from: 'order' }] },
    ],
    // A push with git's options before it gets past every deny rule.
    [
      'a shell rule that reaches git with no fixed subcommand',
      { ...taster, tools: { allow: ['read', 'run(git *)'] } },
    ],
    ['a whole shell', { ...taster, tools: { allow: ['read', 'powershell'] } }],
    // gh answers from the maintainer's login in the OS keyring.
    ['a shell rule that starts gh', { ...taster, tools: { allow: ['read', 'run(gh pr view *)'] } }],
    [
      'gh after a wrapper',
      { ...taster, tools: { allow: ['read', 'powershell(env gh api user)'] } },
    ],
    // Claude Code never consults a path rule for these tools.
    ['a Write path rule', { ...taster, tools: { allow: ['read', 'write(docs/**)'] } }],
    ['a MultiEdit path rule', { ...taster, tools: { allow: ['read', 'MultiEdit(docs/**)'] } }],
    ['a NotebookEdit path rule', { ...taster, tools: { allow: ['NotebookEdit(a.ipynb)'] } }],
    ['a Glob path rule', { ...taster, tools: { allow: ['find(src/**)'] } }],
    ['a Write path rule in deny', { ...taster, tools: { allow: ['read'], deny: ['write(x)'] } }],
    [
      'two inputs with the same name',
      {
        ...taster,
        inputs: [
          { name: 'plan', from: 'step:plan' },
          { name: 'plan', from: 'step:gauge' },
        ],
      },
    ],
  ];
  for (const [what, value] of invalid) {
    it(`rejects ${what}`, () => {
      assert.equal(accepted(value), false);
    });
  }
});

// A package manager's runner is `npx` under another name, and its other subcommands are read as
// the program they run. The brewer file is refused when it loads.
describe('BrewerFrontmatter shell rules and the runners of a package manager (ADR 0165)', () => {
  // Each test is named by claude's spelling of the rule the brewer file writes in Foedrum's words.
  const inWords = (rule: string): string =>
    rule.replace(/^Bash\b/, 'run').replace(/^PowerShell\b/, 'powershell');
  const allowing = (rule: string) => ({ ...taster, tools: { allow: ['read', inWords(rule)] } });

  it('rejects a brewer file that allows Bash(npm exec *)', () => {
    assert.equal(accepted(allowing('Bash(npm exec *)')), false);
  });

  it('rejects a brewer file that allows Bash(npm *)', () => {
    assert.equal(accepted(allowing('Bash(npm *)')), false);
  });

  it('rejects a brewer file that allows PowerShell(npm.ps1 exec *)', () => {
    assert.equal(accepted(allowing('PowerShell(npm.ps1 exec *)')), false);
  });

  it('rejects a brewer file that allows Bash(npm exec gh pr list)', () => {
    assert.equal(accepted(allowing('Bash(npm exec gh pr list)')), false);
  });

  it('rejects a brewer file that allows Bash(npm exec gh auth token)', () => {
    assert.equal(accepted(allowing('Bash(npm exec gh auth token)')), false);
  });

  it('rejects a brewer file that allows Bash(pnpm dlx *)', () => {
    assert.equal(accepted(allowing('Bash(pnpm dlx *)')), false);
  });

  it('rejects a brewer file that allows Bash(pnpm git -C . push)', () => {
    assert.equal(accepted(allowing('Bash(pnpm git -C . push)')), false);
  });

  it('rejects a brewer file that allows Bash(yarn gh pr list)', () => {
    assert.equal(accepted(allowing('Bash(yarn gh pr list)')), false);
  });

  it('rejects a brewer file that allows Bash(bunx *)', () => {
    assert.equal(accepted(allowing('Bash(bunx *)')), false);
  });

  it('rejects a brewer file that allows Bash(bun run *)', () => {
    assert.equal(accepted(allowing('Bash(bun run *)')), false);
  });

  it('rejects a brewer file that allows Bash(corepack pnpm exec *)', () => {
    assert.equal(accepted(allowing('Bash(corepack pnpm exec *)')), false);
  });

  it('rejects a brewer file that allows PowerShell(npx.ps1 *)', () => {
    assert.equal(accepted(allowing('PowerShell(npx.ps1 *)')), false);
  });

  it('rejects a brewer file that allows Bash(npx --call=gh auth token)', () => {
    assert.equal(accepted(allowing('Bash(npx --call=gh auth token)')), false);
  });

  it('rejects a brewer file that allows Bash(env --split-string=gh auth token)', () => {
    assert.equal(accepted(allowing('Bash(env --split-string=gh auth token)')), false);
  });

  // Rules that load today and must keep loading: regression tests for the reading.
  it('accepts a brewer file that allows Bash(npm run *) and Bash(npm ci)', () => {
    assert.equal(accepted(allowing('Bash(npm run *)')), true);
    assert.equal(accepted(allowing('Bash(npm ci)')), true);
  });

  it('accepts a brewer file that allows Bash(npm exec biome format --write)', () => {
    assert.equal(accepted(allowing('Bash(npm exec biome format --write)')), true);
  });

  it('accepts a brewer file that allows Bash(npx -y tsc)', () => {
    assert.equal(accepted(allowing('Bash(npx -y tsc)')), true);
  });

  it('accepts a brewer file that allows Bash(pnpm run *) and Bash(yarn run lint)', () => {
    assert.equal(accepted(allowing('Bash(pnpm run *)')), true);
    assert.equal(accepted(allowing('Bash(yarn run lint)')), true);
  });

  it('accepts a brewer file that allows Bash(bun run lint) and Bash(corepack enable)', () => {
    assert.equal(accepted(allowing('Bash(bun run lint)')), true);
    assert.equal(accepted(allowing('Bash(corepack enable)')), true);
  });
});

// Names that would undo the brewer's minimal environment, its sandbox or its credentials. The
// runner applies its own variables last (the real guarantee); the schema catches mistakes early.
// The brewer file says what to write instead, when it loads.
describe('BrewerFrontmatter file-tool path rules', () => {
  for (const [rule, instead] of [
    ['write(docs/**)', 'edit(docs/**)'],
    ['find(src/**)', 'read(src/**)'],
  ] as const) {
    it(`refuses ${rule}, naming ${instead}`, () => {
      const result = BrewerFrontmatter.safeParse({ ...taster, tools: { allow: [rule] } });
      assert.equal(result.success, false);
      assert.match(result.error?.message ?? '', new RegExp(instead.replace(/[()*]/g, '\\$&')));
    });
  }
});

describe("BrewerFrontmatter rules in Foedrum's words", () => {
  const withTools = (allow: string[], deny: string[] = []) => ({
    ...taster,
    tools: { allow, deny },
  });

  it('accepts every word in a brewer file, allowed or denied', () => {
    const allow = [
      'read',
      'search',
      'find',
      'edit(plan.md)',
      'write',
      'run(npm test)',
      'powershell(npm test)',
      'web-search',
      'web-fetch(domain:example.com)',
      'helpers',
    ];
    const deny = [
      'read(.env)',
      'write',
      'find',
      'run(git push *)',
      'web-search',
      'web-fetch',
      'helpers',
    ];
    assert.deepEqual(issuesOf(withTools(allow, deny)), []);
  });

  it("refuses claude's old words in allow and in deny, each at its rule, with the words it may use", () => {
    const value = withTools(['read', 'Bash(npm test)'], ['WebFetch']);
    assert.deepEqual(
      issuesOf(value).map(({ path }) => path),
      ['tools.allow.1', 'tools.deny.0'],
    );
    const messages = BrewerFrontmatter.safeParse(value).error?.issues.map((i) => i.message);
    for (const message of messages ?? []) assert.match(message, /web-fetch/);
  });

  // A backslash quotes in Bash, so g\it runs git there; in PowerShell it separates folders.
  it('reads run as Bash, where a backslash quotes, and powershell as PowerShell', () => {
    assert.deepEqual(issuesOf(withTools(['read', 'powershell(C:\\tools\\gradlew.bat *)'])), []);
    assert.deepEqual(
      issuesOf(withTools(['read', 'run(C:\\tools\\gradlew.bat *)'])).map(({ path }) => path),
      ['tools.allow.1'],
    );
  });
});

describe('BrewerFrontmatter env', () => {
  const reserved: [string, string][] = [
    ['NODE_*', 'NODE_OPTIONS'],
    ['npm_config_*', 'NPM_CONFIG_IGNORE_SCRIPTS'],
    ['PATH', 'Path'],
    ['PATHEXT', 'PATHEXT'],
    ['COMSPEC', 'ComSpec'],
    ['SYSTEMROOT', 'SystemRoot'],
    ['HOME', 'HOME'],
    ['USERPROFILE', 'USERPROFILE'],
    ['APPDATA', 'APPDATA'],
    ['ANTHROPIC_*', 'ANTHROPIC_BASE_URL'],
    ['CLAUDE_*', 'CLAUDE_CONFIG_DIR'],
    ['GIT_*', 'GIT_SSH_COMMAND'],
    ['SSH_*', 'SSH_AUTH_SOCK'],
    ['LD_*', 'LD_PRELOAD'],
    ['DYLD_*', 'DYLD_INSERT_LIBRARIES'],
    ['BASH_ENV', 'BASH_ENV'],
    ['ENV', 'env'],
    ['*_PROXY', 'https_proxy'],
    ['*_PROXY without a scheme', 'NO_PROXY'],
    ['a GitHub token (ADR 0109)', 'GH_TOKEN'],
    ['a GitHub token (ADR 0109)', 'github_token'],
    ['a GitHub token (ADR 0109)', 'GH_ENTERPRISE_TOKEN'],
    ['a GitHub token (ADR 0109)', 'GITHUB_ENTERPRISE_TOKEN'],
  ];
  for (const [family, name] of reserved) {
    it(`rejects ${family} (${name})`, () => {
      assert.equal(accepted({ ...taster, env: { [name]: 'x' } }), false);
    });
  }

  it('accepts names that only start or end like a reserved one', () => {
    const env = {
      NODEJS_LOG: '1',
      HOMEPAGE: 'x',
      ENVIRONMENT: 'ci',
      GITHUB_REF: 'x',
      GITHUB_TOKEN_PATH: 'x',
      MY_GH_TOKEN: 'x',
      PROXY: 'x',
      PATHS: 'x',
    };
    assert.equal(accepted({ ...taster, env }), true);
  });

  it('rejects names that differ only in case', () => {
    assert.equal(accepted({ ...taster, env: { MY_VAR: '1', My_Var: '2' } }), false);
  });

  it('says a GitHub token is refused because a push could carry it, not that the runner sets it', () => {
    const message = BrewerFrontmatter.safeParse({ ...taster, env: { GH_TOKEN: 'x' } }).error
      ?.message;
    assert.match(message ?? '', /GitHub token/);
    assert.doesNotMatch(message ?? '', /runner sets/);
  });
});
