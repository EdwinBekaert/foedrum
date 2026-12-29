// `foedrum init` through a fake terminal, an in-memory clone, a fake GitHub and a fake
// doctor: the questions and their defaults, the files it writes, each passing its schema, a Node
// repository's checks from package.json, an existing file kept unless the user says yes, a second
// run that changes nothing, and doctor's report at the end.

import assert from 'node:assert/strict';
import { posix } from 'node:path';
import { describe, it } from 'node:test';
import type { AgentInstall } from '../../src/brewers/agent.ts';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';
import { type InitAnswers, type InitPorts, runInit } from '../../src/cli/init.ts';
import type { CliResult } from '../../src/cli/run.ts';
import type { RepositoryFacts } from '../../src/github/repository-facts.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import { BreweryClaudeSettings } from '../../src/schemas/brewery-settings.ts';
import { Repo } from '../../src/schemas/events.ts';
import { RepositoryAlias } from '../../src/schemas/ids.ts';
import { ModelsConfig } from '../../src/schemas/models.ts';
import { withinCeiling } from '../../src/schemas/primitives.ts';
import { readJsonc } from '../../src/schemas/read.ts';

const node = (scripts: Record<string, string>): string => JSON.stringify({ name: 'web', scripts });

/** The flags init puts after a script's `node --test`: a JUnit report and LCOV coverage. */
const NODE_REPORTS =
  '--experimental-test-coverage --test-reporter=spec --test-reporter-destination=stdout --test-reporter=junit --test-reporter-destination=junit.xml --test-reporter=lcov --test-reporter-destination=lcov.info';

/** acme/web is a Node repository on trunk; acme/api has no package.json. */
const GITHUB: Readonly<Record<string, RepositoryFacts>> = {
  'acme/web': {
    base: 'trunk',
    packageJson: node({ build: 'tsc -b', lint: 'biome check', test: 'node --test' }),
    lockfile: true,
  },
  'acme/api': { base: 'main', packageJson: undefined, lockfile: false },
  'other/web': { base: 'main', packageJson: node({}), lockfile: false },
  // A byte order mark, as Windows editors write one; npm reads the file.
  'bom/web': {
    base: 'main',
    packageJson: `${String.fromCodePoint(0xfeff)}${node({ test: 'node --test' })}`,
    lockfile: false,
  },
  // GitHub sends a file over 1 MB without its content.
  'big/web': { base: 'main', packageJson: '', lockfile: true },
  'acme/vite': { base: 'main', packageJson: node({ test: 'vitest run' }), lockfile: true },
  'acme/jest': { base: 'main', packageJson: node({ test: 'jest' }), lockfile: true },
  // A TypeScript package that builds before it tests, through npm's pretest.
  'acme/tsc': {
    base: 'main',
    packageJson: node({ pretest: 'tsc -p .', test: 'node --test dist/' }),
    lockfile: true,
  },
};

/**
 * The files of a run, by their path from the working folder. By default they are what the Brewery's
 * repository on GitHub holds: the working folder starts empty outside any repository, and init,
 * answered `--create y --folder . --existing y`, clones them into it. With `git: false` it is an
 * empty folder outside any repository, answered `--create y --folder foedrum-brewery`. With
 * `repositories`, the files are in the working folder and those folders are repositories' tops.
 */
interface Clone {
  files: Map<string, string>;
  git?: boolean;
  repositories?: readonly string[];
  /** Empty folders there are besides the working folder and the folders around it. */
  folders?: readonly string[];
}

interface Run {
  result: CliResult;
  questions: string[];
  lines: string[];
  written: string[];
  read: string[];
  /** What init did on GitHub, with git and doctor, and each file it wrote, in order. */
  events: string[];
  /** Each git call: the folder from the working directory, and its arguments. */
  git: { folder: string; args: readonly string[] }[];
}

interface Options {
  doctor?: { ok: boolean; report: string };
  /** The repositories GitHub has; default none. */
  repositories?: readonly string[];
  /** The target repositories without the intake label; default none. */
  unlabelled?: readonly string[];
  /** Creating a label fails with this. */
  labelFails?: string;
  /** Reading whether a target repository has the label fails with this. */
  labelReadFails?: string;
  /** Creating the Brewery's repository fails with this. */
  createFails?: string;
  /** What `git status` prints; default nothing to commit. */
  status?: string;
  /** What `git log` prints of the commits no remote has; default none. */
  unpushed?: string;
  /** git calls that fail, by their command, with what git says. */
  gitFails?: Readonly<Record<string, string>>;
  /** The exit code of a git call that fails, by its command; default 1. */
  gitCodes?: Readonly<Record<string, number>>;
  /** A writable folder on the PATH inside the home, for the foedrum command; default none. */
  shimFolder?: string;
  /** The files on the machine the foedrum command goes on, by path; default none. */
  shimFiles?: Readonly<Record<string, string>>;
  /** The entry point of the Foedrum that runs; default a checkout's main.ts. */
  shimEntry?: string;
  /** The answers given as options, over the Clone's own; default none. */
  given?: InitAnswers;
  /** Whether the Clone's options for the questions of where the Brewery goes are given; default yes. */
  placed?: boolean;
  /** The platform init runs on; default Linux. */
  platform?: NodeJS.Platform;
  /** What `git remote get-url origin` prints, by the folder git runs in; default nothing. */
  origins?: Readonly<Record<string, string>>;
}

/** Where git's top is from a folder, all from one made-up working folder. */
const ROOT = '/work/here';
/** A full path, such as a drive's root, is in no repository of the working folder's. */
const within = (top: string, folder: string): boolean =>
  !/^(?:[A-Za-z]:)?\//.test(folder) &&
  !posix.relative(posix.join(ROOT, top), posix.join(ROOT, folder)).startsWith('..');

/** Runs init with `answers` in order; an answer past the last is the end of standard input. */
const init = async (
  answers: readonly string[],
  clone: Clone = { files: new Map() },
  options: Options = {},
): Promise<Run> => {
  const queue = [...answers];
  // Whether the files are what the Brewery's repository on GitHub holds.
  const onGitHub = clone.git !== false && clone.repositories === undefined;
  const remote = new Map(onGitHub ? clone.files : []);
  if (onGitHub) clone.files.clear();
  const tops = [...(clone.repositories ?? [])];
  const placed: InitAnswers =
    options.placed === false || clone.repositories !== undefined
      ? {}
      : onGitHub
        ? { create: 'y', folder: '.', existing: 'y' }
        : { create: 'y', folder: 'foedrum-brewery' };
  const paths = () => [...clone.files.keys()];
  const run: Omit<Run, 'result'> = {
    questions: [],
    lines: [],
    written: [],
    read: [],
    events: [],
    git: [],
  };
  const ports: InitPorts = {
    ask: async (question) => {
      run.questions.push(question);
      return queue.shift();
    },
    say: (line) => {
      run.lines.push(line);
    },
    files: {
      exists: (path) =>
        path === '' ||
        /^\.\.(?:\/\.\.)*$/.test(path) ||
        path === '/' ||
        tops.includes(path) ||
        (clone.folders ?? []).includes(path) ||
        paths().some((file) => file === path || file.startsWith(`${path}/`)),
      entries: (path) => {
        if ((clone.folders ?? []).includes(path)) return [];
        if (clone.files.has(path)) return undefined;
        const under = paths().flatMap((file) =>
          path === '' ? [file] : file.startsWith(`${path}/`) ? [file.slice(path.length + 1)] : [],
        );
        const names = [...new Set(under.map((file) => file.split('/')[0] ?? ''))];
        const own = names.filter((name) => name !== '..');
        return own.length > 0 || path === '' || tops.includes(path) ? own : undefined;
      },
      read: (path) => clone.files.get(path),
      write: (path, text) => {
        run.written.push(path);
        run.events.push(`write ${path}`);
        clone.files.set(path, text);
      },
    },
    login: async () => 'octocat',
    repository: async (repo) => {
      run.read.push(repo);
      const facts = GITHUB[repo];
      if (facts === undefined) throw new Error(`GitHub answered 404 to the repository ${repo}`);
      return facts;
    },
    github: {
      exists: async (repo) => {
        run.events.push(`exists ${repo}`);
        return onGitHub || (options.repositories ?? []).includes(repo);
      },
      create: async (repo, login, isPrivate) => {
        run.events.push(`create ${repo} ${login} ${isPrivate ? 'private' : 'public'}`);
        if (options.createFails !== undefined) throw new Error(options.createFails);
      },
      hasLabel: async (repo, label) => {
        run.events.push(`has ${repo} ${label}`);
        if (options.labelReadFails !== undefined) throw new Error(options.labelReadFails);
        return !(options.unlabelled ?? []).includes(repo);
      },
      createLabel: async (repo, label, description) => {
        run.events.push(`label ${repo} ${label} ${description}`);
        if (options.labelFails !== undefined) throw new Error(options.labelFails);
      },
    },
    git: async (folder, args) => {
      // Where a folder is, read by every run, is kept apart from the git calls tests list.
      if (args[0] === 'rev-parse' && args[1] === '--show-cdup') {
        const fails = options.gitFails?.['--show-cdup'];
        if (fails !== undefined) return { code: 128, stdout: '', stderr: `${fails}\n` };
        // git cannot start in a folder that is not there, as the process runner says.
        if (!ports.files.exists(folder)) {
          return { code: 1, stdout: '', stderr: `spawn git ENOENT: no folder ${folder}\n` };
        }
        const depth = (top: string) => posix.join(ROOT, top).length;
        const top = tops
          .filter((each) => within(each, folder))
          .sort((a, b) => depth(b) - depth(a))[0];
        if (top === undefined) {
          const stderr = 'fatal: not a git repository (or any of the parent directories): .git\n';
          return { code: 128, stdout: '', stderr };
        }
        const up = posix.relative(posix.join(ROOT, folder), posix.join(ROOT, top));
        return { code: 0, stdout: up === '' ? '\n' : `${up}/\n`, stderr: '' };
      }
      run.git.push({ folder, args });
      run.events.push(`git ${args[0]}`);
      const fails = options.gitFails?.[args[0] ?? ''];
      if (fails !== undefined) {
        return { code: options.gitCodes?.[args[0] ?? ''] ?? 1, stdout: '', stderr: `${fails}\n` };
      }
      if (args[0] === 'clone') {
        // The clone holds what GitHub's repository holds.
        const into = args[3] === '.' ? '' : (args[3] ?? '');
        for (const [path, text] of remote)
          clone.files.set(into === '' ? path : `${into}/${path}`, text);
        tops.push(into);
      }
      const printed: Readonly<Record<string, string | undefined>> = {
        status: options.status,
        log: options.unpushed,
        // origin as configured; `remote get-url` gives it as a git with url.insteadOf rewrites it.
        config: options.origins?.[folder],
        remote: options.origins?.[folder] === undefined ? undefined : 'git@github.com:acme/b.git\n',
      };
      return { code: 0, stdout: printed[args[0] ?? ''] ?? '', stderr: '' };
    },
    doctor: async (folder) => {
      run.events.push(`doctor ${folder}`);
      return options.doctor ?? { ok: true, report: 'Doctor: ready\n' };
    },
    // The foedrum command on a made-up Linux machine.
    shim: {
      platform: options.platform ?? 'linux',
      env: { PATH: options.shimFolder ?? '/usr/bin' },
      home: '/home/ada',
      entry: options.shimEntry ?? '/home/ada/code/foedrum/src/cli/main.ts',
      writable: (folder) => folder === options.shimFolder,
      read: (path) => options.shimFiles?.[path],
      write: (path) => {
        run.events.push(`shim ${path}`);
      },
      resolve: () => undefined,
    },
  };
  const result = await runInit(ports, { ...placed, ...options.given });
  return { result, ...run };
};

