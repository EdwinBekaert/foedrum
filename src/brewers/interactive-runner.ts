// The brewer runner of `foedrum resume` and `foedrum brew` on a terminal: an interactive step's
// session, or with resume a resumed one, opens as the person's `claude` in the foreground with the
// attempt's guards, and ends by the out doc it wrote, as every run does; every other attempt runs
// headless. The rules are docs/design/recipes/interactive-steps.md's.

import { resolve } from 'node:path';
import { passed, settleReadings } from '../checks/gravity.ts';
import { attemptKey } from '../engine/attempt-key.ts';
import { buildBrewerEnv } from '../engine/brewer-env.ts';
import {
  type AttemptEnd,
  type AttemptFacts,
  type AttemptStart,
  type BrewerRunner,
  type ProcessExit,
  settleAttempt,
} from '../engine/brewer-runner.ts';
import { type ReadPaths, touchesChecked } from '../engine/plan-touches.ts';
import { readOutDocFile } from '../platform/bounded-read.ts';
import { messageOf } from '../platform/errors.ts';
import type { ExecProcess } from '../platform/processes.ts';
import type { GravityReading } from '../schemas/events.ts';
import { readOutDoc } from '../schemas/out-doc.ts';
import {
  type CountCommits,
  countCommits,
  type ScanCommits,
  scanAttemptCommits,
} from '../workspace/attempt-commits-git.ts';
import { runGit } from '../workspace/git.ts';
import { readPathsAt } from '../workspace/plan-paths-git.ts';
import type { AgentProgram, AttemptPlan } from './agent.ts';
import { attemptSettings, writeAttemptSettings } from './attempt-settings.ts';
import { claudeAgent } from './claude/agent.ts';
import type { AttemptSettings } from './claude/permissions.ts';
import { interactiveArgs, resumeArgs } from './claude-command.ts';
import {
  brewerRunner,
  clearOutDocFile,
  commitsOf,
  type OutDocRead,
  outDocBefore,
  restoreOutDocFile,
  scannedIfDone,
  setAsideOutDocFile,
  setUpFor,
  writeSystemPromptFile,
} from './runner.ts';

export interface InteractiveRunnerDeps {
  /** The `claude` program to start. */
  claude: string;
  /** The object of the agent whose sessions open here. */
  agent: AgentProgram;
  /**
   * Whether an attempt that resumes a session opens it in the foreground: `foedrum resume`'s, by
   * default; `foedrum brew`'s runs it headless and opens only interactive steps.
   */
  opensResumed?: boolean;
  plan: (attempt: AttemptStart) => Promise<AttemptPlan>;
  /**
   * The process runner a resumed session's setup runs through before claude opens: the check
   * sandbox, network kept.
   */
  setup?: ExecProcess;
  /** The headless runner of an attempt that starts fresh, given its plan. */
  headless: (plan: (attempt: AttemptStart) => Promise<AttemptPlan>) => BrewerRunner;
  /** Runs `program` in the foreground with the terminal's stdio; its exit code. */
  foreground: (
    program: string,
    args: readonly string[],
    cwd: string,
    env: Readonly<Record<string, string>>,
  ) => Promise<number>;
  /** The variables a terminal program reads to draw itself, which claude gets besides the brewer's. */
  terminalEnv: Readonly<Record<string, string>>;
  /** How the platform reads a variable's name: in any case on Windows. */
  platform: NodeJS.Platform;
  files: {
    writeSettings: (file: string, settings: AttemptSettings) => void;
    /** Writes the attempt's system prompt file. */
    writeSystemPrompt: (file: string, text: string) => void;
    /** Writes an interactive step's prompt file. */
    writePrompt: (file: string, text: string) => void;
    /** Reads the out doc only inside `root`, the worktree. */
    readOutDoc: (file: string, maxBytes: number, root: string) => OutDocRead;
    /** Removes the out doc a run before left, only inside `root`. */
    clearOutDoc: (file: string, root: string) => void;
    /** Puts back the copy of the out doc of a session that ran out of turns. */
    restoreOutDoc: (file: string, root: string, copy: string) => void;
    /**
     * Moves a lost session's out doc aside, only inside `root`; `setAsideOutDocFile` when none is
     * given.
     */
    setAsideOutDoc?: (file: string, root: string, attempt: number) => string;
  };
  /** The commits on the attempt's branch in its clone after the limits' `commitsSince`. */
  commits: CountCommits;
  /** Scans a done attempt's commits after the limits' `commitsSince` for secrets, as a push does. */
  scan: ScanCommits;
  /** Reads which paths of a done plan exist at a commit in a repository's clone. */
  touches: ReadPaths;
  now: () => Date;
  /** Writes a line to the terminal, before claude has it. */
  say: (line: string) => void;
}

/** As the headless runner reads it: the out doc's text reaches the event log. */
const MAX_OUT_DOC_BYTES = 1024 * 1024;

