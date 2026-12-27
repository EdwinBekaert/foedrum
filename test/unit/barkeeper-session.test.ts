// `foedrum barkeeper`: what claude is started with, its command line, its settings and its
// environment, when no session opens, and the plugin's new window. claude, git and the signals are
// fakes: no process starts.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FOEDRUM_DEFAULTS } from '../../src/engine/brewery-files.ts';
import { BrewerFrontmatter } from '../../src/schemas/brewer.ts';
import { readDoc } from '../../src/schemas/read.ts';
import {
  type BarkeeperSession,
  barkeeperSession,
  type ClaudeStart,
  flagValue,
  toolsOf,
  valuesOf,
} from '../helpers/barkeeper-session.ts';
import { denied } from '../helpers/deny-rule.ts';
import { agentsFile } from '../helpers/models.ts';
import { folderOfGlob, pathRuled, ruleGlob, rulePath, specifierOf } from '../helpers/path-rule.ts';

const opened: BarkeeperSession[] = [];
const session = (...given: Parameters<typeof barkeeperSession>): BarkeeperSession => {
  const made = barkeeperSession(...given);
  opened.push(made);
  return made;
};
afterEach(() => {
  for (const each of opened.splice(0)) each.remove();
});

const allowOf = ({ settings }: ClaudeStart) => settings.permissions?.allow ?? [];
const askOf = ({ settings }: ClaudeStart) => settings.permissions?.ask ?? [];
const denyOf = ({ settings }: ClaudeStart) => settings.permissions?.deny ?? [];

/** A shell rule with `:*` written as ` *`, which claude reads alike. */
const spaced = (rules: readonly string[]) => rules.map((rule) => rule.replace(/:\*\)$/, ' *)'));

const EDIT_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'];
const SEARCH_AND_READ = ['Read', 'Grep', 'Glob'];

describe("the Barkeeper session's command line and tools", () => {
  it('starts claude, where the PATH lookup finds it, in the Brewery checkout', async () => {
    const barkeeper = session();
    const start = await barkeeper.open();
    assert.equal(start.program, '/made-up/bin/claude');
    assert.equal(resolve(start.cwd), resolve(barkeeper.brewery));
  });

  it('is interactive, in permission mode default, with no flag that skips a prompt', async () => {
    const { args } = await session().open();
    assert.equal(flagValue(args, '--permission-mode'), 'default');
    assert.equal(args.filter((arg) => arg.startsWith('--permission-mode')).length, 1);
    assert.ok(!args.some((arg) => arg.includes('dangerously-skip-permissions')), args.join(' '));
    assert.ok(!args.includes('--print') && !args.includes('-p'), args.join(' '));
  });

  it('loads no setting source and no MCP server', async () => {
    const { args } = await session().open();
    assert.equal(flagValue(args, '--setting-sources'), '');
    assert.ok(args.includes('--strict-mcp-config'), args.join(' '));
    assert.ok(!args.some((arg) => arg.startsWith('--mcp-config')), args.join(' '));
    assert.ok(!args.some((arg) => arg.startsWith('--plugin')), args.join(' '));
  });

  // A shell runs the line, so a path with a space in it must be quoted.
  it("sets a status line that runs Foedrum's own script with this node, each path quoted", async () => {
    const { settings } = await session().open();
    assert.equal(settings.statusLine?.type, 'command');
    const slashed = (text: string) => text.replaceAll('\\', '/');
    const command = slashed(settings.statusLine?.command ?? '');
    const script = new URL('../../src/brewers/barkeeper-status-line-main.ts', import.meta.url);
    for (const path of [process.execPath, fileURLToPath(script)].map(slashed)) {
      const quoted = [`"${path}"`, `'${path}'`];
      assert.ok(
        quoted.some((each) => command.includes(each)),
        command,
      );
    }
  });

  it('has no --safe-mode, which would turn the hook off', async () => {
    const { args, settings } = await session().open();
    assert.ok(!args.includes('--safe-mode'), args.join(' '));
    assert.notEqual(settings.disableAllHooks, true);
  });

  it('switches the bundled skills off in its settings and gives no Skill tool, leaving /mcp a command', async () => {
    const start = await session().open();
    assert.equal(start.settings.disableBundledSkills, true);
    assert.ok(!toolsOf(start).includes('Skill'), toolsOf(start).join(','));
    assert.ok(!start.args.includes('--disable-slash-commands'), start.args.join(' '));
  });

  it('gives the shell, the read and search tools and no other that could run or change something: no Agent', async () => {
    const tools = toolsOf(await session().open());
    for (const tool of ['Bash', ...SEARCH_AND_READ]) assert.ok(tools.includes(tool), tool);
    const harmless = ['WebSearch', 'WebFetch', 'AskUserQuestion', 'TodoWrite'];
    assert.deepEqual(
      tools.filter((tool) => ![...SEARCH_AND_READ, 'Bash', ...harmless].includes(tool)),
      [],
    );
  });

  it('may not edit a file: no edit tool in its tool list and no rule that allows one', async () => {
    const start = await session().open();
    const tools = toolsOf(start);
    assert.ok(tools.length > 0, 'no tool list');
    assert.deepEqual(
      tools.filter((tool) => EDIT_TOOLS.includes(tool)),
      [],
    );
    const allowed = [...allowOf(start), ...valuesOf(start.args, '--allowedTools')];
    assert.deepEqual(
      allowed.filter((rule) => EDIT_TOOLS.includes(rule.split('(')[0] ?? '')),
      [],
    );
  });
});

