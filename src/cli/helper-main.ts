// `foedrum helper` on the real machine: a claude session of its own that reads, searches and
// answers one question (docs/design/humans/barkeeper.md).

import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve as pathOf } from 'node:path';
import { barkeeperEnv, helperSettings, SHIPPED_DOCS } from '../brewers/barkeeper-session.ts';
import { helperArgs } from '../brewers/claude/command.ts';
import { helperResult } from '../brewers/claude/helper-result.ts';
import { CLAUDE_FORCED_ENV } from '../brewers/claude/login.ts';
import { barkeeperClass } from '../engine/barkeeper.ts';
import { brewerBaseEnv } from '../engine/brewer-env.ts';
import { FOEDRUM_DEFAULTS, loadBrewery } from '../engine/brewery-files.ts';
import { helperPlacePath, helpersFolder } from '../engine/helper-places.ts';
import { type FileLock, takeFileLock } from '../platform/file-lock.ts';
import { pathInside, samePath } from '../platform/paths.ts';
import { type ExecResult, execProcess, stopOnSignals, whyKilled } from '../platform/processes.ts';
import { removeTree } from '../platform/remove.ts';
import { BrewerFrontmatter } from '../schemas/brewer.ts';
import type { BreweryConfig } from '../schemas/brewery-config.ts';
import type { HelperCommand } from '../schemas/commands.ts';
import type { Usage } from '../schemas/events.ts';
import { durationMs } from '../schemas/primitives.ts';
import { type DocResult, readDoc } from '../schemas/read.ts';
import { repoFolder } from '../workspace/attempt-worktrees.ts';
import { headsOf, isSessionFolder, SESSION_FOLDER } from '../workspace/barkeeper-checkouts.ts';
import {
  type BarkeeperRun,
  modelAndEffort,
  NO_CLAUDE,
  NO_WORK_ROOT,
  sessionFiles,
  shellOf,
  writeSettings,
} from './barkeeper-main.ts';
import { done, failed } from './command-parts.ts';
import { heldAsData } from './hand-steps.ts';
import { printable } from './printable.ts';
import type { CliResult } from './run.ts';
import { readBreweryConfig, workRootOfFiles } from './serve-config.ts';
import { listenWhileServing } from './serve-shell.ts';
import { dataTag } from './talk-commands.ts';

export interface HelperRun extends Omit<BarkeeperRun, 'newWindow'> {
  /** Runs `foedrum <argv>` as the Barkeeper, for the command a `--with` names. */
  read: (argv: string[]) => Promise<CliResult>;
}

export interface Helped {
  reply: CliResult;
  /** What the helper's session took, when its claude said so. */
  usage?: Usage;
}

const DEFAULT_HELPERS = 2;
/** How often a helper that waits for a place looks again. */
const PLACE_WAIT_MS = 1000;
// A log or a diff grows with the Brewery, and a helper's context does not.
const MOST_OUTPUT = 100_000;

// Here, so no brewer file of a Brewery can leave it out.
const ASKED_FOR = 'Name the files and lines your answer rests on.';

const no = (line: string): Helped => ({ reply: failed('helper', line) });

const wordsOf = (command: string): string[] => command.split(/\s+/).filter((word) => word !== '');

/** Whether `words` are a command the Barkeeper's table classes as reading, in a form that only reads. */
const onlyReads = (words: readonly string[]): boolean => {
  // The schema refuses a blank command, so there is a first word.
  const name = words[0] as string;
  if (barkeeperClass(name) !== 'reading') return false;
  // Each draws until Ctrl+C or opens a window, and `barkeeper` without --json opens a session.
  if (words.includes('--watch') || words.includes('--new-window')) return false;
  return name !== 'barkeeper' || words.includes('--json');
};

/** The folders a Barkeeper's session of this environment may read, claude's working folder first. */
const sessionReads = (
  brewery: string,
  workRoot: string,
  { repositories }: BreweryConfig,
  env: HelperRun['env'],
): string[] => {
  const session = env[SESSION_FOLDER];
  // Never the session's folder itself: its settings file can hold a login.
  const checkouts =
    session === undefined || !isSessionFolder(workRoot, session)
      ? []
      : [
          ...Object.keys(repositories)
            .map((repo) => join(session, repoFolder(repo)))
            .filter((folder) => existsSync(folder)),
          headsOf(session),
        ];
  return [brewery, SHIPPED_DOCS, ...checkouts];
};

