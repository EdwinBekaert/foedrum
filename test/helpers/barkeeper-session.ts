// The Barkeeper's session through cliFromCheckout: a scratch Brewery of two repositories, a fake
// git that models fetches and worktrees, a fake GitHub behind gh, a fake foreground claude that reads what it was started
// with, and fake signals. No process starts.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { BarkeeperShell } from '../../src/cli/barkeeper-main.ts';
import { cliFromCheckout } from '../../src/cli/cli-main.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { breweryConfig, repositoryConfig } from './brewery-config.ts';
import { cannedGhLogin, MADE_UP_GH, noDenylist } from './canned-gh.ts';
import { ghOver } from './fake-gh.ts';
import {
  type FakeApiIssue,
  type FakeApiMilestone,
  type FakeApiVisibility,
  fakeGitHubApi,
  type Instead,
} from './fake-github-api.ts';
import { makeTempDir } from './temp-dir.ts';

/** What each repository's base points at before and after a fetch; api's base is develop. */
export const SHAS = {
  webStale: 'a'.repeat(40),
  webFresh: 'b'.repeat(40),
  apiStale: 'c'.repeat(40),
  apiFresh: 'd'.repeat(40),
  /** acme/api's main, which is not its base. */
  apiMain: 'e'.repeat(40),
};

export interface HookEntry {
  type?: string;
  command: string;
  args?: string[];
  timeout?: number;
  onFailure?: string;
}

/** The keys of a `claude --settings` file the tests read. */
export interface SessionSettings {
  permissions?: {
    allow?: string[];
    ask?: string[];
    deny?: string[];
    additionalDirectories?: string[];
    blockReadsOutsideWorkingDirectories?: boolean;
    defaultMode?: string;
  };
  hooks?: { PreToolUse?: { matcher?: string; hooks?: HookEntry[] }[] };
  statusLine?: { type?: string; command?: string };
  disableBundledSkills?: boolean;
  disableAllHooks?: boolean;
}

export interface Checkout {
  path: string;
  repo: string;
  sha: string;
}

/** One start of claude, with what it could read while it ran. */
export interface ClaudeStart {
  program: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  settings: SessionSettings;
  /** The system prompt it was given, as a file or as text. */
  prompt: string;
  /** The checkouts on disk as it started. */
  checkouts: Checkout[];
}

/** The value of `flag`, as the next argument or after an `=`. */
export const flagValue = (args: readonly string[], flag: string): string | undefined => {
  const joined = args.find((arg) => arg.startsWith(`${flag}=`));
  if (joined !== undefined) return joined.slice(flag.length + 1);
  const at = args.indexOf(flag);
  return at === -1 ? undefined : args[at + 1];
};

/** Every value of a flag that takes a list: the arguments up to the next option. */
export const valuesOf = (args: readonly string[], flag: string): string[] =>
  args.flatMap((arg, at) => {
    if (arg.startsWith(`${flag}=`)) return [arg.slice(flag.length + 1)];
    if (arg !== flag) return [];
    const rest = args.slice(at + 1);
    const end = rest.findIndex((word) => word.startsWith('--'));
    return rest.slice(0, end === -1 ? rest.length : end);
  });

// The flags that take no value, and those that take every value up to the next option.
const SWITCHES = new Set(['--strict-mcp-config']);
const LISTS = new Set(['--tools', '--allowedTools', '--disallowedTools', '--add-dir']);

/** The arguments claude reads as its first message: no flag, and no value of a flag. */
export const positionalsOf = (args: readonly string[]): string[] => {
  const found: string[] = [];
  let taking: 'none' | 'one' | 'list' = 'none';
  for (const [at, arg] of args.entries()) {
    if (arg === '--') return [...found, ...args.slice(at + 1)];
    if (arg.startsWith('-')) {
      const alone = SWITCHES.has(arg) || arg.includes('=');
      taking = alone ? 'none' : LISTS.has(arg) ? 'list' : 'one';
    } else if (taking === 'none') found.push(arg);
    else if (taking === 'one') taking = 'none';
  }
  return found;
};

/** The built-in tools of the session, as `--tools` names them. */
export const toolsOf = (start: ClaudeStart): string[] =>
  valuesOf(start.args, '--tools').flatMap((value) => value.split(/[ ,]+/).filter(Boolean));

const settingsOf = (args: readonly string[], cwd: string): SessionSettings => {
  const given = flagValue(args, '--settings');
  if (given === undefined) return {};
  const text = given.startsWith('{') ? given : readFileSync(resolve(cwd, given), 'utf8');
  return JSON.parse(text) as SessionSettings;
};