describe("the Barkeeper session's rules on the shell and the web", () => {
  it("may run Foedrum's own commands and no other", async () => {
    const start = await session().open();
    const shell = [...allowOf(start), ...valuesOf(start.args, '--allowedTools')].filter((rule) =>
      rule.startsWith('Bash'),
    );
    assert.deepEqual([...new Set(spaced(shell))], ['Bash(foedrum *)']);
  });

  it('asks before foedrum once, beside the allow rule on foedrum, and not before a retry', async () => {
    const ask = spaced(askOf(await session().open()));
    assert.ok(denied(ask, 'Bash', 'foedrum once retry 1211 --reason x'), ask.join(' '));
    assert.ok(!denied(ask, 'Bash', 'foedrum retry 1211 --reason x'), ask.join(' '));
  });

  it('asks before each web search and each web fetch, with a rule on the bare name', async () => {
    const start = await session().open();
    for (const tool of ['WebSearch', 'WebFetch']) {
      assert.ok(toolsOf(start).includes(tool), `no ${tool} tool`);
      assert.ok(askOf(start).includes(tool), `no ask rule ${tool}`);
      assert.deepEqual(
        allowOf(start).filter((rule) => rule.startsWith(tool)),
        [],
      );
    }
  });

  // --strict-mcp-config limits which servers load; the rule refuses a tool that is there anyway.
  it('denies every MCP tool by a rule', async () => {
    const deny = denyOf(await session().open());
    assert.ok(deny.includes('mcp__*'), deny.join(' '));
  });

  it('has neither web tool in its tool list where webAccess is false', async () => {
    const tools = toolsOf(await session({ webAccess: false }).open());
    assert.ok(tools.includes('Read'), tools.join(','));
    assert.deepEqual(
      tools.filter((tool) => tool.startsWith('Web')),
      [],
    );
  });
});