/** What the runner saw of a session the engineer ran: its exit, its out doc and its commits. */
const factsOf = (exit: ProcessExit, out: OutDocRead | undefined): AttemptFacts => ({
  exit,
  outDoc: out?.kind === 'text' ? out.text : undefined,
  outDocUnread: out?.kind === 'unread' ? out.reason : undefined,
  denials: 0,
  deniedTools: [],
  turns: 0,
});

export function interactiveBrewerRunnerWith(deps: InteractiveRunnerDeps): BrewerRunner {
  // The open sessions, and the headless runners of the fresh attempts, by attempt key.
  const open = new Set<string>();
  const headless = new Map<string, BrewerRunner>();

  const start = (attempt: AttemptStart) => {
    const { ref, limits } = attempt;
    const key = attemptKey.encode(ref);
    // A stop before a fresh attempt's run exists reaches it once it does.
    let stopped = false;
    let fresh: { stop(): void } | undefined;
    // A stop reaches the setup before a resumed session, which is the attempt's, not the
    // engineer's.
    const settingUp = new AbortController();
    // What a session's plan gave it, which its end records however it ends.
    let given: Pick<AttemptPlan, 'houseYeast' | 'commentsHeard'> = {};
    const unstartable = (error: unknown): AttemptEnd => {
      const exit = { kind: 'unstartable', reason: messageOf(error) } as const;
      return { ending: settleAttempt(factsOf(exit, undefined), limits) };
    };
    // As a headless run that was stopped: the engine stopped the attempt, so no session opens
    // for it, since nothing the person did there would be read.
    const cancelled = (): AttemptEnd => ({
      ending: settleAttempt(factsOf({ kind: 'stopped' }, undefined), limits),
    });

    const run = async (): Promise<AttemptEnd> => {
      let plan: AttemptPlan;
      let args: string[];
      try {
        plan = await deps.plan(attempt);
        // By the step: an interactive step's session opens; a resumed one only in resume's runner.
        const { interactive } = plan;
        const resumed = plan.call.session.kind === 'resume' && deps.opensResumed !== false;
        if (interactive === undefined && !resumed) {
          const planned = plan;
          const runner = deps.headless(async () => planned);
          headless.set(key, runner);
          const running = runner.start(attempt);
          fresh = running;
          if (stopped) running.stop();
          return await running.ended;
        }
        const { houseYeast, commentsHeard } = plan;
        given = {
          ...(houseYeast === undefined ? {} : { houseYeast }),
          ...(commentsHeard === undefined ? {} : { commentsHeard }),
        };
        if (stopped) return cancelled();
        deps.files.writeSettings(plan.settingsFile, attemptSettings(plan.permissions));
        const { systemPrompt } = plan;
        if (systemPrompt !== undefined)
          deps.files.writeSystemPrompt(systemPrompt.file, systemPrompt.text);
        // The whole prompt, inputs in their nonce tags, which the first message points at.
        if (interactive !== undefined) deps.files.writePrompt(interactive.file, plan.prompt);
        // A new interactive session too: its worktree may hold the out doc of an attempt before.
        outDocBefore(deps.files, plan, limits.outDoc.file);
        // What a lost session wrote is named, never recorded: nothing says the person agreed to it.
        // A session that continues the lost one would end on the file, so it is moved aside first.
        const { lostIn } = plan;
        if (lostIn !== undefined) {
          let left = resolve(lostIn, limits.outDoc.file);
          if (deps.files.readOutDoc(left, MAX_OUT_DOC_BYTES, lostIn).kind !== 'missing') {
            if (plan.call.session.kind === 'resume') {
              const setAside = deps.files.setAsideOutDoc ?? setAsideOutDocFile;
              left = setAside(left, lostIn, ref.attempt);
            }
            deps.say(`foedrum brew: the session lost before this one left its out doc in ${left}`);
          }
        }
        const { model, effort, tools, session } = plan.call;
        const call = {
          model,
          effort,
          settingsFile: plan.settingsFile,
          tools,
          sessionId: session.id,
          appendSystemPromptFile: systemPrompt?.file,
        };
        // A session that already exists, an interactive step's too, opens with --resume.
        args =
          interactive === undefined
            ? resumeArgs(call)
            : session.kind === 'resume'
              ? resumeArgs({ ...call, firstMessage: interactive.firstMessage })
              : interactiveArgs({ ...call, firstMessage: interactive.firstMessage });
      } catch (error) {
        return unstartable(error);
      }
      // The repository's setup first: the driver may have added the worktree again, without its
      // install. The session is open meanwhile, so its lease is renewed.
      const before: GravityReading[] = [];
      if (plan.setup !== undefined) {
        open.add(key);
        try {
          const signal = settingUp.signal;
          before.push(await setUpFor(plan.setup, plan.cwd, deps.setup, { now: deps.now, signal }));
        } finally {
          open.delete(key);
        }
        if (!before.every(passed)) return { ending: settleReadings(before), readings: before };
      }
      const readings = before.length === 0 ? {} : { readings: before };
      // A stop during a setup that passed all the same.
      if (stopped) return { ...cancelled(), ...readings };
      const label = `${ref.batchId} ${ref.stepId}#${ref.attempt}`;
      const doc = limits.outDoc.file;
      const [command, what] =
        plan.interactive === undefined
          ? [
              'resume',
              `finish the step, have the session write ${doc} as the brewer's instructions say`,
            ]
          : [
              'brew',
              `work the step through with the session, have it write ${doc} as the brewer's instructions say`,
            ];
      deps.say(
        `foedrum ${command}: opening session ${plan.call.session.id} of ${label} in ${plan.cwd}: ${what}, then press Ctrl+D twice to leave claude; the batch goes on from its next step`,
      );
      // The terminal's own variables under the attempt's environment, its forced variables
      // included, by name as the platform reads it.
      const env = buildBrewerEnv({
        base: deps.terminalEnv,
        brewer: Object.fromEntries(
          Object.entries(plan.env).flatMap(([name, value]) =>
            value === undefined ? [] : [[name, value]],
          ),
        ),
        forced: {},
        platform: deps.platform,
      });
      open.add(key);
      let code: number;
      try {
        code = await deps.foreground(deps.claude, args, plan.cwd, env);
      } catch (error) {
        return { ...unstartable(error), ...readings };
      } finally {
        open.delete(key);
      }
      const out = deps.files.readOutDoc(
        resolve(plan.cwd, limits.outDoc.file),
        MAX_OUT_DOC_BYTES,
        plan.cwd,
      );
      // A closed terminal hangs claude up too, and its exit code then varies: stopped under an open
      // session, a valid out doc is what the session ended with.
      const hungUp =
        stopped && out.kind === 'text' && readOutDoc(out.text, limits.outDoc.schema).valid;
      const facts = factsOf({ kind: 'exited', code: hungUp ? 0 : code }, out);
      // Counted on the attempt's branch in the clone, as for every run.
      const commits = await commitsOf(
        deps.commits,
        plan,
        limits.commitsSince,
        new AbortController().signal,
      );
      if (commits !== undefined) facts.commits = commits;
      const outDoc = facts.outDoc === undefined ? {} : { outDoc: facts.outDoc };
      // No quick check runs on a session's tip, so its done with no commit is no done that they hold.
      const { mayCommitNothing: _, ...held } = limits;
      // Scanned for secrets on the attempt's branch, and a plan's paths read, as for every run.
      const ending = await touchesChecked(
        deps.touches,
        await scannedIfDone(deps.scan, facts, held, plan, new AbortController().signal),
        plan.touches,
      );
      return { ending, ...outDoc, ...readings };
    };

    const ended = run()
      .then((end) => ({ ...end, ...given }))
      .finally(() => headless.delete(key));
    return {
      ended,
      // The engineer's session is theirs to end: a stop reaches only a headless run, the setup
      // before a resumed session, and an attempt whose session has not opened.
      stop: () => {
        stopped = true;
        fresh?.stop();
        settingUp.abort();
      },
    };
  };

  return {
    start,
    // An open session always progresses: its lease is renewed, and no stall limit judges a human.
    progress: (ref) => {
      const key = attemptKey.encode(ref);
      if (open.has(key)) return { lastProgressAt: deps.now(), turnsWithoutProgress: 0 };
      return headless.get(key)?.progress(ref);
    },
  };
}

