// `foedrum`'s commands on the real machine, from the checkout `cwd`: the wiring main.ts runs.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { TALK_FILE } from '../brewers/barkeeper-session.ts';
import { breweryMapPath, testMaps } from '../checks/test-map.ts';
import { breweryRecipes, loadBrewery, projectRecipes } from '../engine/brewery-files.ts';
import { driverConcurrency, driverRecordedCap, driverRuns } from '../engine/driver-lock.ts';
import type { EventStore } from '../engine/event-store.ts';
import { emptyState, foldedBatch, type State } from '../engine/fold.ts';
import { projectReads, unreadFiles } from '../engine/project-shelf.ts';
import { learningAsked, scheduleLines } from '../engine/schedules.ts';
import { configuredRepositories } from '../engine/shelf.ts';
import { openSqliteEventStore } from '../engine/sqlite-event-store.ts';
import { archivedIds } from '../engine/state-branch-git.ts';
import { sameRepo } from '../engine/task-tree.ts';
import { testRunsHeld } from '../engine/test-run-slots.ts';
import { githubClaimHost } from '../github/claims.ts';
import { createGitHubClient } from '../github/client.ts';
import { githubLogin } from '../github/login.ts';
import { githubIssueMarks } from '../github/marks.ts';
import { githubNipIssue } from '../github/order-activity.ts';
import { githubOrderLabels } from '../github/order-text.ts';
import { githubPullRequestReads } from '../github/pull-requests.ts';
import { createGitHubReads } from '../github/reads.ts';
import { githubScheduleIssues } from '../github/schedule-issues.ts';
import { githubShowReads } from '../github/show.ts';
import { githubTalkDesk } from '../github/talk-desk.ts';
import { githubTargetTracker } from '../github/tracker.ts';
import { checksRunUnsandboxed } from '../platform/check-sandbox.ts';
import { userName } from '../platform/env.ts';
import { firstLineOf, messageOf } from '../platform/errors.ts';
import { resolveExecutable } from '../platform/executables.ts';
import { execProcess, stopOnSignals } from '../platform/processes.ts';
import type { BreweryConfig } from '../schemas/brewery-config.ts';
import { CELLAR_OWNER } from '../schemas/commands.ts';
import { pullRequestOf } from '../schemas/events.ts';
import { ownRemote } from '../workspace/attempt-worktrees.ts';
import {
  addHeadCheckout,
  isSessionFolder,
  SESSION_FOLDER,
} from '../workspace/barkeeper-checkouts.ts';
import { openBranchPush } from '../workspace/branch-push-git.ts';
import { codeCheckout, readBehind } from '../workspace/checkout-behind.ts';
import { runGitWith } from '../workspace/git.ts';
import { projectFilesReader } from '../workspace/project-files-git.ts';
import { mutatesIn } from './attempt-brewers.ts';
import type { BarkeeperShell } from './barkeeper-main.ts';
import { brewerSource } from './brewer-report.ts';
import { repositoriesOf } from './command-parts.ts';
import { leasedBatches } from './commands.ts';
import type { DoctorShell } from './doctor-facts.ts';
import { doctorFromCheckout } from './doctor-main.ts';
import { foedrumVersion } from './foedrum-version.ts';
import { gaugerFixes } from './gauger-findings.ts';
import { readKeptBranches } from './kept-branches-git.ts';
import { lensSource } from './lens-report.ts';
import { boardTerminal, liveTerminal, type TerminalStream } from './live-terminal.ts';
import { sendExample } from './notify.ts';
import { packageCommit, readPackageBehind } from './package-behind.ts';
import { filesWanted } from './project-loader.ts';
import { firstParentLine, resolveRewindCommits } from './rewind-commits.ts';
import { type CliResult, runCli } from './run.ts';
import {
  attemptBase,
  attemptClone,
  githubHostname,
  readBreweryConfig,
  stateWorktreeOf,
  storePath,
  workRootOfFiles,
} from './serve-config.ts';
import { clearedOnStop, readFolded, waitMark } from './wait-mark.ts';

