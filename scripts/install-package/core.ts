// Finds the CI package of a commit of main whose ci-ok passed, checks the commit it names, and
// installs it globally with npm; gh, tar and npm run through the injected runner. What it installs
// runs as foedrum, so only a run of a push to main of Foedrum's own repository on github.com is
// ever taken (docs/design/delivery.md).

import { readdirSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { COMMIT_FILE, commitIn, FOEDRUM_REPOSITORY } from '../../src/cli/package-behind.ts';
import { parseJson } from '../../src/formats/json.ts';
import { messageOf } from '../../src/platform/errors.ts';
import { whyKilled } from '../../src/platform/processes.ts';
import { removeTree } from '../../src/platform/remove.ts';
import { CommitSha } from '../../src/schemas/store.ts';
import { z } from '../../src/schemas/zod.ts';
import { parseJobs } from '../ci-ok/core.ts';
import type { RunProcess } from '../process-runner.ts';

export interface InstallOptions {
  run: RunProcess;
  out: (line: string) => void;
  /** The checkout the script runs from; its downloads go under `.foedrum/tmp/`. */
  root: string;
  /** Stops the running gh, tar or npm call. */
  signal?: AbortSignal;
}

/** A call that never answers must not hold the script; a global install is the slowest one. */
const CALL_TIMEOUT_MS = 300_000;
/** How many of the newest runs are looked through for a package when no commit is named. */
const NEWEST_RUNS = 30;
const COMMIT_ARGUMENT = /^[0-9a-f]{7,40}$/i;

const Commit = z.object({ sha: CommitSha });
// The query asks for these already: an answer that holds any other run is refused whole.
const Runs = z.object({
  workflow_runs: z.array(
    z.object({
      id: z.number().int().positive(),
      head_sha: CommitSha,
      event: z.literal('push'),
      head_branch: z.literal('main'),
    }),
  ),
});
const Artifacts = z.object({
  artifacts: z.array(z.object({ name: z.string(), expired: z.boolean() })),
});

/** The name the keeping job of ci.yml stores the package of `sha` under. */
const artifactOf = (sha: string): string => `foedrum-${sha}`;

/** What one install does with its machine. */
const installer = ({ run, out, root, signal }: InstallOptions) => {
  /** What `file` printed; throws with the tool's own words, or why it was killed. */
  const printed = async (file: string, args: string[], cwd = root): Promise<string> => {
    const done = await run(file, args, cwd, { timeoutMs: CALL_TIMEOUT_MS, signal });
    if (done.exitCode !== 0) {
      const why = whyKilled(done.killed, CALL_TIMEOUT_MS) ?? done.output.trim();
      throw new Error(`${file} ${args[0]} failed: ${why}`);
    }
    return done.output;
  };

  // The host and the repository are written out, so neither GH_HOST, GH_REPO nor the checkout's
  // origin chooses where the package comes from.
  const api = async (path: string): Promise<unknown> =>
    parseJson(
      await printed('gh', [
        'api',
        '--hostname',
        'github.com',
        `repos/${FOEDRUM_REPOSITORY}/${path}`,
      ]),
    );

  const runsOfMain = async (query: string) =>
    Runs.parse(await api(`actions/workflows/ci.yml/runs?branch=main&event=push&${query}`))
      .workflow_runs;

  /** Why the run `id` of `sha` gives no package; nothing when it does. */
  const refusalOf = async (id: number, sha: string): Promise<string | undefined> => {
    // ci-ok's own result, not the run's, which is no success when a macOS job got no runner.
    const jobs = parseJobs(await api(`actions/runs/${id}/jobs?per_page=100`));
    const ciOk = jobs.find(({ name }) => name === 'ci-ok');
    if (ciOk === undefined || ciOk.conclusion === null) return 'its ci-ok has not finished';
    if (ciOk.conclusion !== 'success') return `its ci-ok ended ${ciOk.conclusion}`;
    const name = artifactOf(sha);
    const { artifacts } = Artifacts.parse(await api(`actions/runs/${id}/artifacts?name=${name}`));
    const kept = artifacts.find((artifact) => artifact.name === name);
    if (kept === undefined) return `its package is missing: the run keeps no artifact ${name}`;
    return kept.expired ? 'its package has expired' : undefined;
  };

  /** The run of the commit that starts with `asked`. */
  const named = async (asked: string) => {
    const { sha } = Commit.parse(await api(`commits/${asked}`));
    // GitHub reads a branch or a tag of that name before a commit.
    if (!sha.startsWith(asked)) throw new Error(`GitHub reads ${asked} as ${sha}, another commit`);
    const [found] = await runsOfMain(`head_sha=${sha}&per_page=1`);
    if (found === undefined) throw new Error(`${sha} has no CI run of a push to main`);
    const refusal = await refusalOf(found.id, sha);
    if (refusal !== undefined) throw new Error(`${sha} is refused: ${refusal}`);
    return found;
  };

  /** The newest run that gives a package, each newer one named with why it does not. */
  const newest = async () => {
    for (const found of await runsOfMain(`per_page=${NEWEST_RUNS}`)) {
      const refusal = await refusalOf(found.id, found.head_sha);
      if (refusal === undefined) return found;
      out(`passed over ${found.head_sha}: ${refusal}`);
    }
    throw new Error(`none of the newest ${NEWEST_RUNS} CI runs of pushes to main gives a package`);
  };

  /** Downloads the run's package and gives the tarball, checked to name the run's commit. */
  const download = async (id: number, sha: string): Promise<string> => {
    const folder = join(root, '.foedrum', 'tmp', 'install-package');
    // gh refuses to write over a file that is there already.
    await removeTree(folder);
    await printed('gh', [
      'run',
      'download',
      String(id),
      '--repo',
      `github.com/${FOEDRUM_REPOSITORY}`,
      '--name',
      artifactOf(sha),
      '--dir',
      folder,
    ]);
    const tarball = readdirSync(folder).find((name) => name.endsWith('.tgz'));
    if (tarball === undefined) throw new Error(`the package of ${sha} holds no tarball`);
    // By its bare name: the tar of Git Bash reads a path with a drive letter as a remote host.
    const commit = commitIn(
      await printed('tar', ['-xOf', tarball, `package/${COMMIT_FILE}`], folder),
    );
    if (commit !== sha) {
      throw new Error(
        `the package of ${sha} names ${commit ?? 'no commit'}, so it is not installed`,
      );
    }
    return join(folder, tarball);
  };

  /** The commit of the package npm has installed globally. */
  const installedCommit = async (): Promise<string | undefined> => {
    const answer = await printed('npm', ['root', '--global']);
    // npm's warnings come in the same output, and none of them is a path.
    const modules = answer
      .split(/\r?\n/)
      .map((line) => line.trim())
      .findLast((line) => isAbsolute(line));
    if (modules === undefined) throw new Error(`npm root --global named no folder: ${answer}`);
    return commitIn(readFileSync(join(modules, 'foedrum', COMMIT_FILE), 'utf8'));
  };

  return async (asked: string | undefined): Promise<void> => {
    const { id, head_sha: sha } = await (asked === undefined ? newest() : named(asked));
    const tarball = await download(id, sha);
    // npm reads no project .npmrc for a global install, so scripts are turned off here.
    await printed('npm', ['install', '--global', '--ignore-scripts', tarball]);
    // Every CI package has the same version, so only the commit shows what npm left installed.
    const commit = await installedCommit();
    if (commit !== sha) {
      throw new Error(
        `npm ended, but the installed package is of ${commit ?? 'no commit'}, not ${sha}`,
      );
    }
    out(`installed the package of ${commit}: restart serve to run it`);
  };
};

/** Installs what `args` (the command line after the script) asks for; the exit code. */
export const installPackage = async (
  args: readonly string[],
  options: InstallOptions,
): Promise<number> => {
  const [asked, ...more] = args;
  // Checked before it reaches gh's arguments and a path of the API.
  if (more.length > 0 || (asked !== undefined && !COMMIT_ARGUMENT.test(asked))) {
    options.out('usage: npm run install:package -- [<commit>], 7 to 40 hex characters');
    return 1;
  }
  try {
    await installer(options)(asked?.toLowerCase());
    return 0;
  } catch (error) {
    options.out(messageOf(error));
    return 1;
  }
};