/** A Brewery's foedrum.jsonc that the default answers leave as it is. */
const UP_TO_DATE = JSON.stringify({
  brewery: 'octocat/foedrum-brewery',
  users: ['octocat'],
  concurrency: 1,
  repositories: {},
});

/** A Brewery's repository on GitHub with `files` besides its up-to-date foedrum.jsonc. */
const brewery = (files: Readonly<Record<string, string>>): Clone => ({
  files: new Map([['foedrum.jsonc', UP_TO_DATE], ...Object.entries(files)]),
});

const parsed = <T>(clone: Clone, path: string, schema: Parameters<typeof readJsonc<T>>[1]): T => {
  const text = clone.files.get(path) ?? assert.fail(`${path} was not written`);
  const read = readJsonc(text, schema);
  assert.ok(read.valid, read.valid ? '' : `${path}: ${read.reason}`);
  return read.value;
};

describe('foedrum init (ADR 0199)', () => {
  it("asks the Brewery's name, then the targets, with the login's default", async () => {
    const { questions } = await init(['', '']);
    assert.deepStrictEqual(questions, [
      'Brewery repository (owner/name) [octocat/foedrum-brewery]: ',
      'Target repositories (owner/name, separated by spaces): ',
    ]);
  });

  it('writes the four files, each passing its schema, with the defaults for a Node target', async () => {
    const clone: Clone = { files: new Map() };
    const { result, written, questions } = await init(['', 'acme/web', '', ''], clone);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepStrictEqual(written.toSorted(), [
      '.claude/settings.json',
      '.gitignore',
      'foedrum.jsonc',
      'models.jsonc',
    ]);
    assert.equal(questions[2], 'Alias of acme/web [web]: ');
    const config = parsed(clone, 'foedrum.jsonc', BreweryConfig);
    assert.equal(config.brewery, 'octocat/foedrum-brewery');
    assert.deepStrictEqual(config.users, ['octocat']);
    assert.equal(config.concurrency, 1);
    const web = config.repositories['acme/web'] ?? assert.fail('no acme/web');
    assert.equal(web.alias, 'web');
    assert.deepStrictEqual(web.intake, { labels: ['foedrum:brew'] });
    assert.equal(web.source, 'managed');
    assert.equal(web.base, 'trunk');
    assert.deepStrictEqual(web.setup, { command: 'npm ci', timeout: '10m' });
    // The agent every Brewery runs on by default, with no level or effort of its own.
    assert.deepStrictEqual(parsed(clone, 'models.jsonc', ModelsConfig), {
      claude_sub: { kind: 'claude', models: {}, efforts: {}, tasted: [] },
    });
    assert.deepStrictEqual(parsed(clone, '.claude/settings.json', BreweryClaudeSettings), {
      enabledPlugins: { 'foedrum@foedrum': true },
    });
    assert.deepStrictEqual(clone.files.get('.gitignore'), '.foedrum/\n');
  });

  it('init writes the repitch entry and the rack entry after it', async () => {
    const clone: Clone = { files: new Map() };
    await init(['', 'acme/web', '', ''], clone);
    const config = parsed(clone, 'foedrum.jsonc', BreweryConfig) as { schedules?: unknown };
    assert.deepStrictEqual(config.schedules, [
      { recipe: 'repitch', every: '28d' },
      { recipe: 'rack', every: '28d', after: 'repitch' },
    ]);
  });

  it('keeps the schedules of a foedrum.jsonc it does not ask about (#1893)', async () => {
    const schedules = [{ recipe: 'stocktake', every: '7d', on: 'mon', at: '09:00' }];
    const was = { brewery: 'acme/brewery', users: ['octocat'], schedules, repositories: {} };
    const clone: Clone = { files: new Map([['foedrum.jsonc', JSON.stringify(was)]]) };
    await init(['', 'acme/api', '', '', '', '', '', '', 'y'], clone);
    const config = parsed(clone, 'foedrum.jsonc', BreweryConfig) as {
      schedules?: unknown;
      repositories: Record<string, unknown>;
    };
    assert.ok(config.repositories['acme/api'] !== undefined);
    assert.deepStrictEqual(config.schedules, schedules);
  });

  it("reads a Node repository's checks from its package.json scripts, as tools within the ceiling", async () => {
    const clone: Clone = { files: new Map() };
    const { questions } = await init(['', 'acme/web', '', ''], clone);
    // The checks it read are proposed, and confirmed with one answer.
    assert.deepStrictEqual(questions.slice(3), ['Use these for acme/web? [Y/n]: ']);
    const config = parsed(clone, 'foedrum.jsonc', BreweryConfig);
    const web = config.repositories['acme/web'] ?? assert.fail('no acme/web');
    assert.deepStrictEqual(web.checks, {
      build: 'npm run build',
      typecheck: null,
      lint: 'npm run lint',
      format: null,
      test: `node --test ${NODE_REPORTS}`,
    });
    // The shapes the default Cellarman runs: lint with --write on a path, one test file.
    const rules = [
      'run(npm run build)',
      'run(npm run lint)',
      'run(npm run lint -- --write *)',
      'run(npm run test)',
      'run(node --test *)',
    ];
    assert.deepStrictEqual(web.tools, rules);
    assert.deepStrictEqual(config.permissionCeiling, rules);
    for (const rule of rules) {
      assert.ok(withinCeiling(rule, ['run(npm run *)', 'run(node --test *)']), rule);
    }
  });

  it('shows what it read of a Node repository before asking to use it', async () => {
    const { lines } = await init(['', 'acme/web', '', ''], { files: new Map() });
    const at = lines.indexOf('Read acme/web: base trunk, checks from package.json');
    assert.deepStrictEqual(lines.slice(at + 1, at + 8), [
      '  build: npm run build',
      '  typecheck: none',
      '  lint: npm run lint',
      '  format: none',
      `  test: node --test ${NODE_REPORTS}`,
      '  setup: npm ci',
      '  tools: run(npm run build), run(npm run lint), run(npm run lint -- --write *), run(npm run test), run(node --test *)',
    ]);
  });

  it('asks for each check, with no tools or setup, when the user does not use what it read', async () => {
    const clone: Clone = { files: new Map() };
    const { questions } = await init(
      ['', 'acme/web', '', 'n', 'make', '', '', '', 'make test'],
      clone,
    );
    assert.equal(questions[4], 'build check of acme/web (a command, empty for none): ');
    const config = parsed(clone, 'foedrum.jsonc', BreweryConfig);
    const web = config.repositories['acme/web'] ?? assert.fail('no acme/web');
    assert.deepStrictEqual(web.checks, {
      build: 'make',
      typecheck: null,
      lint: null,
      format: null,
      test: 'make test',
    });
    assert.equal(web.setup, undefined);
    assert.deepStrictEqual(web.tools, []);
    assert.deepStrictEqual(config.permissionCeiling, []);
  });

  it('reads a package.json that starts with a byte order mark', async () => {
    const clone: Clone = { files: new Map() };
    const { lines } = await init(['', 'bom/web', '', ''], clone);
    assert.ok(
      lines.includes('Read bom/web: base main, checks from package.json'),
      lines.join('\n'),
    );
    const config = parsed(clone, 'foedrum.jsonc', BreweryConfig);
    assert.equal(config.repositories['bom/web']?.checks.test, `node --test ${NODE_REPORTS}`);
  });

  it('says a package.json it could not read is there, and asks for the checks', async () => {
    const clone: Clone = { files: new Map() };
    const { lines, questions } = await init(['', 'big/web', '', '', '', '', '', ''], clone);
    assert.ok(
      lines.includes('Read big/web: base main, a package.json it could not read'),
      lines.join('\n'),
    );
    assert.equal(questions[3], 'build check of big/web (a command, empty for none): ');
  });

  it('adds the line to a .gitignore with the line ending it has', async () => {
    for (const [was, now] of [
      ['node_modules/\r\n', 'node_modules/\r\n.foedrum/\r\n'],
      ['node_modules/\r\ndist/', 'node_modules/\r\ndist/\r\n.foedrum/\r\n'],
    ] as const) {
      const clone = brewery({ '.gitignore': was });
      await init(['', '', 'y'], clone);
      assert.equal(clone.files.get('.gitignore'), now, JSON.stringify(was));
    }
  });

  it('asks for each check of a repository without a package.json, empty for none', async () => {
    const clone: Clone = { files: new Map() };
    const { questions } = await init(
      ['', 'acme/api', '', 'make', '', 'make lint', '', 'make test'],
      clone,
    );
    assert.deepStrictEqual(questions.slice(2), [
      'Alias of acme/api [api]: ',
      'build check of acme/api (a command, empty for none): ',
      'typecheck check of acme/api (a command, empty for none): ',
      'lint check of acme/api (a command, empty for none): ',
      'format check of acme/api (a command, empty for none): ',
      'test check of acme/api (a command, empty for none): ',
    ]);
    const config = parsed(clone, 'foedrum.jsonc', BreweryConfig);
    const api = config.repositories['acme/api'] ?? assert.fail('no acme/api');
    assert.deepStrictEqual(api.checks, {
      build: 'make',
      typecheck: null,
      lint: 'make lint',
      format: null,
      test: 'make test',
    });
    assert.equal(api.setup, undefined);
    assert.deepStrictEqual(api.tools, []);
  });

  it("asks again, with the schema's message, for an answer that does not pass", async () => {
    const clone: Clone = { files: new Map() };
    const { questions, lines } = await init(
      ['not a repo', 'acme/brewery', 'acme/web', 'Web!', '', ''],
      clone,
    );
    assert.equal(questions[0], questions[1]);
    assert.equal(questions[3], questions[4]);
    const messageOf = (result: { error?: { issues: { message: string }[] } }) =>
      `  ${result.error?.issues[0]?.message}`;
    for (const message of [
      messageOf(Repo.safeParse('not a repo')),
      messageOf(RepositoryAlias.safeParse('Web!')),
    ]) {
      assert.ok(lines.includes(message), `${message} in ${lines.join('\n')}`);
    }
    assert.equal(parsed(clone, 'foedrum.jsonc', BreweryConfig).brewery, 'acme/brewery');
  });

  it('keeps an existing file unless the user says yes, after listing what would change', async () => {
    const kept: Clone = brewery({ '.gitignore': 'node_modules/\n' });
    const no = await init(['', '', 'n'], kept);
    assert.ok(no.questions.includes('Change .gitignore? [y/N]: '), no.questions.join('\n'));
    assert.ok(no.lines.includes('.gitignore would change:'), no.lines.join('\n'));
    assert.ok(no.lines.includes('  + .foedrum/'), no.lines.join('\n'));
    assert.ok(!no.written.includes('.gitignore'));
    assert.equal(kept.files.get('.gitignore'), 'node_modules/\n');

    const changed: Clone = brewery({ '.gitignore': 'node_modules/\n' });
    const yes = await init(['', '', 'y'], changed);
    assert.ok(yes.written.includes('.gitignore'));
    assert.equal(changed.files.get('.gitignore'), 'node_modules/\n.foedrum/\n');
  });

  it("merges the plugin into the settings there, keeping Claude Code's other keys", async () => {
    const settings = JSON.stringify({ model: 'opus', enabledPlugins: { other: true } });
    const clone = brewery({ '.claude/settings.json': settings });
    const { lines } = await init(['', '', 'y'], clone);
    assert.ok(lines.includes('  enabledPlugins.foedrum@foedrum (added)'), lines.join('\n'));
    assert.deepStrictEqual(parsed(clone, '.claude/settings.json', BreweryClaudeSettings), {
      model: 'opus',
      enabledPlugins: { other: true, 'foedrum@foedrum': true },
    });
  });

  it("takes the commands it prints and the settings it writes from claude's object", async (t) => {
    const object = claudeAgent as { install?: AgentInstall | undefined };
    const before = object.install;
    object.install = {
      ...before,
      commands: ['set-up-the-other-way'],
      settings: (was) => ({ ...was, fromTheObject: true }),
    };
    t.after(() => {
      object.install = before;
    });
    const clone = brewery({ '.claude/settings.json': JSON.stringify({ model: 'opus' }) });
    const { lines } = await init(['', '', 'y'], clone);
    assert.ok(
      lines.some((line) => line.includes('set-up-the-other-way')),
      lines.join('\n'),
    );
    assert.deepStrictEqual(JSON.parse(clone.files.get('.claude/settings.json') ?? ''), {
      model: 'opus',
      fromTheObject: true,
    });
  });

  it('changes nothing on a second run with the same answers, and asks nothing about the files', async () => {
    const clone: Clone = { files: new Map() };
    await init(['', 'acme/web', '', ''], clone);
    const before = new Map(clone.files);
    const again = await init(['', ''], clone);
    // The defaults are the first run's: the Brewery and its targets.
    assert.deepStrictEqual(again.questions, [
      'Brewery repository (owner/name) [octocat/foedrum-brewery]: ',
      'Target repositories (owner/name, separated by spaces) [acme/web]: ',
    ]);
    assert.deepStrictEqual(again.written, []);
    assert.deepStrictEqual(again.read, []);
    assert.deepStrictEqual(clone.files, before);
    for (const file of ['foedrum.jsonc', '.gitignore', '.claude/settings.json']) {
      assert.ok(again.lines.includes(`${file} is up to date`), again.lines.join('\n'));
    }
    // init writes no key of models.jsonc, so it keeps the one there, whatever it holds.
    assert.ok(again.lines.includes('models.jsonc is kept as it is'), again.lines.join('\n'));
    assert.ok(again.lines.includes('Written: none'), again.lines.join('\n'));
  });

  it('lists what another answer would change on a second run, and writes nothing unasked', async () => {
    const clone: Clone = { files: new Map() };
    await init(['', 'acme/web', '', ''], clone);
    const before = clone.files.get('foedrum.jsonc');
    const again = await init(['', 'acme/web acme/api', '', '', '', '', '', '', 'n'], clone);
    assert.ok(again.lines.includes('foedrum.jsonc would change:'), again.lines.join('\n'));
    assert.ok(again.lines.includes('  repositories.acme/api (added)'), again.lines.join('\n'));
    assert.ok(
      again.questions.includes('Change foedrum.jsonc (its comments are not kept)? [y/N]: '),
      again.questions.join('\n'),
    );
    assert.deepStrictEqual(again.written, []);
    assert.equal(clone.files.get('foedrum.jsonc'), before);
  });

  it('refuses a foedrum.jsonc that does not pass its schema, before any question', async () => {
    const clone: Clone = {
      files: new Map([['foedrum.jsonc', '{ "colour": "amber" }']]),
      repositories: [''],
    };
    const { result, questions, written } = await init([], clone);
    assert.equal(result.exitCode, 1);
    assert.match(
      result.stderr,
      /^foedrum init: the foedrum\.jsonc here does not pass its schema: /,
    );
    assert.deepStrictEqual(questions, []);
    assert.deepStrictEqual(written, []);
  });

  it('refuses with the whole reason on one line, joined by one space: regression test', async () => {
    const broken = JSON.stringify({ repositories: {}, openOrders: 0 });
    const { result } = await init([], {
      files: new Map([['foedrum.jsonc', broken]]),
      repositories: [''],
    });
    assert.equal(
      result.stderr,
      'foedrum init: the foedrum.jsonc here does not pass its schema: ✖ Too small: expected number to be >=1 → at openOrders\n',
    );
  });

  it('lets a new repository take the alias of one it no longer lists', async () => {
    const clone: Clone = { files: new Map() };
    await init(['', 'acme/web', '', ''], clone);
    const again = await init(['', 'other/web', '', '', 'y'], clone);
    assert.ok(again.questions.includes('Alias of other/web [web]: '), again.questions.join('\n'));
    const config = parsed(clone, 'foedrum.jsonc', BreweryConfig);
    assert.deepStrictEqual(Object.keys(config.repositories), ['other/web']);
    assert.ok(again.lines.includes('  repositories.acme/web (removed)'), again.lines.join('\n'));
  });

  it('lists a changed value by its path', async () => {
    const clone: Clone = { files: new Map() };
    await init(['', ''], clone);
    const again = await init(['acme/brewery', '', 'n'], clone);
    assert.ok(again.lines.includes('  brewery'), again.lines.join('\n'));
  });

  it('keeps the keys of a foedrum.jsonc it does not ask about', async () => {
    const was = {
      brewery: 'acme/brewery',
      users: ['octocat', 'hubot'],
      pollEvery: '5m',
      permissionCeiling: ['run(make *)'],
      repositories: {},
    };
    const clone: Clone = { files: new Map([['foedrum.jsonc', JSON.stringify(was)]]) };
    await init(['', 'acme/api', '', '', '', '', '', '', 'y'], clone);
    const config = parsed(clone, 'foedrum.jsonc', BreweryConfig);
    assert.deepStrictEqual(config.users, ['octocat', 'hubot']);
    assert.equal(config.pollEvery, '5m');
    assert.deepStrictEqual(config.permissionCeiling, ['run(make *)']);
    assert.ok(config.repositories['acme/api'] !== undefined);
  });

  it("runs doctor at the end, shows its report, ends with its exit code and the plugin's commands", async () => {
    const report = 'Doctor: claude is missing\n';
    const { result, lines } = await init(
      ['', ''],
      { files: new Map() },
      {
        doctor: { ok: false, report },
      },
    );
    assert.equal(result.exitCode, 1);
    const shown = lines.join('\n');
    assert.ok(shown.includes(report.trimEnd()), shown);
    // What was written comes before doctor's report, so a failing doctor never reads as nothing.
    const written = lines.indexOf(
      'Written: foedrum.jsonc, models.jsonc, .gitignore, .claude/settings.json',
    );
    assert.ok(written >= 0 && written < lines.indexOf(report.trimEnd()), shown);
    const at = lines.indexOf('claude plugin marketplace add EdwinBekaert/foedrum');
    assert.ok(at > 0, shown);
    assert.equal(lines[at + 1], 'claude plugin install foedrum@foedrum --scope project');
  });

  it('finds .foedrum ignored in each form git reads, but not in a near miss', async () => {
    for (const was of [
      '.foedrum\n',
      '/.foedrum\n',
      '.foedrum/\n',
      '/.foedrum/\n',
      'x\r\n.foedrum/\r\n',
    ]) {
      const clone = brewery({ '.gitignore': was });
      const { lines, written } = await init(['', ''], clone);
      assert.ok(lines.includes('.gitignore is up to date'), JSON.stringify(was));
      assert.ok(!written.includes('.gitignore'), JSON.stringify(was));
    }
    const near = brewery({ '.gitignore': '.foedrumx\n' });
    const { lines } = await init(['', '', 'y'], near);
    assert.ok(lines.includes('.gitignore would change:'), lines.join('\n'));
    assert.equal(near.files.get('.gitignore'), '.foedrumx\n.foedrum/\n');
  });

  it('ends a last line without a line break before adding its own', async () => {
    const clone = brewery({ '.gitignore': 'node_modules/' });
    await init(['', '', 'y'], clone);
    assert.equal(clone.files.get('.gitignore'), 'node_modules/\n.foedrum/\n');
  });

  it('stops with one line when standard input ends at a file question, writing no file after it', async () => {
    const clone: Clone = brewery({ '.gitignore': 'node_modules/\n' });
    const { result, written } = await init(['', ''], clone);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /^foedrum init: no answer to "Change \.gitignore\?"/);
    assert.deepStrictEqual(written, ['models.jsonc']);
  });

  it('asks the targets again for a repository named twice, or one GitHub cannot find', async () => {
    const { lines, questions } = await init(['', 'acme/api ACME/api', 'gone/repo', ''], {
      files: new Map(),
    });
    assert.equal(questions[1], questions[2]);
    assert.equal(questions[2], questions[3]);
    assert.ok(lines.includes('  A repository is named twice'), lines.join('\n'));
    assert.ok(
      lines.includes('  GitHub answered 404 to the repository gone/repo'),
      lines.join('\n'),
    );
  });

  it('refuses the alias of a repository it keeps for a new one, and writes no setup without a lockfile', async () => {
    const clone: Clone = { files: new Map() };
    await init(['', 'acme/web', '', ''], clone);
    const again = await init(['', 'acme/web other/web', 'web', 'site', '', 'y'], clone);
    assert.ok(again.questions.includes('Alias of other/web: '), again.questions.join('\n'));
    assert.ok(again.lines.includes('  The alias web is taken'), again.lines.join('\n'));
    const config = parsed(clone, 'foedrum.jsonc', BreweryConfig);
    assert.equal(config.repositories['other/web']?.alias, 'site');
    assert.equal(config.repositories['other/web']?.setup, undefined);
  });

  it('names a settings file that does not read, and asks before replacing it', async () => {
    const clone = brewery({ '.claude/settings.json': '{ not json' });
    const { lines, questions } = await init(['', '', 'n'], clone);
    const at = lines.indexOf('.claude/settings.json would change:');
    assert.ok(at >= 0, lines.join('\n'));
    assert.match(lines[at + 1] ?? '', /^ {2}all of it: /);
    assert.ok(questions.includes('Change .claude/settings.json? [y/N]: '), questions.join('\n'));
    assert.equal(clone.files.get('.claude/settings.json'), '{ not json');
  });

  it('stops with one line, writing nothing, when standard input ends before the answers', async () => {
    const clone: Clone = { files: new Map() };
    const { result, written } = await init([''], clone);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /^foedrum init: no answer to /);
    assert.deepStrictEqual(written, []);
  });
});