/** The real path of each folder `named` from `cwd`, or the first that is none of `readable` or in one. */
const narrowedTo = (
  cwd: string,
  named: readonly string[],
  readable: readonly string[],
): { folders: string[] } | { outside: string } => {
  const allowed = readable
    .filter((folder) => existsSync(folder))
    .map((folder) => realpathSync.native(folder));
  const folders: string[] = [];
  for (const each of named) {
    const path = pathOf(cwd, each);
    if (!existsSync(path) || !statSync(path).isDirectory()) return { outside: each };
    // A link or a `..` may lead out, which only the real path shows.
    const real = realpathSync.native(path);
    const inside = (parent: string) =>
      samePath(parent, real) || pathInside(parent, real) !== undefined;
    if (!allowed.some(inside)) return { outside: each };
    folders.push(real);
  }
  return { folders };
};

/** The helper brewer: the Brewery's own file, else the one Foedrum ships. */
const helperBrewer = (cwd: string) => {
  const own = loadBrewery(cwd).catalog.brewers.find(({ name }) => name === 'helper');
  if (own !== undefined) return own;
  const shipped = readFileSync(join(FOEDRUM_DEFAULTS, 'barkeeper', 'helper.md'), 'utf8');
  const doc = readDoc(shipped, BrewerFrontmatter) as Extract<
    DocResult<BrewerFrontmatter>,
    { valid: true }
  >;
  return { brewer: doc.frontmatter, instructions: doc.body };
};

/** What the helper is told on its standard input, or undefined once `leftMs` gives no more time. */
const toldTo = async (
  question: string,
  commands: readonly string[],
  folders: readonly string[],
  read: HelperRun['read'],
  leftMs: () => number,
): Promise<string | undefined> => {
  const outputs: { typed: string; out: string }[] = [];
  for (const command of commands) {
    const words = wordsOf(command);
    const { stdout, stderr } = await read(words);
    outputs.push({ typed: `foedrum ${words.join(' ')}`, out: `${stdout}${stderr}` });
    if (leftMs() <= 0) return undefined;
  }
  const { tag, data } = dataTag();
  const shown = ({ typed, out }: (typeof outputs)[number]): string[] => [
    data(typed, out.slice(0, MOST_OUTPUT)),
    ...(out.length > MOST_OUTPUT
      ? [`Foedrum cut what ${typed} printed after its first ${MOST_OUTPUT} characters.`]
      : []),
  ];
  const measured =
    outputs.length === 0
      ? []
      : [heldAsData(tag, 'what a command of Foedrum printed'), ...outputs.flatMap(shown)];
  const listed = folders.map((folder) => `- ${folder}`).join('\n');
  return [question, ASKED_FOR, `## Folders you may read\n\n${listed}`, ...measured].join('\n\n');
};

/** What the run of the helper's claude gives the session that asked. */
const helped = (ran: ExecResult, timeoutMs: number): Helped => {
  const result = helperResult(ran.stdout);
  const took = result?.usage === undefined ? {} : { usage: result.usage };
  const killed = whyKilled(ran.killed, timeoutMs);
  if (killed !== undefined) return { ...no(`the helper ${killed} before it answered`), ...took };
  if (ran.exitCode !== 0 || result?.failed === true) {
    // The text of a failed run can be the helper's own, which read what others wrote.
    const { tag, data } = dataTag();
    const why = data('foedrum helper', printable((result?.text || ran.stderr).trim()));
    const line = `the helper failed with exit code ${ran.exitCode}. ${heldAsData(tag, 'what it said')}\n\n${why}`;
    return { ...no(line), ...took };
  }
  if (result === undefined || result.text === '') {
    return { ...no('the helper gave no answer'), ...took };
  }
  const { tag, data } = dataTag();
  const notice = heldAsData(tag, 'the answer of a helper, which read text others wrote');
  return {
    reply: done(`${notice}\n\n${data('foedrum helper', printable(result.text))}\n`),
    ...took,
  };
};

