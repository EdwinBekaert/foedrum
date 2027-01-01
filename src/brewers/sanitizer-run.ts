// The sanitizer brewer run over the parts of a claimed issue: outside any batch, in a
// scratch folder of the work root, on the claude runner. Each part is an input named by its id, and
// the out doc answers for each. A failed run throws, so the gate fails and no attempt is spent; the
// next run waits a minute, so a brewer that keeps failing is not started on every tick.

import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { attemptKey } from '../engine/attempt-key.ts';
import type { Env } from '../engine/brewer-env.ts';
import type { AttemptStart, BrewerRunner } from '../engine/brewer-runner.ts';
import type { OrderSanitizer } from '../engine/order-secrets.ts';
import type { ShelvedBrewer } from '../engine/recipe-files.ts';
import { removeTree } from '../platform/remove.ts';
import type { OrderPart } from '../schemas/events.ts';
import type { Agent } from '../schemas/models.ts';
import { durationMs } from '../schemas/primitives.ts';
import { SanitizedOutDoc } from '../schemas/sanitized.ts';
import type { AttemptPlan } from './agent.ts';
import { newSessionId, programFor, programOf } from './agents.ts';
import { planAttempt } from './attempt-plan.ts';
import { attemptLimits, settingsFileOf } from './attempt-session.ts';
import { claudeAgent } from './claude/agent.ts';
import type { PromptInput } from './prompt.ts';

/** How long after a failed run the sanitizer is not run again. */
export const COOLDOWN_MS = 60_000;

/** The most characters of parts one run is given: GitHub allows 65,536 in each, and many may come. */
export const MOST_SANITIZED_CHARACTERS = 300_000;

/** The folders a run makes and removes. */
export interface SanitizerFiles {
  makeFolder: (path: string) => void;
  removeFolder: (path: string) => unknown;
}

const realFiles: SanitizerFiles = {
  makeFolder: (path) => {
    mkdirSync(path, { recursive: true });
  },
  removeFolder: removeTree,
};

export interface SanitizerRunOptions {
  /** The sanitizer brewer's file: its frontmatter and its body. */
  brewer: Pick<ShelvedBrewer, 'brewer' | 'instructions'>;
  /** The agent's block, or what picks it before each run. */
  models: Agent | (() => Promise<Agent>);
  sandbox: boolean;
  env: { base: Env; forced: Env };
  workRoot: string;
  claude: string;
  /**
   * Set when the brewer is a repository's own file, which the run holds as any brewer of a
   * repository's is held: its file tools read nothing outside the scratch folder.
   */
  held?: true;
  /** The shell's brewer runner: claude's runner over the plans it asks for. */
  runner: (claude: string, plan: (start: AttemptStart) => Promise<AttemptPlan>) => BrewerRunner;
  clock: () => Date;
  files?: SanitizerFiles;
  newId?: () => string;
  platform?: NodeJS.Platform;
  /** How long a run may take: the brewer's `deadline`. */
  deadlineMs?: number;
}

/** A part's id in the prompt and the out doc: `issue`, or `comment-<number>`. */
const idOf = (part: OrderPart): string =>
  part.what === 'issue' ? 'issue' : `comment-${part.comment}`;

/** Why a run did not succeed, in the words of its ending. */
const whyNot = (ending: { kind: string; reason?: string; summary?: string }): string =>
  ending.kind === 'failed'
    ? `failed: ${ending.reason}`
    : ending.kind === 'blocked'
      ? `was blocked: ${ending.summary}`
      : `ended ${ending.kind}`;

export const brewerSanitizer = (options: SanitizerRunOptions): OrderSanitizer => {
  const { brewer, instructions } = options.brewer;
  const { models, sandbox, env, workRoot, claude, clock } = options;
  const { files = realFiles, newId = randomUUID, platform = process.platform } = options;
  const deadlineMs = options.deadlineMs ?? durationMs(brewer.deadline);
  // The plan each running attempt asks the runner for, by its key.
  const planned = new Map<string, AttemptPlan>();
  // Made at the first run: a driver that never sanitizes starts no runner.
  let runner: BrewerRunner | undefined;
  let failedAt: number | undefined;

  const run: OrderSanitizer = async (parts, signal) => {
    runner ??= options.runner(claude, async ({ ref }) => {
      const found = planned.get(attemptKey.encode(ref));
      if (found === undefined) throw new Error(`no plan for the sanitizer run ${ref.batchId}`);
      return found;
    });
    const characters = parts.reduce((sum, { text }) => sum + text.length, 0);
    if (characters > MOST_SANITIZED_CHARACTERS) {
      throw new Error(
        `the order's text is ${characters} characters, more than the ${MOST_SANITIZED_CHARACTERS} the sanitizer reads in one run`,
      );
    }
    const id = newId();
    const ref = { batchId: `sanitizer-${id}`, stepId: 'sanitizer', attempt: 1 };
    const key = attemptKey.encode(ref);
    const folder = join(workRoot, 'sanitizer', id);
    const settingsFile = settingsFileOf(workRoot, ref);
    try {
      files.makeFolder(folder);
      files.makeFolder(dirname(settingsFile));
      const inputs = parts.map(
        ({ part, by, text }): PromptInput => ({
          name: idOf(part),
          source: { kind: 'order-part', part, ...(by === undefined ? {} : { by }) },
          text,
        }),
      );
      const block = typeof models === 'function' ? await models() : models;
      planned.set(
        key,
        planAttempt({
          brewer: { ...brewer, model: 'standard', effort: 'small' },
          instructions,
          worktree: folder,
          inputs,
          models: block,
          repoTools: [],
          sandbox,
          settingsFile,
          sessionId: newSessionId(programFor(block.kind, { agent: claudeAgent, programOf })) ?? '',
          env: { ...env, platform },
          ...(options.held === undefined ? {} : { held: options.held }),
        }),
      );
      const running = runner.start({ ref, limits: attemptLimits({ brewer }) });
      const limit = AbortSignal.timeout(deadlineMs);
      const aborted = signal === undefined ? limit : AbortSignal.any([signal, limit]);
      const stop = () => running.stop();
      aborted.addEventListener('abort', stop, { once: true });
      const { ending } = await running.ended.finally(() => {
        aborted.removeEventListener('abort', stop);
      });
      if (ending.kind !== 'succeeded') throw new Error(`the sanitizer ${whyNot(ending)}`);
      const given = new Map(parts.map(({ part }) => [idOf(part), part]));
      return SanitizedOutDoc.parse(ending.output).parts.map((answer) => {
        const part = given.get(answer.id);
        if (part === undefined) {
          throw new Error(`the sanitizer answered for ${answer.id}, which it was not given`);
        }
        return answer.unchanged
          ? { part, unchanged: true }
          : { part, unchanged: false, text: answer.text, reason: answer.reason };
      });
    } finally {
      planned.delete(key);
      await files.removeFolder(folder);
    }
  };

  return async (parts, signal) => {
    if (failedAt !== undefined && clock().getTime() - failedAt < COOLDOWN_MS) {
      throw new Error('the sanitizer failed a moment ago: it runs again in a minute');
    }
    try {
      return await run(parts, signal);
    } catch (error) {
      failedAt = clock().getTime();
      throw error;
    }
  };
};