const LABEL_DESCRIPTION = 'Foedrum brews an issue with this label into a pull request';
const USERS_LABEL_LINE =
  "An issue is brewed once someone in foedrum.jsonc's users adds foedrum:brew to it, whoever opened it; a team adds its colleagues to users";
const FILES = ['foedrum.jsonc', 'models.jsonc', '.gitignore', '.claude/settings.json'];
/** What `git status --porcelain -z` prints for the four files, new. */
const ALL_NEW = `${FILES.map((file) => `?? ${file}`).join('\0')}\0`;
const outside = (): Clone => ({ files: new Map(), git: false });

describe('foedrum init outside a clone, the labels and the push (ADR 0207)', () => {
  it('creates a private repository with the default name after the questions, clones it and writes the files there', async () => {
    const clone = outside();
    const { result, questions, events, git, lines } = await init(['', '', ''], clone);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepStrictEqual(questions, [
      'Brewery repository (owner/name) [octocat/foedrum-brewery]: ',
      'Private or public [private]: ',
      'Target repositories (owner/name, separated by spaces): ',
    ]);
    assert.deepStrictEqual(events.slice(0, 3), [
      'exists octocat/foedrum-brewery',
      'create octocat/foedrum-brewery octocat private',
      'git clone',
    ]);
    assert.deepStrictEqual(git[0], {
      folder: '',
      args: ['clone', '--', 'https://github.com/octocat/foedrum-brewery.git', 'foedrum-brewery'],
    });
    // The files go into the clone, and doctor runs there.
    for (const file of FILES) assert.ok(clone.files.has(`foedrum-brewery/${file}`), file);
    assert.ok(events.includes('doctor foedrum-brewery'), events.join('\n'));
    assert.ok(lines.includes('The Brewery is in the folder foedrum-brewery'), lines.join('\n'));
    const config = parsed(clone, 'foedrum-brewery/foedrum.jsonc', BreweryConfig);
    assert.equal(config.brewery, 'octocat/foedrum-brewery');
  });

  it('creates a public repository when asked, after asking again for an answer that is neither', async () => {
    const { events, lines } = await init(['', 'secret', 'public', ''], outside());
    assert.ok(lines.includes('  Answer private or public'), lines.join('\n'));
    assert.ok(events.includes('create octocat/foedrum-brewery octocat public'), events.join('\n'));
  });

  it('creates the repository of an organization, and clones it into a folder of its name', async () => {
    const clone = outside();
    const { events, git } = await init(['acme/brewery', '', ''], clone, {
      given: { folder: 'brewery' },
    });
    assert.ok(events.includes('create acme/brewery octocat private'), events.join('\n'));
    assert.deepStrictEqual(git[0]?.args, [
      'clone',
      '--',
      'https://github.com/acme/brewery.git',
      'brewery',
    ]);
    assert.ok(clone.files.has('brewery/foedrum.jsonc'));
  });

  it("refuses a folder of the repository's name that is there, before creating anything", async () => {
    const clone: Clone = { files: new Map([['foedrum-brewery/notes.txt', 'x']]), git: false };
    const { result, events } = await init(['', '', ''], clone);
    assert.equal(result.exitCode, 2);
    assert.match(
      result.stderr,
      /^foedrum init: --folder foedrum-brewery: The folder foedrum-brewery holds files/,
    );
    assert.ok(!events.some((event) => event.startsWith('create')), events.join('\n'));
  });

  it('creates nothing when standard input ends before the last question', async () => {
    const { result, events } = await init(['', ''], outside());
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /^foedrum init: no answer to "Target repositories/);
    assert.ok(!events.some((event) => /^(create|git)/.test(event)), events.join('\n'));
  });

  it("stops with git's line when the clone fails, writing nothing", async () => {
    const { result, written } = await init(['', '', ''], outside(), {
      gitFails: { clone: 'fatal: repository not found' },
    });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /git clone failed: fatal: repository not found/);
    assert.deepStrictEqual(written, []);
  });

  it('creates and clones nothing inside a clone, also for a name GitHub has, and asks nothing to push when nothing changed', async () => {
    const clone: Clone = { files: new Map([['foedrum.jsonc', UP_TO_DATE]]), repositories: [''] };
    const { result, questions, events, lines } = await init([''], clone, {
      repositories: ['octocat/foedrum-brewery'],
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(!questions.some((question) => question.startsWith('Private')), questions.join('\n'));
    assert.ok(!events.some((event) => /^(exists|create|git clone)/.test(event)), events.join('\n'));
    assert.ok(events.includes('doctor '), events.join('\n'));
    assert.ok(lines.includes('Nothing to commit'), lines.join('\n'));
    assert.ok(!questions.some((question) => question.startsWith('Commit')), questions.join('\n'));
  });

  it('creates the intake label after a yes, with its description', async () => {
    const { questions, events } = await init(['', 'acme/web', '', '', ''], undefined, {
      unlabelled: ['acme/web'],
    });
    assert.ok(
      questions.includes('Create the label foedrum:brew in acme/web? [Y/n]: '),
      questions.join('\n'),
    );
    assert.ok(
      events.includes(`label acme/web foedrum:brew ${LABEL_DESCRIPTION}`),
      events.join('\n'),
    );
  });

  it('prints the gh command after a no, creating no label', async () => {
    const { lines, events } = await init(['', 'acme/web', '', '', 'n'], undefined, {
      unlabelled: ['acme/web'],
    });
    assert.ok(!events.some((event) => event.startsWith('label')), events.join('\n'));
    assert.ok(
      lines.includes(
        `gh label create foedrum:brew --repo acme/web --description "${LABEL_DESCRIPTION}" --color ededed`,
      ),
      lines.join('\n'),
    );
  });

  it('says that an issue is brewed once someone in users adds the label, whoever opened it (ADR 0359)', async () => {
    const { lines } = await init(['', 'acme/web', '', '']);
    const said = lines.indexOf(USERS_LABEL_LINE);
    assert.ok(said > lines.indexOf('acme/web has the label foedrum:brew'), lines.join('\n'));
  });

  it('says nothing of who labels to a Brewery with no target repository', async () => {
    const { lines } = await init(['', '']);
    assert.ok(
      lines.some((line) => line.startsWith('Written: ')),
      lines.join('\n'),
    );
    assert.ok(!lines.includes(USERS_LABEL_LINE), lines.join('\n'));
  });

  it('leaves a label that is there alone, without asking', async () => {
    const { questions, events, lines } = await init(['', 'acme/web', '', '']);
    assert.ok(events.includes('has acme/web foedrum:brew'), events.join('\n'));
    assert.ok(!events.some((event) => event.startsWith('label')), events.join('\n'));
    assert.ok(!questions.some((question) => question.startsWith('Create')), questions.join('\n'));
    assert.ok(lines.includes('acme/web has the label foedrum:brew'), lines.join('\n'));
  });

  it('names a label it cannot create, with the gh command, and goes on', async () => {
    const { result, lines } = await init(['', 'acme/web', '', '', ''], undefined, {
      unlabelled: ['acme/web'],
      labelFails: 'GitHub answered 403 to the label: Must have admin rights',
    });
    assert.equal(result.exitCode, 0, result.stderr);
    const at = lines.findIndex((line) => line.includes('Must have admin rights'));
    assert.ok(at >= 0, lines.join('\n'));
    assert.match(lines[at + 1] ?? '', /^gh label create foedrum:brew --repo acme\/web /);
  });

  it('lists what it will commit, then commits and pushes it after a yes, before doctor', async () => {
    const { questions, git, events, lines } = await init(['', '', ''], undefined, {
      status: ALL_NEW,
    });
    for (const file of FILES) assert.ok(lines.includes(`  ${file}`), lines.join('\n'));
    assert.ok(questions.includes('Commit and push these? [Y/n]: '), questions.join('\n'));
    // The order of the three calls; what the commit takes has a test of its own.
    const after = git.filter(({ args }) => ['add', 'commit', 'push'].includes(args[0] ?? ''));
    assert.deepStrictEqual(
      after.map(({ folder, args }) => [folder, args[0]]),
      [
        ['', 'add'],
        ['', 'commit'],
        ['', 'push'],
      ],
    );
    assert.deepStrictEqual(after[0]?.args, ['add', '--', ...FILES]);
    assert.deepStrictEqual(after[2]?.args, ['push', '-u', 'origin', 'HEAD']);
    assert.ok(events.indexOf('git push') < events.indexOf('doctor '), events.join('\n'));
  });

  it('commits and pushes in the new clone', async () => {
    const { git } = await init(['', '', '', ''], outside(), { status: ALL_NEW });
    const push = git.find(({ args }) => args[0] === 'push');
    assert.equal(push?.folder, 'foedrum-brewery');
  });

  it('pushes nothing after a no, keeps the files and says how to push them', async () => {
    const clone: Clone = { files: new Map() };
    const { git, lines } = await init(['', '', 'n'], clone, { status: ALL_NEW });
    assert.ok(
      !git.some(({ args }) => ['add', 'commit', 'push'].includes(args[0] ?? '')),
      JSON.stringify(git),
    );
    assert.ok(clone.files.has('foedrum.jsonc'));
    for (const command of [`git add -- ${FILES.join(' ')}`, 'git push -u origin HEAD']) {
      assert.ok(lines.includes(command), lines.join('\n'));
    }
    // What the commit command takes has a test of its own.
    assert.ok(
      lines.some((line) => line.startsWith('git commit -m "Set up the Brewery with foedrum init"')),
      lines.join('\n'),
    );
  });

  it("names a push that fails with git's line and the commands, and ends in 1 after doctor", async () => {
    const { result, lines, events } = await init(['', '', ''], undefined, {
      status: ALL_NEW,
      gitFails: { push: 'remote: Permission denied' },
    });
    assert.equal(result.exitCode, 1);
    assert.ok(lines.includes('git push failed: remote: Permission denied'), lines.join('\n'));
    assert.ok(lines.includes('git push -u origin HEAD'), lines.join('\n'));
    assert.ok(events.includes('doctor '), events.join('\n'));
  });

  it('passes no token to git: a plain https URL, and arguments without a credential', async () => {
    const { git } = await init(['', '', '', ''], outside(), { status: ALL_NEW });
    for (const command of ['clone', 'add', 'commit', 'push']) {
      assert.ok(
        git.some(({ args }) => args[0] === command),
        command,
      );
    }
    for (const { args } of git) {
      for (const arg of args) assert.doesNotMatch(arg, /@|token|gh[pousr]_/i, arg);
    }
  });
  it("stops with GitHub's line when the repository cannot be created, cloning and writing nothing", async () => {
    const { result, events, written } = await init(['', '', ''], outside(), {
      createFails: 'GitHub answered 422 to creating the repository: name already exists',
    });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /^foedrum init: GitHub answered 422 to creating the repository/);
    assert.ok(!events.includes('git clone'), events.join('\n'));
    assert.deepStrictEqual(written, []);
  });

  it('lists and adds only the files git names as new or changed', async () => {
    const { lines, git } = await init(['', '', ''], undefined, { status: ' M foedrum.jsonc\0' });
    assert.ok(lines.includes('  foedrum.jsonc'), lines.join('\n'));
    assert.ok(!lines.includes('  models.jsonc'), lines.join('\n'));
    assert.deepStrictEqual(git.find(({ args }) => args[0] === 'add')?.args, [
      'add',
      '--',
      'foedrum.jsonc',
    ]);
  });

  it('stops at an add that fails, with the commands, committing and pushing nothing', async () => {
    const { result, lines, git } = await init(['', '', ''], undefined, {
      status: ALL_NEW,
      gitFails: { add: 'fatal: index.lock exists' },
    });
    assert.equal(result.exitCode, 1);
    assert.ok(lines.includes('git add failed: fatal: index.lock exists'), lines.join('\n'));
    assert.ok(!git.some(({ args }) => ['commit', 'push'].includes(args[0] ?? '')));
    assert.ok(lines.includes('git push -u origin HEAD'), lines.join('\n'));
  });

  it('names a status that fails, with the commands, and ends in 1', async () => {
    const { result, lines, questions } = await init(['', ''], undefined, {
      gitFails: { status: 'fatal: not a git repository' },
    });
    assert.equal(result.exitCode, 1);
    assert.ok(lines.includes('git status failed: fatal: not a git repository'), lines.join('\n'));
    assert.ok(lines.includes('git push -u origin HEAD'), lines.join('\n'));
    assert.ok(!questions.some((question) => question.startsWith('Commit')), questions.join('\n'));
  });

  it('names a label it cannot read, with the gh command, without asking', async () => {
    const { result, lines, questions } = await init(['', 'acme/web', '', ''], undefined, {
      labelReadFails: 'GitHub answered 500 to the label foedrum:brew of acme/web',
    });
    assert.equal(result.exitCode, 0, result.stderr);
    const at = lines.indexOf('GitHub answered 500 to the label foedrum:brew of acme/web');
    assert.ok(at >= 0, lines.join('\n'));
    assert.match(lines[at + 1] ?? '', /^gh label create foedrum:brew --repo acme\/web /);
    assert.ok(!questions.some((question) => question.startsWith('Create')), questions.join('\n'));
  });

  it('stops with one line when standard input ends at the label question', async () => {
    const { result, events } = await init(['', 'acme/web', '', ''], undefined, {
      unlabelled: ['acme/web'],
    });
    assert.equal(result.exitCode, 1);
    assert.match(
      result.stderr,
      /^foedrum init: no answer to "Create the label foedrum:brew in acme\/web\?"/,
    );
    // Inside a clone init created nothing, so the line names nothing.
    assert.doesNotMatch(result.stderr, /created and cloned/);
    assert.ok(!events.some((event) => event.startsWith('git status')), events.join('\n'));
  });
  it('commits only the files it lists, never what else is staged, and prints the same command', async () => {
    const yes = await init(['', '', ''], undefined, { status: ' M foedrum.jsonc\0' });
    assert.deepStrictEqual(yes.git.find(({ args }) => args[0] === 'commit')?.args, [
      'commit',
      '-m',
      'Set up the Brewery with foedrum init',
      '--',
      'foedrum.jsonc',
    ]);
    const no = await init(['', '', 'n'], undefined, { status: ' M foedrum.jsonc\0' });
    assert.ok(
      no.lines.includes('git commit -m "Set up the Brewery with foedrum init" -- foedrum.jsonc'),
      no.lines.join('\n'),
    );
  });

  it('lists the commits GitHub does not have yet, which the push sends too, before asking', async () => {
    const { lines, git } = await init(['', '', ''], undefined, {
      status: ALL_NEW,
      unpushed: 'abc1234 Local work\ndef5678 More local work\n',
    });
    // Which remotes the log leaves out has a test of its own.
    assert.deepStrictEqual(git.find(({ args }) => args[0] === 'log')?.args.slice(0, 4), [
      'log',
      '--format=%h %s',
      'HEAD',
      '--not',
    ]);
    const at = lines.indexOf('Also pushed, not on GitHub yet:');
    assert.ok(at > lines.indexOf('  .claude/settings.json'), lines.join('\n'));
    assert.deepStrictEqual(lines.slice(at + 1, at + 3), [
      '  abc1234 Local work',
      '  def5678 More local work',
    ]);
  });

  it('asks git for no commits on a branch that has none yet', async () => {
    const { git, lines } = await init(['', '', ''], undefined, {
      status: ALL_NEW,
      gitFails: { 'rev-parse': '' },
    });
    assert.deepStrictEqual(git.find(({ args }) => args[0] === 'rev-parse')?.args, [
      'rev-parse',
      '-q',
      '--verify',
      'HEAD',
    ]);
    assert.ok(!git.some(({ args }) => args[0] === 'log'));
    assert.ok(!lines.includes('Also pushed, not on GitHub yet:'), lines.join('\n'));
    assert.ok(git.some(({ args }) => args[0] === 'push'));
  });

  it('pushes nothing when it cannot tell which commits GitHub lacks', async () => {
    const { result, lines, git, questions } = await init(['', '', ''], undefined, {
      status: ALL_NEW,
      gitFails: { log: 'fatal: bad object' },
    });
    assert.equal(result.exitCode, 1);
    assert.ok(lines.includes('git log failed: fatal: bad object'), lines.join('\n'));
    assert.ok(!git.some(({ args }) => args[0] === 'push'));
    assert.ok(!questions.some((question) => question.startsWith('Commit')), questions.join('\n'));
  });

  it('refuses a name Windows cannot have as a folder before asking GitHub, but not a near miss', async () => {
    for (const name of [
      'octocat/NUL',
      'octocat/con.d',
      'octocat/com1',
      'octocat/prn',
      'octocat/AUX',
      'octocat/lpt9',
      'octocat/brewery.',
    ]) {
      const { result, events } = await init([name, '', ''], outside());
      assert.equal(result.exitCode, 1, name);
      const folder = name.split('/')[1] ?? '';
      assert.equal(
        result.stderr,
        `foedrum init: ${folder} cannot be a folder on Windows; choose another name\n`,
      );
      assert.deepStrictEqual(events, [], name);
    }
    for (const near of ['console', 'com0', 'lpt']) {
      const { events } = await init([`octocat/${near}`, '', ''], outside());
      assert.ok(events.includes(`create octocat/${near} octocat private`), events.join('\n'));
    }
  });

  it('names the folder and the repository it created when input ends after them', async () => {
    const { result } = await init(['', '', 'acme/web', '', ''], outside(), {
      unlabelled: ['acme/web'],
    });
    assert.equal(result.exitCode, 1);
    assert.match(
      result.stderr,
      /^foedrum init: no answer to "Create the label foedrum:brew in acme\/web\?"; .*octocat\/foedrum-brewery is created and cloned into the folder foedrum-brewery/,
    );
  });
  it('pushes nothing when git cannot tell whether the branch has a commit', async () => {
    const { result, lines, git, questions } = await init(['', '', ''], undefined, {
      status: ALL_NEW,
      gitFails: { 'rev-parse': 'fatal: not a git repository' },
      gitCodes: { 'rev-parse': 128 },
    });
    assert.equal(result.exitCode, 1);
    assert.ok(
      lines.includes('git rev-parse failed: fatal: not a git repository'),
      lines.join('\n'),
    );
    assert.ok(!git.some(({ args }) => ['log', 'push'].includes(args[0] ?? '')));
    assert.ok(!questions.some((question) => question.startsWith('Commit')), questions.join('\n'));
  });
  it('lists the commits that origin, the remote the push goes to, does not have', async () => {
    const { git } = await init(['', '', ''], undefined, { status: ALL_NEW });
    assert.equal(git.find(({ args }) => args[0] === 'log')?.args.at(-1), '--remotes=origin');
  });
});

