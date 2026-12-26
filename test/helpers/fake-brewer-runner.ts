// A scripted brewer runner for engine tests (docs/design/testing/fake-runner.md): each attempt plays the next behaviour
// scripted for its step. What a settled attempt did goes through the real settleAttempt, so the
// tests exercise the same rules the real runner uses.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readClaudeStream } from '../../src/brewers/claude-stream.ts';
import { settleReadings } from '../../src/checks/gravity.ts';
import { attemptKey } from '../../src/engine/attempt-key.ts';
import {
  type AttemptEnd,
  type AttemptFacts,
  type AttemptStart,
  type BrewerRunner,
  noteDenial,
  type RunningAttempt,
  settleAttempt,
} from '../../src/engine/brewer-runner.ts';
import type { AttemptProgress } from '../../src/engine/supervisor.ts';
import type { GravityReading } from '../../src/schemas/events.ts';
import type { BlockerKind } from '../../src/schemas/out-doc.ts';
import type { Question } from '../../src/schemas/step-outcome.ts';

export type Behaviour =
  /** The process ends at once with these facts. */
  | { kind: 'settle'; facts: AttemptFacts }
  /** The process runs, reporting `progress`, until the engine stops it. */
  | { kind: 'hang'; progress: AttemptProgress }
  /** The process died with the runner that ran it: it never ends, and nothing reports it. */
  | { kind: 'lost' }
  /** A check step read these, and ends as the check runner settles them. */
  | { kind: 'read'; readings: readonly GravityReading[] };

/**
 * An out doc with this frontmatter. A plan's body reads as the engine asks of one: its
 * summary, then its assumptions as a list.
 */
export const outDoc = (frontmatter: Record<string, unknown>): string => {
  const { summary, subOrders, assumptions = [] } = frontmatter;
  const listed = Array.isArray(assumptions) ? assumptions.map((each) => `- ${String(each)}\n`) : [];
  const body =
    subOrders === undefined ? "The brewer's notes.\n" : `${String(summary)}\n\n${listed.join('')}`;
  return `---\n${JSON.stringify(frontmatter, null, 2)}\n---\n${body}`;
};

/**
 * A process that ends at once: a clean exit with `doc` and one commit, which counts only for a
 * brewer that produces commits, unless `more` says otherwise.
 */
const settle = (doc: string | undefined, more: Partial<AttemptFacts> = {}): Behaviour => ({
  kind: 'settle',
  facts: {
    exit: { kind: 'exited', code: 0 },
    outDoc: doc,
    denials: 0,
    deniedTools: [],
    turns: 12,
    commits: { kind: 'counted', count: 1 },
    ...more,
  },
});

/**
 * The error claude's result reported when it stopped at `--max-turns` and the fact the reader makes
 * of it, read in process from the recorded stream, so the fake breaks when the real format drifts.
 */
const maxTurnsStop = (): Pick<AttemptFacts, 'streamError' | 'outOfTurns'> => {
  const file = join(import.meta.dirname, '..', 'fixtures', 'claude-stream', 'max-turns.jsonl');
  const reader = readClaudeStream(
    { sessionId: '00000000-0000-4000-8000-000000000059', tools: ['Read'] },
    new Date(0),
  );
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (line !== '') reader.read(line, new Date(0));
  }
  const { streamError, outOfTurns } = reader.facts();
  if (streamError === undefined) throw new Error('max-turns.jsonl reports no error');
  return { streamError, ...(outOfTurns === undefined ? {} : { outOfTurns }) };
};

export const question: Question = {
  q: 'Which database should the cache use?',
  options: ['sqlite', 'redis'],
  recommended: 'sqlite',
  whyBlocking: 'The two need different migrations',
};

