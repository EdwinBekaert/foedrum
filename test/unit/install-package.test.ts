// `npm run install:package`: which run of CI it takes a package from, what it refuses, and the gh,
// tar and npm commands it makes. A fake machine answers them: gh from a made-up list of CI's runs
// as GitHub's API lists them, tar and npm from small files in a scratch checkout. A downloaded
// "tarball" holds only the commit it was packed from. No process starts.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, join, parse, relative, resolve } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { installPackage } from '../../scripts/install-package/core.ts';
import type { RunProcess } from '../../scripts/process-runner.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const REPO = 'EdwinBekaert/foedrum';
const TARBALL = 'foedrum-0.0.0.tgz';

const PASSED = 'a1'.repeat(20);
const OLDER = 'b2'.repeat(20);
const FAILED = 'c3'.repeat(20);
const RUNNING = 'd4'.repeat(20);
const NEWER = 'e5'.repeat(20);
const short = (sha: string): string => sha.slice(0, 7);

/** A run of CI and its `ci-ok` job; `absent` is a run that lists no such job yet. */
interface CiRun {
  sha: string;
  event?: string;
  branch?: string;
  conclusion?: string | null;
  ciOk?: 'success' | 'failure' | 'skipped' | 'running' | 'absent';
  artifact?: 'kept' | 'expired' | 'none';
  /** The commit inside the run's tarball, when it is not the run's own. */
  packed?: string;
}

interface Call {
  tool: string;
  args: string[];
  cwd: string;
}

type Entry = { call: Call } | { line: string };

interface Machine {
  /** CI's runs, the newest first, as GitHub lists them. */
  runs: CiRun[];
  /** The tool's own words when a command of this kind fails. */
  fails?: { gh?: string; download?: string; npm?: string };
  /** npm leaves the installed package as it was. */
  keeps?: boolean;
}

const ok = (output = '') => ({ exitCode: 0, output });
const failure = (output: string) => ({ exitCode: 1, output: `${output}\n` });

/** `--name=value` as the two arguments it stands for. */
const spread = (args: readonly string[]): string[] =>
  args.flatMap((arg) => {
    const [, flag, value] = /^(--[a-z-]+)=(.*)$/.exec(arg) ?? [];
    return flag === undefined || value === undefined ? [arg] : [flag, value];
  });

/** The value of the first of `flags` in `args`. */
const flagOf = (args: readonly string[], ...flags: string[]): string | undefined => {
  const given = spread(args);
  const at = given.findIndex((arg) => flags.includes(arg));
  return at === -1 ? undefined : given[at + 1];
};

const API_VALUE_FLAGS = [
  '--hostname',
  '--method',
  '-X',
  '--header',
  '-H',
  '--field',
  '-F',
  '--raw-field',
  '-f',
];
const FIELD_FLAGS = ['--field', '-F', '--raw-field', '-f'];

/** The endpoint of a `gh api` call and its fields, or undefined for a flag the fake cannot do. */
const apiCall = (args: readonly string[]): { endpoint: string; fields: string[] } | undefined => {
  const given = spread(args.slice(1));
  let endpoint = '';
  const fields: string[] = [];
  for (let at = 0; at < given.length; at++) {
    const arg = given[at] ?? '';
    if (API_VALUE_FLAGS.includes(arg)) {
      at++;
      if (FIELD_FLAGS.includes(arg)) fields.push(given[at] ?? '');
    } else if (arg.startsWith('-')) return undefined;
    else endpoint = arg;
  }
  return { endpoint, fields };
};

const jobsOf = ({ ciOk = 'success' }: CiRun) => [
  { id: 1, name: 'check (ubuntu-latest)', status: 'completed', conclusion: 'success' },
  { id: 2, name: 'check (macos-latest)', status: 'completed', conclusion: 'cancelled' },
  { id: 3, name: 'package / package (ubuntu-latest)', status: 'completed', conclusion: 'success' },
  ...(ciOk === 'absent'
    ? []
    : [
        ciOk === 'running'
          ? { id: 4, name: 'ci-ok', status: 'in_progress', conclusion: null }
          : { id: 4, name: 'ci-ok', status: 'completed', conclusion: ciOk },
      ]),
];