describe('foedrum init writes the foedrum command (ADR 0210)', () => {
  it('asks for it once after the push and before doctor, inside a clone', async () => {
    const { questions, events } = await init(['', '', '', ''], undefined, {
      status: ALL_NEW,
      shimFolder: '/home/ada/.local/bin',
    });
    assert.equal(
      questions.at(-1),
      'Write the foedrum command into which folder? [1, or n for none]: ',
    );
    const shim = events.indexOf('shim /home/ada/.local/bin/foedrum');
    assert.ok(events.indexOf('git push') < shim, events.join('\n'));
    assert.ok(shim < events.indexOf('doctor '), events.join('\n'));
  });

  it('asks for it after creating the Brewery too', async () => {
    const { events } = await init(['', '', '', '', ''], outside(), {
      status: ALL_NEW,
      shimFolder: '/home/ada/.local/bin',
    });
    const shim = events.indexOf('shim /home/ada/.local/bin/foedrum');
    assert.ok(shim > events.indexOf('git push'), events.join('\n'));
    assert.ok(shim < events.indexOf('doctor foedrum-brewery'), events.join('\n'));
  });

  it('stops with one line when standard input ends at its question', async () => {
    const { result } = await init(['', '', ''], undefined, {
      status: ALL_NEW,
      shimFolder: '/home/ada/.local/bin',
    });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /no answer to "Write the foedrum command into which folder\?"/);
  });
});