/**
 * Runs one command (`argv`) of the command layer in the Brewery checkout `cwd`. doctor's and
 * serve's facts, gh's login among them, come through `exec` and `resolve`, default the real runner
 * and PATH, so a test gives fakes or a canned answer for gh's login. A failure the command layer
 * throws, such as a store that cannot be read, is one line, as for every other failure.
 * `status --watch` draws on `board`, default standard output and the process's environment.
 */
export const cliFromCheckout = async (
  argv: string[],
  cwd: string,
  options?: Partial<Pick<DoctorShell, 'exec' | 'resolve' | 'denylist'>> & {
    board?: { stream: TerminalStream; env: Readonly<Record<string, string | undefined>> };
    /** The terminal the mark of a command that reads the store is drawn on; default standard error and the process's environment. */
    mark?: { stream: TerminalStream; env: Readonly<Record<string, string | undefined>> };
    /** Who a command that changes state is recorded as; default the account's name. */
    user?: () => string;
    /** The checkout whose lag behind origin's main status says; default the one Foedrum's code runs from. */
    checkout?: () => string | undefined;
    /** The URL of a module in the installed package whose recorded lag status says; default the running one's. */
    packageModule?: string;
    /** The environment the command runs in; default the process's. */
    env?: Readonly<Record<string, string | undefined>>;
    /** What the Barkeeper's session opens on; default this process's terminal and runners. */
    barkeeper?: Partial<BarkeeperShell>;
  },
): Promise<CliResult> => {
  const env = options?.env ?? process.env;
  // Only the engineer's own surface may be left unsaid: any other word is refused, so a misspelt
  // one never runs with every right.
  const surface = env.FOEDRUM_SURFACE ?? '';
  // `discussion` is what `foedrum discuss` sets in its session: the Barkeeper's surface, bound to
  // one ticket by `FOEDRUM_TALK`.
  const talking = surface === 'discussion';
  if (surface !== '' && surface !== 'barkeeper' && !talking) {
    const line = 'foedrum: FOEDRUM_SURFACE names no surface: set it to barkeeper, or unset it\n';
    return { exitCode: 1, stdout: '', stderr: line };
  }
  const readText = (...path: string[]): string | undefined => {
    const file = join(cwd, ...path);
    return existsSync(file) ? readFileSync(file, 'utf8') : undefined;
  };
  const configFiles = () => ({
    config: readText('foedrum.jsonc'),
    local: readText('.foedrum', 'local.jsonc'),
  });
  const now = () => new Date();
  const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
  const wait = (ms: number, signal: AbortSignal) =>
    sleep(ms, undefined, { signal }).catch(() => {});
  const markTerminal = options?.mark ?? { stream: process.stderr, env: process.env };
  const markOn = liveTerminal(markTerminal.stream, markTerminal.env);
  // Never aborted: a mark ends when its call does, or when a stop signal ends the process.
  const mark = clearedOnStop(
    waitMark({
      terminal: markOn,
      clock: now,
      wait,
      signal: new AbortController().signal,
    }),
    markOn,
    process,
  );
  const readConfig = () => readBreweryConfig(readText('foedrum.jsonc'), cwd);
  // The Brett steps the driver counts toward the cap on check steps, as `foedrum status`
  // counts them.
  const takesCheckSlot = (state: State) =>
    mutatesIn(() => state, loadBrewery(cwd).brewers, configuredRepositories(readConfig()));
  const workRoot = () => workRootOfFiles(configFiles(), homedir());
  // The cap the running serve runs with, from the holder file it keeps up to date: `none` for a serve
  // with no cap, undefined when none runs.
  const servedCheckConcurrency = (root: string | undefined): number | 'none' | undefined =>
    root === undefined ? undefined : driverRecordedCap(root, CELLAR_OWNER);
  // The brewers' test runs that hold a check slot in the work root.
  const testRuns = (root: string | undefined): number =>
    root === undefined ? 0 : testRunsHeld(root);
  // Never creates or changes a store: a read in the wrong folder says so instead of
  // making an empty one, and an older Cellar's store is not migrated under it.
  const openStore = (path: string) =>
    existsSync(path) ? openSqliteEventStore(path, { readOnly: true }) : undefined;
  // The checkout Foedrum's code runs from against origin/main as serve's last fetch left it, not the
  // Brewery's folder: `status` fetches nothing. An installed package has no checkout: the count serve
  // recorded in the Brewery's store says it.
  const behind = async () => {
    const at = (options?.checkout ?? codeCheckout)();
    if (at !== undefined) return readBehind(runGitWith(options?.exec), at);
    const store = openStore(storePath(cwd));
    try {
      return readPackageBehind(packageCommit(options?.packageModule), store?.packageBehind());
    } finally {
      store?.close();
    }
  };
  // The clone of a repository as serve finds it.
  const repoClone = (repo: string) => attemptClone(configFiles(), homedir(), repo);
  // A rewind's commits are read there.
  const rewindSources = { git: runGitWith(options?.exec), cloneOf: repoClone, exists: existsSync };
  // The files of the repositories' own `.foedrum/` folders this command read, at the commits it
  // asked the recipes about, and whether they count for a repository's new orders.
  const projects = projectReads();
  const projectsCount = (repo: string): boolean =>
    !Object.entries(readConfig().repositories).some(
      ([name, { projectFiles }]) => sameRepo(name, repo) && projectFiles === false,
    );
  const readProjectFiles = projectFilesReader(runGitWith(options?.exec));
  // The commit the remote has for the base of `repo`, read as the base merge reads it, with the
  // repository's own files at that commit when they count.
  const remoteBase = async (repo: string): Promise<string | undefined> => {
    const root = workRoot();
    const clone = repoClone(repo);
    const ref = attemptBase(readText('foedrum.jsonc'), repo);
    if (root === undefined || clone === undefined || ref === undefined) {
      throw new Error(`foedrum.jsonc and .foedrum/local.jsonc name no clone of ${repo}`);
    }
    // serve makes a managed clone when it first drives: until then no command is held up.
    if (!existsSync(clone)) return undefined;
    const git = runGitWith(options?.exec);
    const push = openBranchPush({ git, clone, own: ownRemote(root, repo) });
    const base = await push.baseTip(ref.replace('refs/remotes/origin/', ''));
    if (base !== undefined && projectsCount(repo)) {
      projects.set(repo, base, await readProjectFiles(clone, base));
    }
    return base;
  };
  // The files the batch `batchId` works with, at the commit it records: a command decides for a
  // running batch with them, and a commit it cannot read gives no other version, and says why.
  const pinFiles = async (state: State, batchId: string): Promise<string | undefined> => {
    const own = filesWanted(
      state,
      foldedBatch(state, batchId),
      repositoriesOf({ config: readConfig }),
      projectsCount,
    );
    if (own === undefined || projects.get(own.repo, own.commit) !== undefined) return undefined;
    const unread = (why: string): string => {
      projects.fail(own.repo, own.commit, why);
      return unreadFiles(own.repo, own.commit, why);
    };
    const clone = repoClone(own.repo);
    if (clone === undefined || !existsSync(clone)) return unread(`${own.repo} has no clone here`);
    try {
      projects.set(own.repo, own.commit, await readProjectFiles(clone, own.commit));
      return undefined;
    } catch (error) {
      return unread(firstLineOf(messageOf(error)));
    }
  };
  const recipesNow = () =>
    projectRecipes(cwd, {
      reads: projects,
      counts: projectsCount,
      unsandboxed: checksRunUnsandboxed(process.platform),
    });
  // The client for the GitHub host `config` names, through the runner a test gives. The client reads
  // only its own keys of `options`: its runner, `exec`.
  const ghClient = (config: BreweryConfig) =>
    createGitHubClient({ ...options, hostname: githubHostname(config), cwd });
  // Only inside a Barkeeper's session, and only into that session's own folder.
  const headCheckout = (): ((url: string, head: string) => Promise<string>) | undefined => {
    const folder = env[SESSION_FOLDER];
    const root = folder === undefined ? undefined : workRoot();
    if (surface !== 'barkeeper' || folder === undefined || root === undefined) return undefined;
    if (!isSessionFolder(root, folder)) return undefined;
    return (url, head) => {
      const { repo, number } = pullRequestOf(url);
      const source = { repo, clone: repoClone(repo) };
      return addHeadCheckout(runGitWith(options?.exec), folder, source, number, head);
    };
  };
  try {
    const checkout = headCheckout();
    return await runCli(argv, {
      cwd,
      mark,
      ...(checkout === undefined ? {} : { headCheckout: checkout }),
      gatherDoctorFacts: () => doctorFromCheckout(cwd, options),
      notifyTest: () =>
        sendExample(readText('.foedrum', 'local.jsonc'), {
          cwd,
          platform: process.platform,
          exec: options?.exec ?? execProcess,
        }),
      openStore,
      // A command that changes state never creates a store either; it opens the Brewery's.
      openWritableStore: (path) => (existsSync(path) ? openSqliteEventStore(path) : undefined),
      // Files that do not load refuse the command with doctor's line.
      recipes: recipesNow,
      pinFiles,
      brewers: () => brewerSource(loadBrewery(cwd)),
      lenses: () => lensSource(loadBrewery(cwd)),
      // claude is asked outside any sandbox, which would hide the login.
      standing: async (events, waiting) => {
        const machine = {
          cwd,
          env,
          platform: process.platform,
          exec: options?.exec,
          resolve: options?.resolve,
          clock: now,
        };
        const { readStanding } = await import('./agent-standing.ts');
        return readStanding(machine, events, waiting);
      },
      user: options?.user ?? (() => userName(() => userInfo().username, process.env)),
      surface: surface === '' ? 'terminal' : 'barkeeper',
      ...(talking ? { talk: env[TALK_FILE] ?? '' } : {}),
      now,
      zone,
      version: foedrumVersion,
      // Through the engine's git, in each repository's clone as serve finds it.
      readKeptBranches: (state, unpushed) =>
        readKeptBranches(state, unpushed, { git: runGitWith(options?.exec), cloneOf: repoClone }),
      resolveRewindCommits: (commits) => resolveRewindCommits(commits, rewindSources),
      baseOf: remoteBase,
      firstParentLine: (repo, from, to) =>
        firstParentLine(repo, from, to, {
          ...rewindSources,
          baseOf: (named) => attemptBase(readText('foedrum.jsonc'), named),
        }),
      // The Gauger's test files, read in the clone of the batch's repository as serve finds it, with
      // the repository's test map where foedrum.jsonc says it is kept.
      gaugerFixes: (state, batchId, open, fix) => {
        const git = runGitWith(options?.exec);
        const { repositories } = readBreweryConfig(readText('foedrum.jsonc'), cwd);
        return gaugerFixes(state, batchId, open, fix, {
          git,
          recipes: recipesNow(),
          repositories: configuredRepositories({ repositories }),
          clone: repoClone,
          testMap: (cloneOf) =>
            testMaps({
              git,
              clone: () => cloneOf,
              keptIn: (repo) =>
                Object.entries(repositories).some(
                  ([name, { testMap }]) => sameRepo(name, repo) && testMap === 'brewery',
                )
                  ? 'brewery'
                  : 'repo',
              brewery: (repo) => readText(breweryMapPath(repo)),
            }),
          platform: process.platform,
        });
      },
      config: readConfig,
      takesCheckSlot,
      servedCheckConcurrency: () => servedCheckConcurrency(workRoot()),
      servedConcurrency: () => {
        const root = workRoot();
        return root === undefined ? undefined : driverConcurrency(root, CELLAR_OWNER);
      },
      configFile: {
        read: () => readFileSync(join(cwd, 'foedrum.jsonc'), 'utf8'),
        write: (text) => writeFileSync(join(cwd, 'foedrum.jsonc'), text),
      },
      testRunsHeld: () => testRuns(workRoot()),
      archived: () => {
        const worktree = stateWorktreeOf(configFiles(), homedir());
        return worktree === undefined ? new Set() : archivedIds(worktree);
      },
      // gh's own login, never a token, through the runner a test gives.
      claims: (config) => githubClaimHost(ghClient(config)),
      // The labels of an order's issue, read as `brew` routes by them. With no Brewery named, a
      // Brewery issue's cannot be read.
      orderLabels: (order) => {
        const config = readConfig();
        const { exec, resolve } = {
          exec: execProcess,
          resolve: resolveExecutable,
          ...options,
        };
        // gh where the PATH lookup finds it, as doctor runs it.
        const client = createGitHubClient({
          exec: (file, args, given) => exec(resolve(file) ?? file, args, given),
          hostname: githubHostname(config),
          cwd,
        });
        const reads = createGitHubReads(client);
        return githubOrderLabels(reads, config.brewery ?? '')(order);
      },
      // What the Barkeeper's nip reads of an issue before it is ordered, through the same login.
      nipIssue: (config, order) => {
        const client = ghClient(config);
        const reads = createGitHubReads(client);
        return githubNipIssue(reads, client, config.brewery)(order);
      },
      // The issues `group`, `file`, `label` and `close` write, counting only what that login made.
      issueMarks: async (config) => {
        const client = ghClient(config);
        const login = await githubLogin(client);
        return githubIssueMarks({ client, reads: createGitHubReads(client), login });
      },
      // What `pr` reads of a pull request, through the same login.
      pullRequests: (config) => githubPullRequestReads(createGitHubReads(ghClient(config))),
      // What `show` reads, through the same login.
      showReads: (config) => {
        const client = ghClient(config);
        return githubShowReads(createGitHubReads(client), client);
      },
      // The intake's reads, as serve makes them, through gh's own login.
      queue: (config) => {
        const client = ghClient(config);
        return {
          tracker: githubTargetTracker(createGitHubReads(client)),
          login: (signal) => githubLogin(client, signal),
        };
      },
      behind,
      // The next time of each schedule, from the Brewery's issues as serve reads them.
      schedules: async (state) => {
        const config = readConfig();
        if (config.brewery === undefined) return [];
        const client = ghClient(config);
        const issues = githubScheduleIssues(createGitHubReads(client), client, config.brewery);
        const entries = config.schedules ?? [];
        return scheduleLines(entries, issues, now(), zone(), undefined, (issue, recipe) =>
          learningAsked(state, issue, recipe),
        );
      },
      // Loaded only for serve: it brings the runner, git and the state branch.
      serve: async () => (await import('./serve-main.ts')).serveFromCheckout(cwd, options),
      // Loaded only for brew, as for serve.
      brew: async (input, issued) =>
        (await import('./brew-main.ts')).brewFromCheckout(
          cwd,
          input,
          issued,
          options,
          process.env,
          mark,
        ),
      // Loaded only for status --watch: the board and the signals that stop it.
      watch: async () => {
        const board = options?.board ?? { stream: process.stdout, env: process.env };
        const { boardNames, watchStatus } = await import('./status-watch.ts');
        const { listenWhileServing } = await import('./serve-shell.ts');
        const { boardSlots, boardState, once } = await import('./status-watch-reads.ts');
        const recipes = once(() => breweryRecipes(cwd));
        const listening = listenWhileServing(process);
        // The batches a driver holds with a live lease, read with the state of each board.
        let leased: ReadonlySet<string> = new Set();
        // The store, opened at the first board that finds one and kept for the watch.
        const kept: { open?: { store: EventStore; state: () => State } } = {};
        const watched = () => {
          if (kept.open === undefined) {
            const store = openStore(storePath(cwd));
            if (store !== undefined) kept.open = { store, state: boardState(store) };
          }
          return kept.open;
        };
        const countSlots = boardSlots({
          config: readConfig,
          recipes,
          brewers: () => loadBrewery(cwd).brewers,
          workRoot,
          servedCheckConcurrency,
          testRunsHeld: testRuns,
          now,
        });
        const terminal = boardTerminal(board.stream, board.env);
        try {
          // The first board needs the whole store folded: that read is marked, as a command's is.
          const first = terminal === undefined ? undefined : openStore(storePath(cwd));
          if (first !== undefined) {
            try {
              const { events, state, lastId } = await readFolded(mark, first);
              kept.open = {
                store: first,
                state: boardState(first, { state, lastId, count: events.length }),
              };
            } catch {
              // A read that fails ends no watch: each board tries it again and says so.
              first.close();
            }
          }
          return await watchStatus({
            terminal,
            // The store as status reads it, folded from the events after the last board's; none yet
            // is no batch.
            state: () => {
              const open = watched();
              if (open === undefined) return emptyState;
              leased = leasedBatches(open.store, { now });
              return open.state();
            },
            // The heartbeat a serve left in it, read as the state is; none yet is no serve.
            serveSeen: () => watched()?.store.serveSeen(),
            behind,
            signal: stopOnSignals(listening.listen),
            clock: now,
            wait,
            // The cap on check steps whose waiting checks the rows name, counted as `foedrum status`
            // counts it.
            slots: (state) => countSlots({ state, leased }),
            recipes,
            // The repositories the rows' recipes are asked with.
            repositories: () => repositoriesOf({ config: readConfig }),
            // The Brewery's owner and the aliases the lines under a row name repositories by; a
            // foedrum.jsonc that does not read names every repository in full.
            names: () => {
              try {
                return boardNames(readBreweryConfig(readText('foedrum.jsonc'), cwd));
              } catch {
                return undefined;
              }
            },
          });
        } finally {
          kept.open?.store.close();
          listening.stop();
        }
      },
      // Loaded only for the bare barkeeper: it brings serve's reading of the files and git.
      barkeeper: async (newWindow) =>
        (await import('./barkeeper-main.ts')).barkeeperFromCheckout(cwd, {
          ...options,
          env,
          newWindow,
        }),
      discuss: async (target, newWindow) =>
        (await import('./discuss-main.ts')).discussFromCheckout(cwd, target, {
          ...options,
          env,
          newWindow,
        }),
      helper: async (input) =>
        (await import('./helper-main.ts')).helperFromCheckout(cwd, input, {
          ...options,
          env,
          // A `--with` command runs as the Barkeeper's, whoever asked for the helper.
          read: (words) =>
            cliFromCheckout(words, cwd, {
              ...options,
              env: { ...env, FOEDRUM_SURFACE: 'barkeeper' },
            }),
        }),
      talkDesk: (config) => githubTalkDesk(ghClient(config)),
      // Loaded only for resume: it brings serve's setup and the worktrees.
      resume: async (input, issued) =>
        (await import('./resume-main.ts')).resumeFromCheckout(cwd, input, issued, options, mark),
      // Loaded only for recipe and merged, once recorded: serve's setup and shell.
      applyEffects: async (batchId, waiting) =>
        (await import('./apply-effects-main.ts')).applyEffectsFromCheckout(
          cwd,
          batchId,
          waiting,
          options,
        ),
      // The Brewery's work root, where serve and brew hold their locks.
      driverRuns: (owner) => {
        const root = workRoot();
        return root !== undefined && driverRuns(root, owner);
      },
      // Loaded only for recipe and order: serve's reading of the Brewery's files, not its tools.
      setupProblems: async () => (await import('./serve-main.ts')).setupProblemsIn(cwd),
      // Loaded only for init: the terminal's questions and the Brewery's files.
      init: async (input) => (await import('./init-main.ts')).initFromCheckout(cwd, options, input),
      env,
    });
  } catch (error) {
    const message = messageOf(error);
    return { exitCode: 1, stdout: '', stderr: `foedrum: ${message}\n` };
  }
};