/** The behaviours a scripted attempt can have. */
export const behave = {
  succeed: (summary = 'Done'): Behaviour => settle(outDoc({ status: 'done', summary })),
  /** Done, with a brewer's own fields beside the contract's (a verdict, sections). */
  succeedWith: (fields: Record<string, unknown>, summary = 'Done'): Behaviour =>
    settle(outDoc({ status: 'done', summary, ...fields })),
  /** The out doc says done, but the brewer committed nothing. */
  succeedWithoutCommit: (summary = 'Done'): Behaviour =>
    settle(outDoc({ status: 'done', summary }), { commits: { kind: 'counted', count: 0 } }),
  /** A retryable failure is reported in the out doc; a non-retryable one never starts. */
  fail: (retryable: boolean): Behaviour =>
    retryable
      ? settle(outDoc({ status: 'failed', summary: 'The migration does not apply' }))
      : settle(undefined, {
          exit: { kind: 'unstartable', reason: 'claude was not found on PATH' },
          turns: 0,
        }),
  hang: (progress: AttemptProgress): Behaviour => ({ kind: 'hang', progress }),
  /** The brewer could not be prepared or started: claude never ran, and `reason` is why. */
  cannotStart: (reason: string): Behaviour => ({
    kind: 'settle',
    facts: {
      exit: { kind: 'unstartable', reason },
      outDoc: undefined,
      denials: 0,
      deniedTools: [],
      turns: 0,
    },
  }),
  /** The brewer process dies mid-step, after writing half an out doc. */
  crash: (): Behaviour =>
    settle('---\n{ "status": "do', { exit: { kind: 'killed', signal: 'SIGSEGV' }, turns: 7 }),
  lost: (): Behaviour => ({ kind: 'lost' }),
  read: (readings: readonly GravityReading[]): Behaviour => ({ kind: 'read', readings }),
  /** The stream is not stream-json, whatever the out doc says. */
  garbage: (): Behaviour =>
    settle(outDoc({ status: 'done', summary: 'Done' }), { garbage: '\u0000\u0007 Abort trap' }),
  /** A clean exit with this out doc, written as it is. */
  writes: (doc: string): Behaviour => settle(doc),
  missingOutDoc: (): Behaviour => settle(undefined),
  invalidOutDoc: (): Behaviour => settle(outDoc({ status: 'finished', summary: 'Done' })),
  /** claude stopped at `--max-turns` after its init, as the recorded stream shows: exit 1. */
  exceedBudget: (turns: number): Behaviour =>
    settle(undefined, {
      exit: { kind: 'exited', code: 1 },
      ...maxTurnsStop(),
      turns,
      sessionStarted: true,
    }),
  needInput: (questions: readonly Question[] = [question]): Behaviour =>
    settle(outDoc({ status: 'needs_input', summary: 'Needs a decision', questions })),
  blocked: (blockerKind: BlockerKind, summary = 'Blocked'): Behaviour =>
    settle(outDoc({ status: 'blocked', summary, blockerKind })),
  /** The runner stopped the brewer when its permission denials reached `maxDenials`. */
  denialStorm: (tools: readonly string[]): Behaviour => {
    const denials = tools.reduce(noteDenial, { denials: 0, deniedTools: [] });
    return settle(undefined, { exit: { kind: 'stopped' }, ...denials, turns: tools.length });
  },
};

export interface FakeBrewerRunner extends BrewerRunner {
  /** Every attempt started, in order. */
  readonly started: AttemptStart[];
  /** The attempts stopped by the engine, by attempt key. */
  readonly stopped: string[];
}

/**
 * A runner whose attempts at each step play `scripts[stepId]` in turn, or what `scripts` returns
 * for the attempt when it is a function.
 */
export const fakeBrewerRunner = (
  scripts:
    | Readonly<Record<string, readonly Behaviour[]>>
    | ((attempt: AttemptStart) => Behaviour | undefined),
  options: {
    /**
     * The session claude's init reported for the attempt, on every end of a process that
     * started; none by default.
     */
    session?: (attempt: AttemptStart) => AttemptEnd['session'];
  } = {},
): FakeBrewerRunner => {
  const queues = new Map(
    typeof scripts === 'function'
      ? []
      : Object.entries(scripts).map(([stepId, list]) => [stepId, [...list]]),
  );
  const running = new Map<string, AttemptProgress>();
  const started: AttemptStart[] = [];
  const stopped: string[] = [];

  const start = (attempt: AttemptStart): RunningAttempt => {
    started.push(attempt);
    const key = attemptKey.encode(attempt.ref);
    const behaviour =
      typeof scripts === 'function' ? scripts(attempt) : queues.get(attempt.ref.stepId)?.shift();
    if (behaviour === undefined) throw new Error(`No behaviour scripted for ${key}`);
    // The out doc's text as read, as the real runner ends with it.
    const end = (facts: AttemptFacts): AttemptEnd => {
      const session = facts.exit.kind === 'unstartable' ? undefined : options.session?.(attempt);
      return {
        ending: settleAttempt(facts, attempt.limits),
        ...(facts.outDoc === undefined ? {} : { outDoc: facts.outDoc }),
        ...(session === undefined ? {} : { session }),
      };
    };
    switch (behaviour.kind) {
      case 'settle':
        return { ended: Promise.resolve().then(() => end(behaviour.facts)), stop: () => {} };
      case 'hang': {
        running.set(key, behaviour.progress);
        let stop = (): void => {};
        const ended = new Promise<AttemptEnd>((resolve, reject) => {
          stop = () => {
            if (!running.delete(key)) return;
            stopped.push(key);
            const facts: AttemptFacts = {
              exit: { kind: 'stopped' },
              outDoc: undefined,
              denials: 0,
              deniedTools: [],
              turns: behaviour.progress.turnsWithoutProgress,
            };
            try {
              resolve(end(facts));
            } catch (error) {
              reject(error);
            }
          };
        });
        return { ended, stop };
      }
      case 'lost':
        return { ended: new Promise<AttemptEnd>(() => {}), stop: () => {} };
      case 'read': {
        const { readings } = behaviour;
        const ended = Promise.resolve().then(() => ({
          ending: settleReadings(readings),
          readings,
        }));
        return { ended, stop: () => {} };
      }
      default: {
        const unhandled: never = behaviour;
        throw new Error(`Unhandled behaviour ${JSON.stringify(unhandled)}`);
      }
    }
  };

  return {
    started,
    stopped,
    start,
    progress: (ref) => running.get(attemptKey.encode(ref)),
  };
};