describe('the folders the Barkeeper session may read', () => {
  it('are the Brewery, a checkout of each target repository and the shipped docs, and no other', async () => {
    const barkeeper = session();
    const start = await barkeeper.open();
    const roots = { cwd: start.cwd, home: barkeeper.home };
    assert.deepEqual(start.checkouts.map(({ repo }) => repo).sort(), ['acme/api', 'acme/web']);
    const rules = [...allowOf(start), ...valuesOf(start.args, '--allowedTools')];
    assert.deepEqual(
      rules.filter((rule) => SEARCH_AND_READ.includes(rule)),
      [],
      'a bare rule allows the whole disk',
    );
    const ruled = rules.flatMap((rule) =>
      SEARCH_AND_READ.flatMap((tool) => {
        const specifier = specifierOf(rule, tool);
        if (specifier === undefined) return [];
        const glob = ruleGlob(specifier, roots);
        return [glob === undefined ? specifier : folderOfGlob(glob)];
      }),
    );
    const added = [
      ...(start.settings.permissions?.additionalDirectories ?? []),
      ...valuesOf(start.args, '--add-dir'),
    ].map((folder) => rulePath(resolve(start.cwd, folder)));
    const named = [...ruled, ...added];
    const checkouts = start.checkouts.map(({ path }) => rulePath(path));
    assert.deepEqual(
      checkouts.filter((path) => !named.includes(path)),
      [],
      `not every checkout is named: ${named.join(', ')}`,
    );
    const docs = rulePath(resolve(FOEDRUM_DEFAULTS, '..', 'docs'));
    assert.ok(named.includes(docs), `the shipped docs are not named: ${named.join(', ')}`);
    const may = [rulePath(barkeeper.brewery), ...checkouts, docs];
    assert.deepEqual(
      named.filter((folder) => !may.includes(folder)),
      [],
    );
  });

  it('refuses a read outside them rather than asking about it', async () => {
    const { settings } = await session().open();
    assert.equal(settings.permissions?.blockReadsOutsideWorkingDirectories, true);
  });

  // Claude Code applies a Read rule to Grep and Glob too.
  it('denies models.jsonc, .foedrum/local.jsonc and .env files, in the Brewery and in every checkout', async () => {
    const barkeeper = session();
    const start = await barkeeper.open();
    const roots = { cwd: start.cwd, home: barkeeper.home };
    assert.equal(start.checkouts.length, 2);
    const folders = [barkeeper.brewery, ...start.checkouts.map(({ path }) => path)];
    const files = [
      ['models.jsonc'],
      ['.foedrum', 'local.jsonc'],
      ['.env'],
      ['.env.local'],
      ['deploy', '.env'],
    ];
    const open = folders.flatMap((folder) =>
      files
        .map((names) => join(folder, ...names))
        .filter((file) => !pathRuled(denyOf(start), 'Read', file, roots)),
    );
    assert.deepEqual(open, []);
    assert.ok(!pathRuled(denyOf(start), 'Read', join(barkeeper.brewery, 'foedrum.jsonc'), roots));
  });
});

describe("the Barkeeper session's environment and prompt", () => {
  it('starts with FOEDRUM_SURFACE=barkeeper, so each command is recorded under its name', async () => {
    const { env } = await session().open();
    assert.equal(env.FOEDRUM_SURFACE, 'barkeeper');
  });

  it("keeps every CLAUDE.md and the auto memory out, whatever the engineer's environment says", async () => {
    const { env } = await session().open({
      env: { CLAUDE_CODE_DISABLE_CLAUDE_MDS: '0', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '0' },
    });
    assert.equal(env.CLAUDE_CODE_DISABLE_CLAUDE_MDS, '1');
    assert.equal(env.CLAUDE_CODE_DISABLE_AUTO_MEMORY, '1');
  });

  it("holds the text of the shipped brewer file in claude's system prompt", async () => {
    const file = join(FOEDRUM_DEFAULTS, 'brewers', 'barkeeper.md');
    const { prompt } = await session().open();
    assert.ok(existsSync(file), 'defaults/brewers/barkeeper.md is missing');
    const doc = readDoc(readFileSync(file, 'utf8'), BrewerFrontmatter);
    assert.ok(doc.valid, 'barkeeper.md does not read');
    const body = doc.body.trim();
    assert.notEqual(body, '');
    assert.ok(prompt.includes(body), prompt);
  });

  it("takes the prompt from the Brewery's own barkeeper.md in place of the shipped one", async () => {
    const barkeeper = session();
    const shipped = readFileSync(join(FOEDRUM_DEFAULTS, 'brewers', 'barkeeper.md'), 'utf8');
    const frontmatter = /^---\r?\n[\s\S]*?\r?\n---\r?\n/.exec(shipped)?.[0];
    const doc = readDoc(shipped, BrewerFrontmatter);
    assert.ok(frontmatter !== undefined && doc.valid, 'barkeeper.md does not read');
    const own = 'Answer with what this one Brewery calls each thing.';
    mkdirSync(join(barkeeper.brewery, 'brewers'));
    writeFileSync(join(barkeeper.brewery, 'brewers', 'barkeeper.md'), `${frontmatter}${own}\n`);
    const { prompt } = await barkeeper.open();
    assert.ok(prompt.includes(own), prompt);
    assert.ok(!prompt.includes(doc.body.trim()), prompt);
  });

  it('tells the assistant where the checkout of each repository is', async () => {
    const { prompt, checkouts } = await session().open();
    assert.equal(checkouts.length, 2);
    const lines = prompt.split('\n');
    assert.deepEqual(
      checkouts.filter(
        ({ repo, path }) => !lines.some((line) => line.includes(repo) && line.includes(path)),
      ),
      [],
      prompt,
    );
  });

  it('writes the settings file, which may hold the login of the agent, for its owner alone', async () => {
    const barkeeper = session();
    let mode: number | undefined;
    // With no umask, only the mode the file is written with keeps others out.
    const umask = process.umask(0);
    try {
      await barkeeper.open({
        during: ({ args, cwd }) => {
          mode = statSync(resolve(cwd, flagValue(args, '--settings') ?? '')).mode;
        },
      });
    } finally {
      process.umask(umask);
    }
    assert.ok(mode !== undefined, 'claude ran with no settings file');
    // Windows has no file modes.
    if (process.platform !== 'win32') assert.equal(mode & 0o077, 0, (mode & 0o777).toString(8));
  });

  it('says before claude opens that Claude Code may ask whether the folder is trusted and that No ends the session', async () => {
    const barkeeper = session();
    await barkeeper.open();
    const before = barkeeper.events.slice(0, barkeeper.events.indexOf('claude')).join(' ');
    assert.match(before, /trust/i);
    assert.match(before, /\bNo\b/);
    assert.match(before, /\bends? the session\b/i);
  });

  it("never answers the question of trust: claude's own file in the home is left as it was", async () => {
    const barkeeper = session();
    const file = join(barkeeper.home, '.claude.json');
    writeFileSync(file, '{"projects":{}}\n');
    await barkeeper.open();
    assert.equal(readFileSync(file, 'utf8'), '{"projects":{}}\n');
  });

  it('ends with the exit code claude ended with', async () => {
    const barkeeper = session();
    const result = await barkeeper.run({ during: () => 3 });
    assert.equal(barkeeper.starts.length, 1, result.stderr);
    assert.equal(result.exitCode, 3, result.stderr);
  });
});