/** Every answer of a first Brewery as an option: acme/web is a Node target, acme/api is not. */
const ALL: InitAnswers = {
  create: 'y',
  folder: 'brewery',
  brewery: 'acme/brewery',
  visibility: 'public',
  targets: 'acme/web acme/api',
  alias: ['acme/web=web', 'acme/api=api'],
  'use-checks': ['acme/web=y'],
  check: [
    'acme/api:build=make',
    'acme/api:typecheck=',
    'acme/api:lint=',
    'acme/api:format=',
    'acme/api:test=make test',
  ],
  label: ['acme/web=y', 'acme/api=n'],
  push: 'y',
  shim: '1',
};
const SHIM_FOLDER = '/home/ada/.local/bin';
/** A first Brewery made outside a clone, both targets without the label, a folder for the shim. */
const FIRST: Options = {
  status: ALL_NEW,
  unlabelled: ['acme/web', 'acme/api'],
  shimFolder: SHIM_FOLDER,
};
/** init's own shim, running another checkout's Foedrum. */
const OTHER_SHIM = {
  [`${SHIM_FOLDER}/foedrum`]: `#!/bin/sh\n# The foedrum command, written by foedrum init\nexec node '/home/ada/old/foedrum/src/cli/main.ts' "$@"\n`,
};
const without = (answers: InitAnswers, option: keyof InitAnswers): InitAnswers =>
  Object.fromEntries(Object.entries(answers).filter(([key]) => key !== option));