const promptOf = (args: readonly string[], cwd: string): string => {
  const files = ['--append-system-prompt-file', '--system-prompt-file'].flatMap((flag) => {
    const file = flagValue(args, flag);
    return file === undefined ? [] : [readFileSync(resolve(cwd, file), 'utf8')];
  });
  const texts = ['--append-system-prompt', '--system-prompt'].flatMap(
    (flag) => flagValue(args, flag) ?? [],
  );
  return [...files, ...texts].join('\n');
};

export interface StartOptions {
  argv?: string[];
  env?: Record<string, string>;
  tty?: boolean;
  platform?: NodeJS.Platform;
  /** Runs while claude runs; its result is claude's exit code, 0 when it gives none. */
  during?: (start: ClaudeStart) => unknown;
  /** The signal of the deadline of the read of GitHub; absent, this machine's. */
  deadline?: BarkeeperShell['deadline'];
}

export const barkeeperSession = (
  fields: Record<string, unknown> = {},
  {
    models,
    // What `claude --version` prints, as recorded in test/fixtures/doctor/answers.json.
    claudeVersion = '2.1.310 (Claude Code)\n',
    issues = [],
    targets = {},
    visibilities,
    login = 'ann',
    instead,
    milestones,
    clock,
    // Whether claude's own login is there; left out, claude cannot be asked.
    loggedIn,
  }: {
    loggedIn?: boolean;
    models?: string;
    claudeVersion?: string;
    /** The Brewery repository's issues on the fake GitHub. */
    issues?: FakeApiIssue[];
    /** The issues of the target repositories there, by `owner/name` in lower case. */
    targets?: Record<string, FakeApiIssue[]>;
    /** Who can read each repository there; one not named is not found. */
    visibilities?: Record<string, FakeApiVisibility>;
    /** The login gh uses. */
    login?: string;
    /** What that GitHub answers in place of its own answer. */
    instead?: (method: string, url: URL) => Instead | undefined;
    /** The milestones of each repository there, by `owner/name` in lower case. */
    milestones?: Record<string, FakeApiMilestone[]>;
    /** The time of each event, edit and comment made there. */
    clock?: () => Date;
  } = {},
) => {
  const dir = makeTempDir('barkeeper-session');
  const brewery = join(dir.path, 'brewery');
  const workRoot = join(dir.path, 'work');
  const home = join(dir.path, 'home');
  const clones = { web: join(dir.path, 'clones', 'web'), api: join(dir.path, 'clones', 'api') };
  for (const folder of [join(brewery, '.foedrum'), home, clones.web, clones.api]) {
    mkdirSync(folder, { recursive: true });
  }
  writeFileSync(
    join(brewery, 'foedrum.jsonc'),
    JSON.stringify({
      brewery: 'Acme/Brewery',
      users: ['ann'],
      ...breweryConfig({
        repositories: {
          'acme/web': repositoryConfig({ alias: 'web' }),
          'acme/api': repositoryConfig({ base: 'develop' }),
        },
        ...fields,
      }),
    }),
  );
  writeFileSync(
    join(brewery, '.foedrum', 'local.jsonc'),
    JSON.stringify({ workRoot, clones: { 'acme/web': clones.web, 'acme/api': clones.api } }),
  );
  if (models !== undefined) writeFileSync(join(brewery, 'models.jsonc'), models);

  // The fake git: each clone's refs of origin move when it is fetched.
  const fetched = new Set<string>();
  const failing = { fetch: new Set<string>(), add: new Set<string>() };
  /** Commits the clones lack until a fetch of a pull request's head, its branch or the sha. */
  const unfetched = new Set<string>();
  const checkouts = new Map<string, Checkout>();
  /** Every checkout ever added, in order. */
  const made: Checkout[] = [];
  const hooks: { onAdd?: () => void } = {};

  const repoAt = (folder: string): 'web' | 'api' | undefined => {
    const at = resolve(folder);
    if (at === resolve(clones.web)) return 'web';
    if (at === resolve(clones.api)) return 'api';
    return undefined;
  };
  /** The branch each clone's last fetch named, which is what its FETCH_HEAD then holds. */
  const fetchHead = new Map<string, string>();
  /** The commit each fetched ref of a pull request brought. */
  const brought = new Map<string, string>();
  const shaOf = (repo: 'web' | 'api', revision: string): string | undefined => {
    const name = revision.replace(/\^\{commit\}$/, '');
    if (/^[0-9a-f]{40}$/.test(name)) return unfetched.has(name) ? undefined : name;
    if (name === 'FETCH_HEAD') {
      const last = fetchHead.get(repo);
      // A fetch of a pull request's head leaves that head there.
      if (last !== undefined && brought.has(last)) return brought.get(last);
      return last === undefined ? undefined : shaOf(repo, `origin/${last}`);
    }
    const remote = /^(?:refs\/remotes\/|remotes\/)?origin\/(.+)$/.exec(name)?.[1];
    const branch = remote ?? name.replace(/^refs\/heads\//, '');
    // A local branch and HEAD stay where they were: only origin's move with a fetch.
    const moved = remote !== undefined && fetched.has(repo);
    if (repo === 'web') {
      if (branch !== 'main' && branch !== 'HEAD') return undefined;
      return moved ? SHAS.webFresh : SHAS.webStale;
    }
    if (branch === 'main') return SHAS.apiMain;
    if (branch !== 'develop' && branch !== 'HEAD') return undefined;
    return moved ? SHAS.apiFresh : SHAS.apiStale;
  };

  const ok = (stdout = '') => ({ exitCode: 0, stdout, stderr: '', output: stdout });
  const fail = (why: string) => ({ exitCode: 128, stdout: '', stderr: why, output: why });

  const github = fakeGitHubApi({
    login,
    issues: { ...targets, 'acme/brewery': issues },
    ...(visibilities === undefined ? {} : { visibilities }),
    ...(instead === undefined ? {} : { instead }),
    ...(milestones === undefined ? {} : { milestones }),
    ...(clock === undefined ? {} : { clock }),
  });
  const gh = ghOver(github.fetch).exec;
  const ghLogin = cannedGhLogin(async (file) => fail(`${file} has no answer`));

  const exec: ExecProcess = async (file, args, options) => {
    if (/(^|[\\/])gh(\.exe)?$/.test(file)) {
      return args[0] === 'api' ? gh(file, args, options) : ghLogin(file, args, options);
    }
    if (/(^|[\\/])claude(\.exe)?$/.test(file) && args.join(' ') === '--version') {
      return ok(claudeVersion);
    }
    if (loggedIn !== undefined && args.join(' ') === 'auth status') {
      return loggedIn ? ok('{}\n') : { exitCode: 1, stdout: '', stderr: '', output: '' };
    }
    if (!/(^|[\\/])git(\.exe)?$/.test(file)) return fail(`${file} has no answer`);
    let cwd = options.cwd ?? brewery;
    let at = 0;
    while (args[at]?.startsWith('-')) {
      if (args[at] === '-C') cwd = resolve(cwd, args[at + 1] ?? '');
      at += args[at] === '-C' || args[at] === '-c' ? 2 : 1;
    }
    const [command, ...rest] = args.slice(at);
    const checkout = checkouts.get(resolve(cwd));
    const repo = repoAt(cwd) ?? (checkout?.repo === 'acme/api' ? 'api' : 'web');
    const words = rest.filter((word) => !word.startsWith('-'));
    switch (command) {
      case 'fetch': {
        if (failing.fetch.has(repo)) return fail('fatal: could not read from remote repository');
        fetched.add(repo);
        const [, refspec = ''] = words;
        const [source = ''] = refspec.replace(/^\+/, '').split(':');
        if (source !== '') fetchHead.set(repo, source.replace(/^refs\/heads\//, ''));
        for (const sha of [...unfetched]) {
          if (words.some((word) => word.includes(sha) || /pull\/\d+\/head|foedrum\//.test(word))) {
            unfetched.delete(sha);
            brought.set(source.replace(/^refs\/heads\//, ''), sha);
          }
        }
        return ok();
      }
      case 'rev-parse': {
        if (rest.includes('--git-common-dir')) return ok(`${cwd}\n`);
        if (rest.includes('--show-toplevel')) return ok(`${cwd}\n`);
        const revision = words.at(-1) ?? 'HEAD';
        const sha = checkout && revision.startsWith('HEAD') ? checkout.sha : shaOf(repo, revision);
        return sha === undefined ? fail(`fatal: bad revision ${revision}`) : ok(`${sha}\n`);
      }
      case 'worktree': {
        const [action, ...given] = rest;
        const places = given.filter((word) => !word.startsWith('-'));
        if (action === 'add') {
          if (failing.add.has(repo)) return fail('fatal: could not create work tree');
          const [path = '', revision = 'HEAD'] = places;
          const sha = shaOf(repo, revision);
          if (sha === undefined) return fail(`fatal: invalid reference: ${revision}`);
          const folder = resolve(cwd, path);
          mkdirSync(folder, { recursive: true });
          writeFileSync(join(folder, '.git'), `gitdir: ${clones[repo]}\n`);
          // A worktree added from no target's clone or checkout is the Brewery's own.
          const own = repoAt(cwd) === undefined && checkout === undefined;
          const added = { path: folder, repo: own ? 'acme/brewery' : `acme/${repo}`, sha };
          checkouts.set(folder, added);
          made.push(added);
          hooks.onAdd?.();
          return ok();
        }
        if (action === 'remove') {
          const folder = resolve(cwd, places.at(-1) ?? '');
          // As git does: a worktree that holds a file of its own goes only by force.
          const forced = given.includes('--force') || given.includes('-f');
          if (
            !forced &&
            existsSync(folder) &&
            readdirSync(folder).some((name) => name !== '.git')
          ) {
            return fail(
              `fatal: '${folder}' contains modified or untracked files, use --force to delete it`,
            );
          }
          rmSync(folder, { recursive: true, force: true });
          checkouts.delete(folder);
          return ok();
        }
        if (action === 'prune') {
          for (const folder of checkouts.keys()) {
            if (!existsSync(folder)) checkouts.delete(folder);
          }
          return ok();
        }
        const own = repoAt(cwd) === undefined && checkout === undefined;
        const listed = [...checkouts.values()]
          .filter((each) => each.repo === (own ? 'acme/brewery' : `acme/${repo}`))
          .map((each) => `worktree ${each.path}\nHEAD ${each.sha}\ndetached\n\n`);
        return ok(listed.join(''));
      }
      case 'checkout':
      case 'reset':
      case 'switch': {
        const sha = words.length > 0 ? shaOf(repo, words.at(-1) ?? '') : undefined;
        if (checkout && sha !== undefined) checkout.sha = sha;
        return ok();
      }
      default:
        return ok();
    }
  };

  const listeners = new Map<string, Set<() => void>>();
  const signals = {
    on(name: NodeJS.Signals, handler: () => void) {
      listeners.set(name, (listeners.get(name) ?? new Set()).add(handler));
    },
    off(name: NodeJS.Signals, handler: () => void) {
      listeners.get(name)?.delete(handler);
    },
    listening: (name: NodeJS.Signals): number => listeners.get(name)?.size ?? 0,
    emit(name: NodeJS.Signals) {
      for (const handler of [...(listeners.get(name) ?? [])]) handler();
    },
  };

  const starts: ClaudeStart[] = [];
  /** `say` and `claude` in the order they happened. */
  const events: string[] = [];
  const said: string[] = [];
  const launched: { program: string; args: readonly string[]; cwd: string; env: unknown }[] = [];

  const run = async ({
    argv = ['barkeeper'],
    env = {},
    tty = true,
    platform = process.platform,
    during,
    deadline,
  }: StartOptions = {}) =>
    cliFromCheckout(argv, brewery, {
      exec,
      resolve: (name) => (name === 'gh' ? MADE_UP_GH : `/made-up/bin/${name}`),
      denylist: noDenylist,
      user: () => 'ann',
      env: { PATH: '/made-up/bin', HOME: home, ...env },
      barkeeper: {
        platform,
        home,
        tty,
        signals,
        ...(deadline === undefined ? {} : { deadline }),
        say: (line) => {
          said.push(line);
          events.push(line);
        },
        claude: async (program, args, cwd, given) => {
          events.push('claude');
          const start: ClaudeStart = {
            program,
            args: [...args],
            cwd,
            env: { ...given },
            settings: settingsOf(args, cwd),
            prompt: promptOf(args, cwd),
            checkouts: [...checkouts.values()].filter((each) => existsSync(each.path)),
          };
          starts.push(start);
          const code = await during?.(start);
          return typeof code === 'number' ? code : 0;
        },
        launch: async (program, args, options) => {
          launched.push({ program, args, cwd: options.cwd, env: options.env });
          return { exitCode: 0, stderr: '' };
        },
      },
    });

  return {
    root: dir.path,
    brewery,
    workRoot,
    home,
    clones,
    checkouts,
    made,
    failing,
    unfetched,
    hooks,
    signals,
    github,
    exec,
    starts,
    events,
    said,
    launched,
    run,
    /** Runs `foedrum <argv>` in the Brewery with the environment `env`, as the session does. */
    command: (argv: string[], env: NodeJS.ProcessEnv) =>
      cliFromCheckout(argv, brewery, {
        exec,
        resolve: (name) => (name === 'gh' ? MADE_UP_GH : `/made-up/bin/${name}`),
        denylist: noDenylist,
        user: () => 'ann',
        env,
      }),
    /** Runs `foedrum barkeeper` and gives what claude was started with, which must be once. */
    open: async (options: StartOptions = {}): Promise<ClaudeStart> => {
      const before = starts.length;
      const result = await run(options);
      assert.equal(
        starts.length,
        before + 1,
        `claude was not started once: ${result.stdout}${result.stderr}`,
      );
      return starts[before] as ClaudeStart;
    },
    remove: () => dir.remove(),
  };
};

export type BarkeeperSession = ReturnType<typeof barkeeperSession>;