describe("the Barkeeper session's model and effort", () => {
  const efforts = { small: 'low', moderate: 'low', larger: 'xhigh', full: 'max' };
  const levels = (name: string) => ({
    light: `claude-${name}-light`,
    standard: `claude-${name}-standard`,
    strong: `claude-${name}-strong`,
    extreme: `claude-${name}-extreme`,
  });
  const models = agentsFile({
    team: { models: levels('team'), efforts },
    other: { models: levels('other'), efforts: { ...efforts, moderate: 'max' } },
    thin: { models: { strong: 'claude-thin-strong' }, efforts: { moderate: 'medium' } },
  });

  const chosen = async (fields: Record<string, unknown>) => {
    const { args } = await session(fields, { models }).open();
    return [flagValue(args, '--model'), flagValue(args, '--effort')];
  };

  it('are claude_sub at strong and moderate where foedrum.jsonc names none', async () => {
    assert.deepEqual(await chosen({}), ['opus', 'medium']);
  });

  it("are the Brewery's agent at strong and moderate without a barkeeper key", async () => {
    assert.deepEqual(await chosen({ agent: 'team' }), ['claude-team-strong', 'low']);
  });

  it('take the agent of the barkeeper key, at strong and moderate', async () => {
    assert.deepEqual(await chosen({ agent: 'team', barkeeper: { agent: 'other' } }), [
      'claude-other-strong',
      'max',
    ]);
  });

  it('take the level and effort of the barkeeper key', async () => {
    const barkeeper = { model: 'light', effort: 'larger' };
    assert.deepEqual(await chosen({ agent: 'team', barkeeper }), ['claude-team-light', 'xhigh']);
  });

  for (const [what, barkeeper, named] of [
    ['an agent models.jsonc does not define', { agent: 'nobody' }, /nobody/],
    ['a level the agent has no model for', { agent: 'thin', model: 'light' }, /light/],
    ['an effort the agent has no word for', { agent: 'thin', effort: 'full' }, /full/],
  ] as const) {
    it(`refuses ${what} with one line, and claude does not open`, async () => {
      const made = session({ barkeeper }, { models });
      const result = await made.run();
      assert.notEqual(result.exitCode, 0, result.stdout);
      const lines = [...made.said, ...result.stderr.split('\n')].filter(Boolean);
      assert.equal(lines.length, 1, lines.join('\n'));
      assert.match(lines[0] ?? '', named);
      assert.match(lines[0] ?? '', /models\.jsonc/);
      assert.equal(made.starts.length, 0);
      assert.equal(made.made.length, 0);
    });
  }
});