describe('installPackage', () => {
  let checkout: TempDir;
  let events: Entry[];
  beforeEach(() => {
    checkout = makeTempDir('install-package');
    events = [];
  });
  afterEach(() => checkout.remove());

  const globalModules = () => join(checkout.path, 'global', 'node_modules');
  const installedFile = () => join(globalModules(), 'foedrum', 'dist', 'commit.json');

  /** A package of `commit` installed globally before the script runs. */
  const installedBefore = (commit: string): void => {
    mkdirSync(join(globalModules(), 'foedrum', 'dist'), { recursive: true });
    writeFileSync(installedFile(), JSON.stringify({ commit }));
  };
  const installed = (): unknown =>
    existsSync(installedFile()) ? JSON.parse(readFileSync(installedFile(), 'utf8')) : undefined;

  const artifactsOf = (run: CiRun, id: number) =>
    run.artifact === 'none'
      ? []
      : [
          {
            id: id + 1000,
            name: `foedrum-${run.sha}`,
            expired: run.artifact === 'expired',
            workflow_run: { id, head_branch: run.branch ?? 'main', head_sha: run.sha },
          },
        ];

  /** GitHub's answer to `gh api`, for Foedrum's repository only. */
  const api = (runs: CiRun[], args: readonly string[]) => {
    const call = apiCall(args);
    if (call === undefined) return failure('the fake gh answers plain JSON, one page at a time');
    const [path = '', query = ''] = call.endpoint.replace(/^\//, '').split('?');
    const asked = new URLSearchParams([query, ...call.fields].filter(Boolean).join('&'));
    const prefix = `repos/${REPO}/`;
    const rest = path.startsWith(prefix) ? path.slice(prefix.length) : '';
    const numbered = runs.map((run, at) => ({ run, id: 100 + at }));
    const commit = /^commits\/([0-9a-f]+)$/.exec(rest)?.[1];
    if (commit !== undefined) {
      // A full commit is one of main's whether or not CI ran for it.
      const found =
        commit.length === 40 ? { sha: commit } : runs.find(({ sha }) => sha.startsWith(commit));
      return found === undefined
        ? failure(`gh: No commit found for SHA: ${commit} (HTTP 422)`)
        : ok(JSON.stringify({ sha: found.sha }));
    }
    if (/^actions\/(workflows\/ci\.yml\/)?runs$/.test(rest)) {
      const listed = numbered
        .map(({ run, id }) => ({
          id,
          name: 'CI',
          path: '.github/workflows/ci.yml',
          head_sha: run.sha,
          head_branch: run.branch ?? 'main',
          event: run.event ?? 'push',
          status: run.conclusion === null ? 'in_progress' : 'completed',
          conclusion: run.conclusion === undefined ? 'success' : run.conclusion,
        }))
        .filter(
          (run) =>
            (asked.get('branch') ?? run.head_branch) === run.head_branch &&
            (asked.get('event') ?? run.event) === run.event &&
            (asked.get('head_sha') ?? run.head_sha) === run.head_sha &&
            [null, run.status, run.conclusion].includes(asked.get('status')),
        );
      const size = Math.min(100, Number(asked.get('per_page') ?? '30'));
      const page = Number(asked.get('page') ?? '1');
      const shown = listed.slice((page - 1) * size, page * size);
      return ok(JSON.stringify({ total_count: listed.length, workflow_runs: shown }));
    }
    const [, id, list] = /^actions\/runs\/(\d+)\/(jobs|artifacts)$/.exec(rest) ?? [];
    const one = numbered.find((each) => String(each.id) === id);
    if (one !== undefined && list === 'jobs') {
      return ok(JSON.stringify({ jobs: jobsOf(one.run) }));
    }
    if (one !== undefined && list === 'artifacts') {
      return ok(JSON.stringify({ artifacts: artifactsOf(one.run, one.id) }));
    }
    if (rest === 'actions/artifacts') {
      const all = numbered
        .flatMap(({ run, id }) => artifactsOf(run, id))
        .filter(({ name }) => (asked.get('name') ?? name) === name);
      return ok(JSON.stringify({ total_count: all.length, artifacts: all }));
    }
    return failure('gh: Not Found (HTTP 404)');
  };

  /** `gh run download`: the run's artifact, unpacked into the folder. */
  const download = (runs: CiRun[], args: readonly string[], cwd: string) => {
    const id = args.find((arg) => /^\d+$/.test(arg));
    const run = runs[Number(id) - 100];
    const name = flagOf(args, '--name', '-n');
    if (run === undefined || name !== `foedrum-${run.sha}` || (run.artifact ?? 'kept') !== 'kept') {
      return failure('no valid artifacts found to download');
    }
    const folder = resolve(cwd, flagOf(args, '--dir', '-D') ?? '.');
    const file = join(folder, TARBALL);
    if (existsSync(file)) return failure(`error downloading ${name}: ${file} already exists`);
    mkdirSync(folder, { recursive: true });
    writeFileSync(file, run.packed ?? run.sha);
    return ok();
  };

  const machine =
    ({ runs, fails = {}, keeps = false }: Machine): RunProcess =>
    async (file, args, cwd) => {
      const tool = parse(file).name.toLowerCase();
      events.push({ call: { tool, args: [...args], cwd } });
      if (tool === 'gh' && args[0] === 'api') {
        return fails.gh === undefined ? api(runs, args) : failure(fails.gh);
      }
      if (tool === 'gh' && args[0] === 'run' && args[1] === 'download') {
        return fails.download === undefined ? download(runs, args, cwd) : failure(fails.download);
      }
      const archive = args.find((arg) => arg.endsWith('.tgz'));
      if (tool === 'tar' && archive !== undefined && args.includes('package/dist/commit.json')) {
        const commit = readFileSync(resolve(cwd, archive), 'utf8');
        return ok(JSON.stringify({ commit }));
      }
      const global = args.includes('--global') || args.includes('-g');
      if (tool === 'npm' && global && args.includes('root')) return ok(`${globalModules()}\n`);
      if (
        tool === 'npm' &&
        global &&
        archive &&
        args.some((arg) => ['install', 'i'].includes(arg))
      ) {
        if (fails.npm !== undefined) return failure(fails.npm);
        if (!keeps) installedBefore(readFileSync(resolve(cwd, archive), 'utf8'));
        return ok('added 2 packages in 1s\n');
      }
      return failure(`the fake machine cannot run ${tool} ${args.join(' ')}`);
    };

  const install = (args: string[], given: Machine) =>
    installPackage(args, {
      run: machine(given),
      out: (line) => events.push({ line }),
      root: checkout.path,
    });

  const calls = (): Call[] => events.flatMap((event) => ('call' in event ? [event.call] : []));
  const lines = (): string[] => events.flatMap((event) => ('line' in event ? [event.line] : []));
  const said = (): string => lines().join('\n');
  const downloads = () =>
    calls().filter(({ tool, args }) => tool === 'gh' && args[1] === 'download');
  /** The folder a `gh run download` call puts the artifact in. */
  const folderOf = (call: Call | undefined): string =>
    resolve(call?.cwd ?? '', flagOf(call?.args ?? [], '--dir', '-D') ?? '.');
  const npmInstalls = () =>
    calls().filter(({ tool, args }) => tool === 'npm' && args.some((arg) => arg.endsWith('.tgz')));
  const npmCalls = () => calls().filter(({ tool }) => tool === 'npm');
  /** A line that holds both the commit, short or full, and `words`. */
  const assertLine = (commit: string, words: RegExp): void => {
    assert.ok(
      lines().some((line) => line.includes(short(commit)) && words.test(line)),
      `no line says ${words} of ${short(commit)}:\n${said()}`,
    );
  };

  describe('the package of a commit', () => {
    const passed: Machine = { runs: [{ sha: PASSED }] };

    it('with no commit named is the newest that passed, and each newer one is named with why', async () => {
      const code = await install([], {
        runs: [
          { sha: FAILED, ciOk: 'failure', conclusion: 'failure' },
          { sha: RUNNING, ciOk: 'running', conclusion: null },
          { sha: PASSED },
          { sha: OLDER },
        ],
      });
      assert.equal(code, 0, said());
      assert.deepEqual(installed(), { commit: PASSED });
      assertLine(FAILED, /ci-ok/);
      assertLine(RUNNING, /not (yet )?finished|still running/i);
    });

    it('with no commit named passes over a newer one whose package is not kept yet, and says why', async () => {
      const code = await install([], {
        runs: [{ sha: NEWER, artifact: 'none' }, { sha: PASSED }],
      });
      assert.equal(code, 0, said());
      assert.deepEqual(installed(), { commit: PASSED });
      assertLine(NEWER, /missing|no package|not (yet )?kept|no artifact/i);
    });

    it('with no commit named is found as the 30th newest run, behind 29 that did not pass', async () => {
      const failed = Array.from({ length: 29 }, (_, at) => ({
        sha: at.toString(16).padStart(2, '0').repeat(20),
        ciOk: 'failure' as const,
      }));
      const code = await install([], { runs: [...failed, { sha: PASSED }] });
      assert.equal(code, 0, said());
      assert.deepEqual(installed(), { commit: PASSED });
    });

    it('is found when ci-ok is the 100th job of its run, the last one a page can hold', async () => {
      const others = Array.from({ length: 96 }, (_, at) => ({
        id: 10 + at,
        name: `check (${at})`,
        status: 'completed',
        conclusion: 'success',
      }));
      const jobs = [...others, ...jobsOf({ sha: PASSED })];
      const answered = machine(passed);
      // GitHub answers one page of a run's jobs: `per_page` of them, 30 unasked, at most 100.
      const run: RunProcess = async (file, args, cwd) => {
        const endpoint = args.find((arg) => /\/jobs(\?|$)/.test(arg));
        if (endpoint === undefined) return answered(file, args, cwd);
        const size = Number(new URLSearchParams(endpoint.split('?')[1]).get('per_page') ?? '30');
        return ok(JSON.stringify({ jobs: jobs.slice(0, Math.min(100, size)) }));
      };
      const code = await installPackage([PASSED], {
        run,
        out: (line) => events.push({ line }),
        root: checkout.path,
      });
      assert.equal(code, 0, said());
      assert.deepEqual(installed(), { commit: PASSED });
    });

    it('is the one of a full commit named, also when it is older than the installed one', async () => {
      installedBefore(NEWER);
      const code = await install([OLDER], { runs: [{ sha: NEWER }, { sha: OLDER }] });
      assert.equal(code, 0, said());
      assert.deepEqual(installed(), { commit: OLDER });
    });

    it('is the one of a commit named by its first 7 characters', async () => {
      const code = await install([short(OLDER)], { runs: [{ sha: NEWER }, { sha: OLDER }] });
      assert.equal(code, 0, said());
      assert.deepEqual(installed(), { commit: OLDER });
    });

    it('is found for a named commit that more than 100 newer runs of main came after', async () => {
      const newer = Array.from({ length: 120 }, (_, at) => ({
        sha: at.toString(16).padStart(2, '0').repeat(20),
      }));
      const code = await install([OLDER], { runs: [...newer, { sha: OLDER }] });
      assert.equal(code, 0, said());
      assert.deepEqual(installed(), { commit: OLDER });
    });

    it('a run without its macOS jobs still gives a package when ci-ok passed', async () => {
      const code = await install([PASSED], {
        runs: [{ sha: PASSED, conclusion: 'cancelled', ciOk: 'success' }],
      });
      assert.equal(code, 0, said());
      assert.deepEqual(installed(), { commit: PASSED });
    });

    it('is downloaded again after an earlier install left its download behind', async () => {
      assert.equal(await install([PASSED], passed), 0, said());
      assert.equal(await install([PASSED], passed), 0, said());
      assert.equal(npmInstalls().length, 2);
    });

    it("is downloaded into the checkout's .foedrum/tmp folder", async () => {
      assert.equal(await install([PASSED], passed), 0, said());
      const [call] = downloads();
      assert.ok(call, said());
      const folder = folderOf(call);
      const within = relative(join(checkout.path, '.foedrum', 'tmp'), folder);
      assert.ok(!within.startsWith('..') && !isAbsolute(within), folder);
    });

    it('has its commit read by tar in the folder it lies in, by its bare name, before npm', async () => {
      assert.equal(await install([PASSED], passed), 0, said());
      const tar = calls().findIndex(({ tool }) => tool === 'tar');
      const read = calls()[tar];
      assert.ok(read, said());
      // A full path with a drive letter would read as a remote host to the tar of Git Bash.
      const archive = read.args.find((arg) => arg.endsWith('.tgz')) ?? '';
      assert.equal(archive, TARBALL);
      assert.equal(basename(archive), archive);
      assert.equal(resolve(read.cwd), folderOf(downloads()[0]));
      assert.ok(tar < calls().findIndex((each) => each === npmInstalls()[0]), said());
    });

    it('is installed globally from the file gh downloaded, with install scripts off', async () => {
      assert.equal(await install([PASSED], passed), 0, said());
      const [call, ...more] = npmInstalls();
      assert.ok(call, said());
      assert.deepEqual(more, []);
      assert.ok(call.args.includes('--global') || call.args.includes('-g'), call.args.join(' '));
      assert.ok(spread(call.args).includes('--ignore-scripts'), call.args.join(' '));
      const file = call.args.find((arg) => arg.endsWith('.tgz')) ?? '';
      assert.equal(resolve(call.cwd, file), join(folderOf(downloads()[0]), TARBALL));
    });

    it('has the commit of the installed package read after npm ends, and printed', async () => {
      assert.equal(await install([PASSED], passed), 0, said());
      const npm = events.findIndex((event) => 'call' in event && event.call === npmInstalls()[0]);
      assert.ok(npm >= 0, said());
      assert.ok(
        events.slice(npm).some((event) => 'line' in event && event.line.includes(short(PASSED))),
        said(),
      );
    });

    it('fails when the installed package is not of the commit asked for', async () => {
      installedBefore(OLDER);
      const code = await install([PASSED], { ...passed, keeps: true });
      assert.equal(code, 1, said());
      assert.equal(npmInstalls().length, 1);
      assert.match(said(), new RegExp(short(OLDER)));
    });

    it('is asked of github.com and Foedrum by every gh call', async () => {
      for (const args of [[], [short(PASSED)]]) {
        events = [];
        assert.equal(await install(args, passed), 0, said());
        const gh = calls().filter(({ tool }) => tool === 'gh');
        assert.ok(gh.length >= 2 && downloads().length === 1, said());
        for (const call of gh) {
          const shown = call.args.join(' ');
          if (call.args[0] === 'api') {
            // The host and the repository on the command line win over GH_HOST, GH_REPO and
            // the checkout's origin, which `{owner}` and `{repo}` would be filled from.
            assert.equal(flagOf(call.args, '--hostname'), 'github.com', shown);
            const endpoint = apiCall(call.args)?.endpoint ?? '';
            assert.ok(endpoint.replace(/^\//, '').startsWith(`repos/${REPO}/`), shown);
            assert.doesNotMatch(endpoint, /[{}]/, shown);
          } else {
            assert.equal(flagOf(call.args, '--repo', '-R'), `github.com/${REPO}`, shown);
          }
        }
      }
    });
  });

  describe('what is refused', () => {
    /** Refused with nothing downloaded and npm never run. */
    const assertNothingFetched = (code: number): void => {
      assert.equal(code, 1, said());
      assert.deepEqual(downloads(), []);
      assert.deepEqual(npmCalls(), []);
    };

    it('a package of a run whose ci-ok failed is refused', async () => {
      const code = await install([FAILED], {
        runs: [{ sha: FAILED, ciOk: 'failure', conclusion: 'failure' }, { sha: PASSED }],
      });
      assertNothingFetched(code);
      assertLine(FAILED, /ci-ok/);
    });

    for (const [what, run, why] of [
      ['ci-ok was skipped', { ciOk: 'skipped' }, /ci-ok/],
      [
        'ci-ok has not finished',
        { ciOk: 'running', conclusion: null },
        /ci-ok.*(not (yet )?finished|still running)/i,
      ],
      [
        'run lists no ci-ok job yet',
        { ciOk: 'absent', conclusion: null },
        /ci-ok.*(not (yet )?finished|still running)/i,
      ],
    ] as const) {
      it(`a named commit whose ${what} is refused`, async () => {
        const code = await install([RUNNING], {
          runs: [{ sha: RUNNING, ...run }, { sha: PASSED }],
        });
        assertNothingFetched(code);
        assertLine(RUNNING, why);
      });
    }

    for (const [what, runs] of [
      ['no CI run at all', [{ sha: PASSED }]],
      [
        'only a run of a pull request from a branch named main',
        [{ sha: NEWER, event: 'pull_request' }, { sha: PASSED }],
      ],
      [
        'only a run of a push to another branch',
        [{ sha: NEWER, branch: 'feature' }, { sha: PASSED }],
      ],
    ] as const) {
      it(`a named commit with ${what} is refused, as with no CI run of a push to main`, async () => {
        const code = await install([NEWER], { runs: [...runs] });
        assertNothingFetched(code);
        assertLine(NEWER, /push to main|CI run/i);
      });
    }

    it('a run of a pull request or of another branch is never chosen, even with the artifact', async () => {
      const code = await install([], {
        runs: [
          { sha: NEWER, event: 'pull_request' },
          { sha: RUNNING, branch: 'feature' },
          { sha: PASSED },
        ],
      });
      assert.equal(code, 0, said());
      assert.deepEqual(installed(), { commit: PASSED });
      assert.equal(downloads().length, 1);
    });

    it('any package when no run of main passed ci-ok', async () => {
      const code = await install([], {
        runs: [{ sha: FAILED, ciOk: 'failure', conclusion: 'failure' }],
      });
      assertNothingFetched(code);
      assertLine(FAILED, /ci-ok/);
    });

    for (const artifact of ['expired', 'none'] as const) {
      const what = artifact === 'expired' ? 'has expired' : 'is missing';
      it(`a named commit whose package ${what} is refused in one line that says so`, async () => {
        const code = await install([PASSED], { runs: [{ sha: PASSED, artifact }] });
        assert.equal(code, 1, said());
        assert.deepEqual(npmCalls(), []);
        assertLine(PASSED, /expired|missing|no package|not kept|no longer kept|no artifact/i);
      });
    }

    it('a tarball that names another commit than the chosen run, before npm installs it', async () => {
      const code = await install([PASSED], { runs: [{ sha: PASSED, packed: OLDER }] });
      assert.equal(code, 1, said());
      assert.ok(
        calls().some(({ tool }) => tool === 'tar'),
        said(),
      );
      assert.deepEqual(npmInstalls(), []);
      assert.equal(installed(), undefined);
      assert.match(said(), new RegExp(short(OLDER)));
    });

    for (const [what, args] of [
      ['6 hex characters', [PASSED.slice(0, 6)]],
      ['41 hex characters', [`${PASSED}a`]],
      ['a letter that is not hex', [`${PASSED.slice(0, 7)}g`]],
      ['a path after hex characters', [`${PASSED.slice(0, 7)}/../x`]],
      ['an option', ['--repo=someone/else']],
      ['a second argument', [PASSED, OLDER]],
    ] as const) {
      it(`${what}, before gh runs`, async () => {
        const code = await install([...args], { runs: [{ sha: PASSED }, { sha: OLDER }] });
        assert.equal(code, 1, said());
        assert.deepEqual(calls(), []);
        assert.notEqual(said(), '');
      });
    }
  });

  describe('a tool that fails', () => {
    for (const [what, fails, reason] of [
      ['gh api', { gh: 'gh: Bad credentials (HTTP 401)' }, /Bad credentials \(HTTP 401\)/],
      [
        'gh run download',
        { download: 'error downloading: unexpected EOF' },
        /error downloading: unexpected EOF/,
      ],
      ['npm', { npm: 'npm error code EACCES' }, /npm error code EACCES/],
    ] as const) {
      it(`ends the script with exit code 1 and the reason of ${what}`, async () => {
        // The commit asked for is installed already, so the read of the installed commit cannot
        // fail the run: only the tool's own exit code can.
        installedBefore(PASSED);
        assert.equal(await install([PASSED], { runs: [{ sha: PASSED }], fails }), 1, said());
        assert.match(said(), reason);
      });
    }
  });
});