/** Runs `foedrum helper` in the Brewery checkout `cwd`. */
export const helperFromCheckout = async (
  cwd: string,
  { question, in: named, with: commands = [] }: HelperCommand,
  run: HelperRun,
): Promise<Helped> => {
  const other = commands.find((command) => !onlyReads(wordsOf(command)));
  if (other !== undefined) {
    return no(`--with takes a command that only reads, which ${JSON.stringify(other)} is not`);
  }
  const { shell, resolve } = shellOf(run);
  const { readText, files } = sessionFiles(cwd);
  const config = readBreweryConfig(files.config, cwd);
  const workRoot = workRootOfFiles(files, shell.home);
  if (workRoot === undefined) return no(NO_WORK_ROOT);
  const claude = resolve('claude');
  if (claude === undefined) return no(NO_CLAUDE);

  const readable = sessionReads(cwd, workRoot, config, run.env);
  let folders = readable;
  if (named !== undefined) {
    const narrowed = narrowedTo(cwd, named, readable);
    if ('outside' in narrowed) {
      return no(
        `--in ${JSON.stringify(narrowed.outside)} is no folder the Barkeeper's session may read`,
      );
    }
    folders = narrowed.folders;
  }

  const { brewer, instructions } = helperBrewer(cwd);
  const { model, effort, agentSettings } = modelAndEffort(cwd, config, readText('models.jsonc'), {
    name: 'helper',
    model: brewer.model ?? 'standard',
    effort: brewer.effort ?? 'moderate',
  });
  // A brewer's base, not the engineer's environment: a helper reads text others wrote.
  const env = {
    ...barkeeperEnv(brewerBaseEnv(run.env, shell.platform), shell.platform),
    ...CLAUDE_FORCED_ENV,
  };
  const deadlineMs = durationMs(brewer.deadline);

  const limit = config.helperConcurrency ?? DEFAULT_HELPERS;
  const freePlace = (): { lock: FileLock; place: number } | undefined => {
    for (let place = 0; place < limit; place++) {
      const lock = takeFileLock(helperPlacePath(workRoot, place), 0);
      if (lock !== undefined) return { lock, place };
    }
    return undefined;
  };
  mkdirSync(helpersFolder(workRoot), { recursive: true });

  const listening = listenWhileServing(shell.signals);
  try {
    const stopped = stopOnSignals(listening.listen);
    // One deadline for the wait, the `--with` commands and the run, as the shell of the session that
    // asked has a limit of its own, ten minutes at most. Nothing stops a command that runs: the time
    // is checked once it ends, so a long wait and a slow command can still pass that limit.
    const endsAt = shell.now() + deadlineMs;
    const leftMs = () => endsAt - shell.now();
    let taken = freePlace();
    while (taken === undefined) {
      await shell.sleep(PLACE_WAIT_MS);
      if (stopped.aborted) return no('the helper was stopped while it waited for another to end');
      if (leftMs() <= 0) {
        return no(
          `no helper place came free within ${deadlineMs / 1000} s, with at most ${limit} at once`,
        );
      }
      taken = freePlace();
    }
    const { lock, place } = taken;
    const folder = join(helpersFolder(workRoot), String(place));
    try {
      // What a killed helper of this place left.
      await removeTree(folder);
      // The working folder is empty: claude reads it, and the settings file can hold a login.
      const work = join(folder, 'work');
      mkdirSync(work, { recursive: true });
      const settingsFile = writeSettings(folder, helperSettings({ folders, agentSettings }));
      const promptFile = join(folder, 'prompt.md');
      writeFileSync(promptFile, `${instructions.trim()}\n`);
      const stdin = await toldTo(question, commands, folders, run.read, leftMs);
      if (stdin === undefined) {
        return no(
          `the helper was not started: its --with commands, with any wait for a place, took the whole ${deadlineMs / 1000} s`,
        );
      }
      const { maxTurns } = brewer;
      const args = helperArgs({ model, effort, maxTurns, settingsFile, promptFile });
      const exec = run.exec ?? execProcess;
      const options = { cwd: work, env, stdin, timeoutMs: Math.max(1, leftMs()), signal: stopped };
      return helped(await exec(claude, args, options), deadlineMs);
    } finally {
      // Windows can still hold the folder of a claude that was just stopped. That must not replace
      // what the run gave: the next helper of this place removes what stayed.
      await removeTree(folder).catch(() => {});
      lock.release();
    }
  } finally {
    listening.stop();
  }
};