describe('where the Barkeeper session cannot open', () => {
  for (const [where, options] of [
    ['without a terminal', { tty: false }],
    ['inside a Claude Code session', { env: { CLAUDE_CODE_CHILD_SESSION: '1' } }],
  ] as const) {
    it(`opens nothing ${where} and says the line to run`, async () => {
      const barkeeper = session();
      const result = await barkeeper.run(options);
      assert.notEqual(result.exitCode, 0, result.stdout);
      const text = [...barkeeper.said, result.stderr].join('\n');
      assert.match(text, /\bfoedrum barkeeper\b/);
      assert.match(text, /\bterminal\b/i);
      assert.equal(barkeeper.starts.length, 0);
      assert.equal(barkeeper.made.length, 0);
    });
  }

  for (const argv of [['barkeeper'], ['barkeeper', '--new-window']]) {
    it(`is refused to the Barkeeper itself: foedrum ${argv.join(' ')}`, async () => {
      const barkeeper = session();
      const env = { FOEDRUM_SURFACE: 'barkeeper', DISPLAY: ':0' };
      const result = await barkeeper.run({ argv, env, platform: 'linux' });
      assert.equal(result.exitCode, 1, result.stdout);
      assert.match(result.stderr, /^foedrum barkeeper: the Barkeeper cannot [^\n]+\n$/);
      assert.equal(barkeeper.starts.length, 0);
      assert.equal(barkeeper.launched.length, 0);
      assert.equal(barkeeper.made.length, 0);
    });
  }

  it('leaves foedrum barkeeper --json to the Barkeeper, which reads with it', async () => {
    const barkeeper = session();
    const env = { FOEDRUM_SURFACE: 'barkeeper' };
    const result = await barkeeper.run({ argv: ['barkeeper', '--json'], env });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).waits, []);
  });
});

describe('foedrum barkeeper --new-window, the plugin skill', () => {
  // The plugin's own session: no terminal, inside Claude Code.
  const argv = ['barkeeper', '--new-window', '--via', 'plugin'];
  const inClaude = { CLAUDE_CODE_CHILD_SESSION: '1', CLAUDE_CODE_SESSION_ID: 'ab12' };
  const from = (env: Record<string, string>) => ({
    argv,
    env,
    tty: false,
    platform: 'linux' as const,
  });

  it('opens a new window that runs foedrum barkeeper in the Brewery, outside the Claude Code session', async () => {
    const barkeeper = session();
    const result = await barkeeper.run(from({ ...inClaude, DISPLAY: ':0' }));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(barkeeper.launched.length, 1);
    const [launch] = barkeeper.launched;
    assert.equal(launch?.program, '/made-up/bin/setsid');
    assert.ok(launch?.args.includes('/made-up/bin/x-terminal-emulator'), launch?.args.join(' '));
    assert.equal(launch?.args.at(-1), 'barkeeper');
    assert.equal(resolve(launch?.cwd ?? ''), resolve(barkeeper.brewery));
    const env = launch?.env as Record<string, string>;
    assert.equal(env.DISPLAY, ':0');
    assert.equal(env.CLAUDE_CODE_CHILD_SESSION, undefined);
    assert.equal(env.CLAUDE_CODE_SESSION_ID, undefined);
    assert.equal(barkeeper.starts.length, 0);
  });

  it('says the line to run and exits 5 where no window can open', async () => {
    const barkeeper = session();
    const result = await barkeeper.run(from(inClaude));
    assert.equal(result.exitCode, 5, result.stdout);
    assert.match(result.stderr, /\bfoedrum barkeeper\b/);
    assert.match(result.stderr, /\bterminal\b/i);
    assert.equal(barkeeper.launched.length, 0);
  });
});