/**
 * claude's headless runner on the real machine, its setup run through `setup`: serve's, and here a
 * fresh attempt's.
 */
export const headlessRunner =
  (
    claude: string,
    setup: ExecProcess,
    checks?: ExecProcess,
    /** Builds the runner from what this factory chooses. */
    build: typeof brewerRunner = brewerRunner,
  ) =>
  (plan: (attempt: AttemptStart) => Promise<AttemptPlan>): BrewerRunner =>
    build({
      agent: claudeAgent,
      program: claude,
      plan,
      setup,
      checks,
    });

/** The runner on the real machine: files, git and the headless runner of a fresh attempt. */
export function interactiveBrewerRunner(
  options: Pick<
    InteractiveRunnerDeps,
    'claude' | 'opensResumed' | 'plan' | 'foreground' | 'terminalEnv' | 'platform' | 'say'
  > & {
    /** The process runner every attempt's setup runs through. */
    setup: ExecProcess;
    /** The process runner a headless attempt's checks before its end run through. */
    checks?: ExecProcess;
  },
): BrewerRunner {
  return interactiveBrewerRunnerWith({
    ...options,
    agent: claudeAgent,
    headless: headlessRunner(options.claude, options.setup, options.checks),
    files: {
      writeSettings: writeAttemptSettings,
      writeSystemPrompt: writeSystemPromptFile,
      writePrompt: writeSystemPromptFile,
      readOutDoc: readOutDocFile,
      clearOutDoc: clearOutDocFile,
      restoreOutDoc: restoreOutDocFile,
    },
    commits: countCommits(runGit),
    scan: scanAttemptCommits(runGit),
    touches: readPathsAt(runGit),
    now: () => new Date(),
  });
}