describe('foedrum init with its answers as options (ADR 0212)', () => {
  it('asks no question an option answers, and does what each answer says', async () => {
    const clone = outside();
    const { result, questions, events } = await init([], clone, { ...FIRST, given: ALL });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepStrictEqual(questions, []);
    assert.ok(events.includes('create acme/brewery octocat public'), events.join('\n'));
    assert.ok(
      events.includes(`label acme/web foedrum:brew ${LABEL_DESCRIPTION}`),
      events.join('\n'),
    );
    assert.ok(!events.some((event) => event.startsWith('label acme/api')), events.join('\n'));
    assert.ok(events.includes('git push'), events.join('\n'));
    assert.ok(events.includes(`shim ${SHIM_FOLDER}/foedrum`), events.join('\n'));
    const config = parsed(clone, 'brewery/foedrum.jsonc', BreweryConfig);
    assert.equal(config.repositories['acme/web']?.alias, 'web');
    assert.equal(config.repositories['acme/web']?.checks.lint, 'npm run lint');
    assert.deepStrictEqual(config.repositories['acme/api']?.checks, {
      build: 'make',
      typecheck: null,
      lint: null,
      format: null,
      test: 'make test',
    });
  });

  it('asks on the terminal what no option answers, without --no-input', async () => {
    const { questions } = await init(['', ''], outside(), { given: { brewery: 'acme/brewery' } });
    assert.deepStrictEqual(questions, [
      'Private or public [private]: ',
      'Target repositories (owner/name, separated by spaces): ',
    ]);
  });

  it('with --no-input, refuses a question without its option in one line naming it, creating and writing nothing', async () => {
    const cases: [keyof InitAnswers, string][] = [
      [
        'brewery',
        '"Brewery repository (owner/name)" [octocat/foedrum-brewery]; add --brewery <answer>',
      ],
      ['visibility', '"Private or public" [private]; add --visibility <answer>'],
      [
        'targets',
        '"Target repositories (owner/name, separated by spaces)"; add --targets <answer>',
      ],
      ['alias', '"Alias of acme/web" [web]; add --alias acme/web=<answer>'],
      ['use-checks', '"Use these for acme/web?" [Y/n]; add --use-checks acme/web=<answer>'],
      [
        'check',
        '"build check of acme/api (a command, empty for none)"; add --check acme/api:build=<answer>',
      ],
      [
        'label',
        '"Create the label foedrum:brew in acme/web?" [Y/n]; add --label acme/web=<answer>',
      ],
      ['push', '"Commit and push these?" [Y/n]; add --push <answer>'],
      [
        'shim',
        '"Write the foedrum command into which folder?" [1, or n for none]; add --shim <answer>',
      ],
    ];
    for (const [option, line] of cases) {
      const given = { ...without(ALL, option), 'no-input': true } as const;
      const { result, questions, events, written } = await init([], outside(), {
        ...FIRST,
        given,
      });
      assert.deepStrictEqual(
        result,
        { exitCode: 2, stdout: '', stderr: `foedrum init: no answer to ${line}\n` },
        option,
      );
      assert.deepStrictEqual(questions, [], option);
      assert.deepStrictEqual(written, [], option);
      assert.ok(
        !events.some((event) => /^(create|git|label|shim|write)/.test(event)),
        `${option}: ${events.join('\n')}`,
      );
    }
  });

  it('with --no-input from the installed package, needs no --shim and writes no shim (ADR 0390)', async () => {
    const { result, lines, events } = await init([], outside(), {
      ...FIRST,
      shimEntry: '/home/ada/.npm-global/lib/node_modules/foedrum/dist/cli/main.js',
      given: { ...without(ALL, 'shim'), 'no-input': true },
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(events.includes('doctor brewery'), events.join('\n'));
    assert.ok(!events.some((event) => event.startsWith('shim')), events.join('\n'));
    assert.ok(
      lines.includes(
        'foedrum is not on the PATH: install it with npm install --global foedrum, or run npx foedrum <command>',
      ),
      lines.join('\n'),
    );
  });

  it("with --no-input from the installed package, needs no --repoint for init's shim of a checkout (ADR 0390)", async () => {
    const { result, events } = await init([], outside(), {
      ...FIRST,
      shimFiles: OTHER_SHIM,
      shimEntry: '/home/ada/.npm-global/lib/node_modules/foedrum/dist/cli/main.js',
      given: { ...without(ALL, 'shim'), 'no-input': true },
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(events.includes('doctor brewery'), events.join('\n'));
    assert.ok(!events.some((event) => event.startsWith('shim')), events.join('\n'));
  });

  it('with --no-input, shows what a later question shows before refusing it', async () => {
    const shim = await init([], outside(), {
      ...FIRST,
      given: { ...without(ALL, 'shim'), 'no-input': true },
    });
    assert.ok(shim.lines.includes(`  1. ${SHIM_FOLDER}`), shim.lines.join('\n'));
    const clone = brewery({ '.gitignore': 'dist/\n' });
    const change = await init([], clone, {
      given: { brewery: '', targets: '', push: 'y', 'no-input': true },
    });
    assert.equal(
      change.result.stderr,
      'foedrum init: no answer to "Change .gitignore?" [y/N]; add --change .gitignore=<answer>; octocat/foedrum-brewery is cloned into the folder .\n',
    );
    assert.ok(change.lines.includes('.gitignore would change:'), change.lines.join('\n'));
    assert.deepStrictEqual(change.written, []);
    const repoint = await init([], outside(), {
      ...FIRST,
      shimFiles: OTHER_SHIM,
      given: { ...without(ALL, 'shim'), 'no-input': true },
    });
    assert.match(
      repoint.result.stderr,
      /Point it at \/home\/ada\/code\/foedrum\?" \[y\/N\]; add --repoint <answer>\n$/,
    );
    assert.deepStrictEqual(repoint.written, []);
  });

  it('with --no-input, needs --push even when git would list nothing', async () => {
    const { result } = await init([], undefined, {
      given: { brewery: '', targets: '', 'no-input': true },
    });
    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, /add --push <answer>/);
  });

  it('checks a value given as an option as it checks a typed one', async () => {
    const refused = async (given: InitAnswers, options: Options = {}): Promise<string> => {
      const { result, questions, events } = await init([], outside(), { ...options, given });
      assert.deepStrictEqual(questions, []);
      assert.ok(!events.some((event) => /^(create|git)/.test(event)), events.join('\n'));
      return `${result.exitCode} ${result.stderr}`;
    };
    assert.equal(
      await refused({ ...ALL, brewery: 'acme/NUL' }),
      '1 foedrum init: NUL cannot be a folder on Windows; choose another name\n',
    );
    assert.equal(
      await refused({ ...ALL, existing: 'n' }, { repositories: ['acme/brewery'] }),
      '2 foedrum init: --brewery acme/brewery: it is on GitHub already and not the Brewery meant; give another --brewery\n',
    );
    assert.match(
      await refused({ ...ALL, brewery: 'brewery' }),
      /^2 foedrum init: --brewery brewery: /,
    );
    assert.equal(
      await refused({ ...ALL, visibility: 'secret' }),
      '2 foedrum init: --visibility secret: Answer private or public\n',
    );
    assert.equal(
      await refused({ ...ALL, targets: 'gone/repo' }),
      '2 foedrum init: --targets gone/repo: GitHub answered 404 to the repository gone/repo\n',
    );
    assert.equal(
      await refused({ ...ALL, alias: ['acme/web=web', 'acme/api=web'] }),
      '2 foedrum init: --alias acme/api=web: The alias web is taken\n',
    );
    assert.match(
      await refused({ ...ALL, alias: ['acme/web=Web!', 'acme/api=api'] }),
      /^2 foedrum init: --alias acme\/web=Web!: Must be/,
    );
    assert.equal(
      await refused({ ...ALL, push: 'maybe' }, FIRST),
      '2 foedrum init: --push maybe: Answer y or n\n',
    );
    assert.equal(
      await refused({ ...ALL, shim: '7' }, FIRST),
      '2 foedrum init: --shim 7: Answer a number from 1 to 1, or n\n',
    );
    assert.equal(
      await refused({ ...ALL, alias: ['acme/web'] }),
      '2 foedrum init: --alias acme/web: Give it as <key>=<answer>\n',
    );
    assert.equal(
      await refused({ ...ALL, label: ['acme/web=y', 'acme/web=n'] }),
      '2 foedrum init: --label acme/web is given twice\n',
    );
  });

  it('takes each yes or no option both ways', async () => {
    const labels = await init([], outside(), {
      ...FIRST,
      given: { ...ALL, label: ['acme/web=n', 'acme/api=yes'] },
    });
    assert.ok(
      !labels.events.some((event) => event.startsWith('label acme/web')),
      labels.events.join('\n'),
    );
    assert.ok(
      labels.events.some((event) => event.startsWith('label acme/api')),
      labels.events.join('\n'),
    );
    const kept = await init([], outside(), { ...FIRST, given: { ...ALL, push: 'n' } });
    assert.ok(!kept.events.includes('git push'), kept.events.join('\n'));
    assert.ok(kept.lines.includes('git push -u origin HEAD'), kept.lines.join('\n'));
    const noShim = await init([], outside(), { ...FIRST, given: { ...ALL, shim: 'n' } });
    assert.ok(!noShim.events.some((event) => event.startsWith('shim')), noShim.events.join('\n'));
    const typed = await init([], outside(), {
      ...FIRST,
      given: {
        ...ALL,
        'use-checks': ['acme/web=n'],
        check: [
          ...(ALL.check ?? []),
          'acme/web:build=',
          'acme/web:typecheck=',
          'acme/web:lint=',
          'acme/web:format=',
          'acme/web:test=npm test',
        ],
      },
    });
    assert.equal(typed.result.exitCode, 0, typed.result.stderr);
    assert.deepStrictEqual(typed.questions, []);
    for (const [answer, changed] of [
      ['y', true],
      ['n', false],
    ] as const) {
      const clone = brewery({ '.gitignore': 'dist/\n' });
      const { written } = await init([], clone, {
        given: {
          brewery: '',
          targets: '',
          push: 'n',
          change: [`.gitignore=${answer}`],
          'no-input': true,
        },
      });
      assert.equal(written.includes('.gitignore'), changed, answer);
    }
    for (const [answer, pointed] of [
      ['y', true],
      ['n', false],
    ] as const) {
      const { events } = await init([], outside(), {
        ...FIRST,
        shimFiles: OTHER_SHIM,
        given: { ...without(ALL, 'shim'), repoint: answer },
      });
      assert.equal(events.includes(`shim ${SHIM_FOLDER}/foedrum`), pointed, answer);
    }
  });

  it('with --no-input and every answer, runs through, asking nothing about a label a target has', async () => {
    const all = await init([], outside(), { ...FIRST, given: { ...ALL, 'no-input': true } });
    assert.equal(all.result.exitCode, 0, all.result.stderr);
    const { result, questions, events, lines } = await init([], outside(), {
      ...FIRST,
      unlabelled: ['acme/api'],
      given: { ...without(ALL, 'label'), label: ['acme/api=n'], 'no-input': true },
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepStrictEqual(questions, []);
    assert.ok(!events.some((event) => event.startsWith('label acme/web')), events.join('\n'));
    assert.ok(lines.includes('acme/web has the label foedrum:brew'), lines.join('\n'));
  });

  it('with --no-input, says a label it cannot read where it would ask, reading it once', async () => {
    const { result, lines, events } = await init([], outside(), {
      ...FIRST,
      labelReadFails: 'GitHub answered 500 to the label foedrum:brew of acme/web',
      given: { ...without(ALL, 'label'), targets: 'acme/web', 'no-input': true },
    });
    assert.equal(result.exitCode, 0, result.stderr);
    const at = lines.indexOf('GitHub answered 500 to the label foedrum:brew of acme/web');
    assert.ok(at >= 0, lines.join('\n'));
    assert.match(lines[at + 1] ?? '', /^gh label create foedrum:brew --repo acme\/web /);
    assert.equal(events.filter((event) => event === 'has acme/web foedrum:brew').length, 1);
  });

  it('asks the folder again after a typed number it does not list, saying why', async () => {
    const { questions, lines, events } = await init(['7', '1'], outside(), {
      ...FIRST,
      given: without(ALL, 'shim'),
    });
    assert.deepStrictEqual(questions, [
      'Write the foedrum command into which folder? [1, or n for none]: ',
      'Write the foedrum command into which folder? [1, or n for none]: ',
    ]);
    assert.ok(lines.includes('  Answer a number from 1 to 1, or n'), lines.join('\n'));
    assert.ok(events.includes(`shim ${SHIM_FOLDER}/foedrum`), events.join('\n'));
  });

  it('refuses a keyed option with an empty key', async () => {
    const { result } = await init([], outside(), { given: { ...ALL, alias: ['=web'] } });
    assert.equal(result.stderr, 'foedrum init: --alias =web: Give it as <key>=<answer>\n');
  });
});

describe('foedrum init sets the test line up to save its reports (ADR 0376)', () => {
  /** The test line init wrote for `repo`, and what it said, after `answers`. */
  const tested = async (answers: readonly string[], repo: string) => {
    const clone: Clone = { files: new Map() };
    const { lines } = await init(answers, clone);
    const config = parsed(clone, 'foedrum.jsonc', BreweryConfig);
    return { line: config.repositories[repo]?.checks.test, lines };
  };
  /** The answers for a repository with no package.json: no build, typecheck, lint or format. */
  const typed = (repo: string, test: string) => ['', repo, '', '', '', '', '', test];
  const notes = (lines: readonly string[]) =>
    lines.filter((line) => line.startsWith('  test line: '));

  it('foedrum init writes a node --test line that saves a junit report and lcov coverage', async () => {
    const { line, lines } = await tested(['', 'acme/web', '', ''], 'acme/web');
    assert.equal(line, `node --test ${NODE_REPORTS}`);
    // node needs no package for either report, so init has nothing more to say.
    assert.deepEqual(notes(lines), []);
  });

  it('foedrum init writes a vitest line that saves a junit report and names the coverage package to add', async () => {
    const { line, lines } = await tested(['', 'acme/vite', '', ''], 'acme/vite');
    assert.equal(
      line,
      'npm test -- --reporter=default --reporter=junit --outputFile.junit=junit.xml',
    );
    assert.deepEqual(notes(lines), [
      '  test line: for coverage, add @vitest/coverage-v8 to the repository, then --coverage --coverage.reporter=lcov to the test line; until then the Maltster maps it with "coverage": "none"',
    ]);
  });

  it('foedrum init adds a junit report to a pytest line and names pytest-cov for coverage', async () => {
    const { line, lines } = await tested(typed('acme/api', 'python -m pytest tests'), 'acme/api');
    assert.equal(line, 'python -m pytest tests --junit-xml=junit.xml');
    assert.deepEqual(notes(lines), [
      '  test line: for coverage, add pytest-cov to the repository, then --cov --cov-report=lcov:lcov.info to the test line; until then the Maltster maps it with "coverage": "none"',
    ]);
  });

  it('foedrum init keeps a dotnet test line and names the packages its reports need', async () => {
    const { line, lines } = await tested(typed('acme/api', 'dotnet test Svc.sln'), 'acme/api');
    assert.equal(line, 'dotnet test Svc.sln');
    assert.deepEqual(notes(lines), [
      '  test line: for a test report Foedrum reads, add JunitXml.TestLogger to each test project, then --logger:"junit;LogFilePath=TestResults/{assembly}.junit.xml" to the test line',
      '  test line: for coverage, add coverlet.collector to each test project (dotnet\'s test templates have it), then --collect:"XPlat Code Coverage" to the test line; until then the Maltster maps it with "coverage": "none"',
    ]);
  });

  it('foedrum init keeps npm test for a node --test script npm runs beside pretest, and names the flags to add to it', async () => {
    const { line, lines } = await tested(['', 'acme/tsc', '', ''], 'acme/tsc');
    assert.equal(line, 'npm test');
    assert.deepEqual(notes(lines), [
      `  test line: the test script runs after npm's pretest or before its posttest, so init keeps npm test: for a test report and coverage, add ${NODE_REPORTS} right after --test in the repository's test script, since npm test -- would hand them to the tests instead`,
    ]);
  });

  it('foedrum init says what it could not set up for a test line it does not know', async () => {
    const unknown =
      "  test line: Foedrum does not know this test runner and added no report settings; the line must save a JUnit or TAP test report, and LCOV or Cobertura coverage or none; the first test-first order's survey checks it";
    const jest = await tested(['', 'acme/jest', '', ''], 'acme/jest');
    assert.equal(jest.line, 'npm test');
    assert.deepEqual(notes(jest.lines), [unknown]);
    // A line of two commands is not read, even with a runner Foedrum knows in it.
    const joined = await tested(typed('acme/api', 'make && pytest'), 'acme/api');
    assert.equal(joined.line, 'make && pytest');
    assert.deepEqual(notes(joined.lines), [unknown]);
  });
});

describe('foedrum init finds where it is (ADR 0393)', () => {
  /** The Brewery's questions of where it goes, each answered by the terminal. */
  const unplaced = { placed: false } as const;
  const CREATE = 'Create a Brewery? [Y/n]: ';
  const app = (): Clone => ({ files: new Map([['src/app.ts', 'x']]), repositories: [''] });

  it('inside a repository that is not a Brewery, writes nothing there and suggests the folder beside it', async () => {
    const clone = app();
    const { result, questions, lines, written, git } = await init(
      ['', '.', '', '', '', ''],
      clone,
      unplaced,
    );
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(
      lines.includes('The repository . is not a Brewery: a Brewery is a repository of its own'),
      lines.join('\n'),
    );
    assert.deepStrictEqual(questions.slice(0, 3), [
      CREATE,
      'Folder for the Brewery [../foedrum-brewery]: ',
      'Folder for the Brewery [../foedrum-brewery]: ',
    ]);
    assert.ok(
      lines.includes('  . is in the repository .; a Brewery is a repository of its own'),
      lines.join('\n'),
    );
    assert.ok(written.length > 0);
    assert.ok(
      written.every((path) => path.startsWith('../foedrum-brewery/')),
      written.join('\n'),
    );
    assert.deepStrictEqual(git[0]?.args.at(-1), '../foedrum-brewery');
  });

  it('inside a Brewery from a subfolder, updates that Brewery at its top without asking its name', async () => {
    const clone: Clone = {
      files: new Map([
        ['../foedrum.jsonc', UP_TO_DATE],
        ['notes.md', 'x'],
      ]),
      repositories: ['..'],
    };
    const { result, questions, lines, written, events, git } = await init([''], clone);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepStrictEqual(questions, ['Target repositories (owner/name, separated by spaces): ']);
    assert.ok(
      lines.includes('This is the Brewery in ..: init updates its files'),
      lines.join('\n'),
    );
    assert.deepStrictEqual(written, [
      '../models.jsonc',
      '../.gitignore',
      '../.claude/settings.json',
    ]);
    assert.ok(events.includes('doctor ..'), events.join('\n'));
    assert.ok(
      git.every(({ folder }) => folder === '..'),
      JSON.stringify(git),
    );
    assert.ok(!events.some((event) => /^(exists|create)/.test(event)), events.join('\n'));
  });

  it("takes a folder that is a Brewery's clone, with its name, without asking it", async () => {
    const shop = JSON.stringify({ ...JSON.parse(UP_TO_DATE), brewery: 'acme/shop' });
    const clone: Clone = {
      files: new Map([['shop/foedrum.jsonc', shop]]),
      repositories: ['shop'],
    };
    const { result, questions, events } = await init(['', 'shop', ''], clone);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(
      !questions.some((question) => question.startsWith('Brewery repository')),
      questions.join('\n'),
    );
    assert.equal(parsed(clone, 'shop/foedrum.jsonc', BreweryConfig).brewery, 'acme/shop');
    assert.ok(clone.files.has('shop/models.jsonc'));
    assert.ok(!events.some((event) => /^(exists|create|git clone)/.test(event)), events.join('\n'));
  });

  it('clones a name GitHub has after a yes, creating no repository', async () => {
    const clone = outside();
    const { result, questions, events } = await init(['', 'y', ''], clone, {
      repositories: ['octocat/foedrum-brewery'],
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepStrictEqual(questions, [
      'Brewery repository (owner/name) [octocat/foedrum-brewery]: ',
      'octocat/foedrum-brewery is on GitHub already. Is it the Brewery you mean? [y/N]: ',
      'Target repositories (owner/name, separated by spaces): ',
    ]);
    assert.ok(!events.some((event) => event.startsWith('create')), events.join('\n'));
    // Cloned at once, before the files are planned and written.
    assert.deepStrictEqual(events.slice(0, 3), [
      'exists octocat/foedrum-brewery',
      'git clone',
      'write foedrum-brewery/foedrum.jsonc',
    ]);
  });

  it('asks another name after a no to a name GitHub has', async () => {
    const { result, questions, events } = await init(['', 'n', 'acme/brewery', '', ''], outside(), {
      repositories: ['octocat/foedrum-brewery'],
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(questions[2], 'Brewery repository (owner/name) [octocat/foedrum-brewery]: ');
    assert.ok(events.includes('create acme/brewery octocat private'), events.join('\n'));
    assert.equal(events.filter((event) => event === 'git clone').length, 1);
  });

  it('refuses a cloned repository that holds files but no foedrum.jsonc, naming its folder', async () => {
    const clone: Clone = { files: new Map([['README.md', '# web']]) };
    const { result, written } = await init([''], clone);
    assert.deepStrictEqual(result, {
      exitCode: 1,
      stdout: '',
      stderr:
        'foedrum init: octocat/foedrum-brewery holds files but no foedrum.jsonc: it is not a Brewery, and init writes nothing in it; octocat/foedrum-brewery is cloned into the folder .\n',
    });
    assert.deepStrictEqual(written, []);
  });

  it('uses an empty folder that is there', async () => {
    const clone: Clone = { files: new Map(), git: false, folders: ['empty'] };
    const { result, git } = await init(['', '', ''], clone, { given: { folder: 'empty' } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepStrictEqual(git[0]?.args.at(-1), 'empty');
    assert.ok(clone.files.has('empty/foedrum.jsonc'));
  });

  it('asks the folder again for one that holds files, or a new one in another repository', async () => {
    const clone: Clone = {
      files: new Map([['docs/a.md', 'x']]),
      git: false,
      repositories: ['app'],
    };
    clone.files.set('app/main.ts', 'x');
    const { result, questions, lines } = await init(
      ['', 'docs', 'app/brewery', 'new', '', '', ''],
      clone,
    );
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepStrictEqual(questions.slice(1, 4), [
      'Folder for the Brewery [.]: ',
      'Folder for the Brewery [.]: ',
      'Folder for the Brewery [.]: ',
    ]);
    assert.ok(
      lines.includes('  The folder docs holds files; give an empty or a new one'),
      lines.join('\n'),
    );
    assert.ok(
      lines.includes(
        '  app/brewery is in the repository app; a Brewery is a repository of its own',
      ),
      lines.join('\n'),
    );
    assert.ok(clone.files.has('new/foedrum.jsonc'));
  });

  it('creates nothing after a no to creating a Brewery', async () => {
    const { result, lines, events } = await init(['n'], outside(), unplaced);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(lines.includes('Nothing is created'), lines.join('\n'));
    assert.deepStrictEqual(events, []);
  });

  it("stops with git's line when it cannot tell where it is", async () => {
    const { result, events } = await init([], outside(), {
      gitFails: { '--show-cdup': 'fatal: detected dubious ownership in repository' },
    });
    assert.deepStrictEqual(result, {
      exitCode: 1,
      stdout: '',
      stderr:
        'foedrum init: git rev-parse failed: fatal: detected dubious ownership in repository\n',
    });
    assert.deepStrictEqual(events, []);
  });

  it('with --no-input, refuses each question of where the Brewery goes without its option', async () => {
    const cases: [keyof InitAnswers, string][] = [
      ['create', '"Create a Brewery?" [Y/n]; add --create <answer>'],
      ['folder', '"Folder for the Brewery" [.]; add --folder <answer>'],
      [
        'existing',
        '"acme/brewery is on GitHub already. Is it the Brewery you mean?" [y/N]; add --existing <answer>',
      ],
    ];
    for (const [option, line] of cases) {
      const { result, events } = await init([], outside(), {
        ...FIRST,
        ...unplaced,
        repositories: ['acme/brewery'],
        given: { ...without({ ...ALL, existing: 'y' }, option), 'no-input': true },
      });
      assert.equal(result.stderr, `foedrum init: no answer to ${line}\n`, option);
      assert.equal(result.exitCode, 2, option);
      assert.ok(!events.some((event) => /^(create|git|write)/.test(event)), events.join('\n'));
    }
  });

  it('ends with the cd line to type next, only when the Brewery is not the working folder', async () => {
    const away = await init(['', '', ''], outside(), { given: { folder: 'my brewery' } });
    assert.deepStrictEqual(away.lines.slice(-2), [
      'The Brewery is in the folder my brewery',
      'cd "my brewery"',
    ]);
    const here = await init(['y', '', '', '', ''], outside(), unplaced);
    assert.equal(here.result.exitCode, 0, here.result.stderr);
    assert.ok(here.events.includes('doctor '), here.events.join('\n'));
    assert.ok(!here.lines.some((line) => line.startsWith('cd ')), here.lines.join('\n'));
  });

  it('prints no cd line for a folder whose name a shell would expand', async () => {
    const { result, lines } = await init(['', '', ''], outside(), { given: { folder: 'a$(b)' } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(lines.includes('The Brewery is in the folder a$(b)'), lines.join('\n'));
    assert.ok(!lines.some((line) => line.startsWith('cd ')), lines.join('\n'));
  });

  it('on Windows, walks up from a new folder to the root of its drive, not to the working folder', async () => {
    const clone: Clone = { ...app(), folders: ['D:/'] };
    const { result, git } = await init(['', 'D:\\brewery', '', '', ''], clone, {
      ...unplaced,
      platform: 'win32',
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepStrictEqual(git[0]?.args.at(-1), 'D:/brewery');
  });

  it('names the folder of its clone when --no-input refuses a later question', async () => {
    const { result } = await init([], outside(), {
      repositories: ['acme/b'],
      given: { create: 'y', folder: 'b', brewery: 'acme/b', existing: 'y', 'no-input': true },
    });
    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, /add --targets <answer>; acme\/b is cloned into the folder b\n$/);
  });

  it('takes its own earlier clone of the repository named, run again, without cloning it twice', async () => {
    const clone: Clone = { files: new Map(), repositories: ['b'] };
    const { result, events } = await init(['', ''], clone, {
      repositories: ['acme/b'],
      origins: { b: 'https://github.com/ACME/B.git\n' },
      given: { create: 'y', folder: 'b', brewery: 'acme/b', existing: 'y' },
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(!events.includes('git clone'), events.join('\n'));
    assert.ok(clone.files.has('b/foedrum.jsonc'));
  });

  it('refuses an empty clone of another repository than the one named', async () => {
    const run = (brewery: string, origin: string) =>
      init(
        [''],
        { files: new Map(), repositories: ['b'] },
        {
          repositories: ['acme/b'],
          origins: { b: origin },
          given: { create: 'y', folder: 'b', brewery, existing: 'y', visibility: 'private' },
        },
      );
    const other = await run('acme/b', 'https://github.com/acme/other.git\n');
    assert.equal(other.result.exitCode, 1);
    assert.match(
      other.result.stderr,
      /^foedrum init: b is a clone of another repository than acme\/b/,
    );
    // A name GitHub does not have is created and cloned, never into a clone that is there.
    const created = await run('acme/new', 'https://github.com/acme/new.git\n');
    assert.equal(created.result.exitCode, 1);
    assert.match(
      created.result.stderr,
      /^foedrum init: b is a clone of another repository than acme\/new/,
    );
    assert.ok(
      !created.events.some((event) => event.startsWith('create')),
      created.events.join('\n'),
    );
  });

  it('takes a full path to a new folder in no repository, walking up to the root', async () => {
    const clone = outside();
    const { result, git } = await init(['', '', ''], clone, {
      given: { folder: '/nowhere/brewery' },
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepStrictEqual(git[0]?.args.at(-1), '/nowhere/brewery');
    assert.ok(clone.files.has('/nowhere/brewery/foedrum.jsonc'));
  });

  it("takes a Brewery's clone at its top for a folder in it, and asks again for a new folder in it", async () => {
    const clone: Clone = {
      files: new Map([
        ['shop/foedrum.jsonc', UP_TO_DATE],
        ['shop/docs/a.md', 'x'],
      ]),
      repositories: ['shop'],
    };
    const { result, lines } = await init(['', 'shop/new', 'shop/docs', ''], clone);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(
      lines.includes('  shop/new is in the repository shop; a Brewery is a repository of its own'),
      lines.join('\n'),
    );
    assert.ok(clone.files.has('shop/models.jsonc'));
    assert.ok(!clone.files.has('shop/docs/models.jsonc'));
  });

  it("suggests the folder beside the repository's top from a folder deep in it, and its plain cd line", async () => {
    const clone: Clone = { files: new Map([['../main.ts', 'x']]), repositories: ['..'] };
    const { result, questions, lines } = await init(['', '', '', '', ''], clone, unplaced);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(questions[1], 'Folder for the Brewery [../../foedrum-brewery]: ');
    assert.equal(lines.at(-1), 'cd ../../foedrum-brewery');
  });

  it('refuses a foedrum.jsonc that does not pass its schema in a folder answered or a repository cloned', async () => {
    const amber = '{ "colour": "amber" }';
    const answered = await init(['', 'shop'], {
      files: new Map([['shop/foedrum.jsonc', amber]]),
      repositories: ['shop'],
    });
    assert.equal(answered.result.exitCode, 1);
    assert.match(answered.result.stderr, /^foedrum init: the foedrum\.jsonc here does not pass/);
    const cloned = await init([''], { files: new Map([['foedrum.jsonc', amber]]) });
    assert.equal(cloned.result.exitCode, 1);
    assert.match(
      cloned.result.stderr,
      /does not pass its schema: .*; octocat\/foedrum-brewery is cloned into the folder \.\n$/,
    );
  });

  it('prints no cd line for a folder whose name holds a backslash, which a POSIX shell drops', async () => {
    const { result, lines } = await init(['', '', ''], outside(), { given: { folder: 'a\\b' } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(lines.includes('The Brewery is in the folder a\\b'), lines.join('\n'));
    assert.ok(!lines.some((line) => line.startsWith('cd ')), lines.join('\n'));
  });

  it('on Windows, asks the folder again on a drive that is not there, creating nothing', async () => {
    const { result, lines, events } = await init(['', 'Q:\\brewery', 'n'], outside(), {
      ...unplaced,
      platform: 'win32',
    });
    assert.equal(result.exitCode, 1);
    assert.ok(lines.includes('  The drive Q: is not there'), lines.join('\n'));
    assert.ok(!events.some((event) => /^(create|git)/.test(event)), events.join('\n'));
  });

  it('on Windows, asks the folder again for a network path typed with backslashes, never using the current drive', async () => {
    const answers = ['', '\\\\server\\share\\brewery', 'brewery', '', '', ''];
    const { result, lines, questions, git } = await init(answers, outside(), {
      ...unplaced,
      platform: 'win32',
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(
      lines.includes(
        '  \\\\server\\share\\brewery is a network or device path; these are not supported: give a folder on a drive',
      ),
      lines.join('\n'),
    );
    assert.equal(questions[1], questions[2]);
    assert.deepStrictEqual(git[0]?.args.at(-1), 'brewery');
  });

  it('on Windows, refuses a network path given as --folder with slashes, creating nothing', async () => {
    const { result, events } = await init([], outside(), {
      given: { create: 'y', folder: '//server/share/brewery' },
      platform: 'win32',
    });
    assert.deepStrictEqual(result, {
      exitCode: 2,
      stdout: '',
      stderr:
        'foedrum init: --folder //server/share/brewery: //server/share/brewery is a network or device path; these are not supported: give a folder on a drive\n',
    });
    assert.deepStrictEqual(events, []);
  });

  it('on Windows, takes a relative folder typed with a backslash', async () => {
    const { result, git } = await init(['', 'sub\\brewery', '', '', ''], outside(), {
      ...unplaced,
      platform: 'win32',
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepStrictEqual(git[0]?.args.at(-1), 'sub/brewery');
  });

  it('on Windows, takes a folder typed from the root of the drive with one backslash', async () => {
    const clone = outside();
    const { result, git } = await init(['', '', ''], clone, {
      given: { folder: '\\brewery' },
      platform: 'win32',
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepStrictEqual(git[0]?.args.at(-1), '/brewery');
    assert.ok(clone.files.has('/brewery/foedrum.jsonc'));
  });

  it('elsewhere, takes a full path that starts with two slashes as the root it names', async () => {
    const clone = outside();
    const { result, git } = await init(['', '', ''], clone, {
      given: { folder: '//nowhere/brewery' },
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepStrictEqual(git[0]?.args.at(-1), '/nowhere/brewery');
    assert.ok(clone.files.has('/nowhere/brewery/foedrum.jsonc'));
  });

  it('asks the folder again for an answer that is a file', async () => {
    const clone: Clone = { files: new Map([['docs/a.md', 'x']]), git: false };
    const { lines, questions } = await init(['', 'docs/a.md', 'new', '', '', ''], clone, unplaced);
    assert.ok(lines.includes('  docs/a.md is a file, not a folder'), lines.join('\n'));
    assert.equal(questions[1], questions[2]);
    assert.ok(clone.files.has('new/foedrum.jsonc'));
  });
});
