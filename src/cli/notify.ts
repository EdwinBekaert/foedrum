// What waits on the engineer, told through the command `notify` of .foedrum/local.jsonc. The
// command gets the message on its standard input, never in its command line, and the message holds
// no text of an issue or a model, since it may go to an outside service.

import { commandLine } from '../checks/gravity.ts';
import { openFollowedPullRequests } from '../engine/approved-plan.ts';
import { breweryIssueOf } from '../engine/claim-order-of.ts';
import { claimedName } from '../engine/claim-orders.ts';
import { effectKey } from '../engine/effect-key.ts';
import type { State } from '../engine/fold.ts';
import { kindOfStop } from '../engine/lane-labels.ts';
import { holdsOf, standingWaits } from '../engine/merge-after.ts';
import { mergeWaits } from '../engine/merge-wait.ts';
import type { Recipes } from '../engine/recipes.ts';
import { type Repositories, recipesFor } from '../engine/shelf.ts';
import { wallClock } from '../engine/wall-clock.ts';
import { type ExecProcess, whyKilled } from '../platform/processes.ts';
import { LocalConfig } from '../schemas/local-config.ts';
import { readJsonc } from '../schemas/read.ts';
import { done, failed } from './command-parts.ts';
import type { CliResult } from './run.ts';

/** What a thing that waits asks of the engineer, as a hand-over names it. */
type NotifyKind = ReturnType<typeof kindOfStop> | 'merge' | 'closed';

/** One thing that waits on the engineer. */
export interface Waiting {
  /** A thing is told once for each key, so a reminder of it has a key of its own. */
  key: string;
  kind: NotifyKind;
  /** The order it is about, as `<name>#<issue>`. */
  name: string;
  /** The address where it waits. */
  url: string;
  /** Told although its kind is handed over. */
  leftToEngineer?: true;
}

/** Local times, `HH:MM`, between which nothing is sent. */
export type QuietHours = NonNullable<LocalConfig['quietHours']>;

/** Its `command` and `quietHours` are read at each pass, so they may change between two. */
export interface NotifierOptions {
  /** The command line for this platform, run through the platform shell. */
  command: string;
  cwd: string;
  exec: ExecProcess;
  clock: () => Date;
  /** The IANA time zone the quiet hours are read in. */
  zone: string;
  quietHours?: QuietHours | undefined;
  /** The kinds that send nothing. */
  handedOver?: readonly NotifyKind[];
  /** Prints a line of serve's output. */
  say: (line: string) => void;
}

interface Notifier {
  add: (waiting: Waiting) => void;
  /**
   * Sends what is due by the clock, and returns it without waiting for the command. What `still`
   * says no longer waits is dropped unsent. On the `last` pass nothing is gathered any longer.
   */
  pass: (still?: (waiting: Waiting) => boolean, last?: boolean) => readonly Waiting[];
  /** Resolves once every command started has ended. */
  settled: () => Promise<void>;
}

/** How long what waits is gathered into one message. */
const GATHER_MS = 60_000;
/** A command that runs longer is killed. */
const COMMAND_TIMEOUT_MS = 30_000;

const ASKS: Record<NotifyKind, string> = {
  question: 'answer a question',
  plan: 'approve a plan',
  stop: 'look at a stop',
  merge: 'merge a pull request',
  closed: 'a pull request waits for a decision, since one it waits for was closed without a merge',
};

const messageFor = (waiting: readonly Omit<Waiting, 'key'>[]): string =>
  waiting.map(({ name, kind, url }) => `${name} waits for you: ${ASKS[kind]}\n${url}\n`).join('');

/** Runs the notify command with `message` on its standard input; why it failed, if it did. */
const runNotify = async (
  exec: ExecProcess,
  command: string,
  cwd: string,
  message: string,
): Promise<string | undefined> => {
  const options = {
    cwd,
    shell: true,
    jobObject: true,
    stdin: message,
    timeoutMs: COMMAND_TIMEOUT_MS,
  };
  const { exitCode, killed, signal, stderr } = await exec(command, [], options);
  const unfinished = (): string | undefined => {
    if (signal !== undefined) return `was ended by ${signal}`;
    // With no exit code and no signal, stderr says why it did not start: after the command line,
    // when the Job Object refused it, which is never printed, since its address may be secret.
    if (exitCode === null) {
      const reason = stderr.replaceAll(`${command}: `, '');
      return `did not start: ${reason.trim().split(/\r?\n/).join(' ')}`;
    }
    return exitCode === 0 ? undefined : `failed with exit code ${exitCode}`;
  };
  const why = whyKilled(killed, COMMAND_TIMEOUT_MS) ?? unfinished();
  return why === undefined ? undefined : `the notify command ${why}`;
};

export const createNotifier = (options: NotifierOptions): Notifier => {
  const { cwd, exec, clock, zone, handedOver = [], say } = options;
  const seen = new Set<string>();
  let held: Waiting[] = [];
  let heldSince = 0;
  let running = Promise.resolve();
  let zoneUnread = false;
  const isQuiet = (now: number): boolean => {
    const { quietHours } = options;
    if (quietHours === undefined || zoneUnread) return false;
    try {
      wallClock(now, zone);
    } catch {
      say(`notify: quiet hours are off, since this machine reports its time zone as ${zone}`);
      zoneUnread = true;
      return false;
    }
    const { from, to } = quietHours;
    const at = new Date(wallClock(now, zone)).toISOString().slice(11, 16);
    return from <= to ? from <= at && at < to : from <= at || at < to;
  };
  return {
    add: (waiting) => {
      if (seen.has(waiting.key)) return;
      if (waiting.leftToEngineer === undefined && handedOver.includes(waiting.kind)) return;
      seen.add(waiting.key);
      if (held.length === 0) heldSince = clock().getTime();
      held.push(waiting);
    },
    pass: (still = () => true, last = false) => {
      for (const gone of held.filter((each) => !still(each))) seen.delete(gone.key);
      held = held.filter(still);
      const now = clock().getTime();
      // Read with nothing held too: a time zone it cannot read is said at once.
      const quiet = isQuiet(now);
      const gathering = !last && now - heldSince < GATHER_MS;
      if (held.length === 0 || gathering || quiet) return [];
      const sent = held;
      held = [];
      const run = runNotify(exec, options.command, cwd, messageFor(sent)).then((failure) => {
        if (failure !== undefined) say(failure);
      });
      running = Promise.all([running, run]).then(() => {});
      return sent;
    },
    settled: () => running,
  };
};

export { kindOfStop };

/**
 * What waits on the engineer in `state`: each Stuck batch, and each open pull request on tap once
 * it is ready to merge. A key is the effect the ledger records once it was told, so a serve started
 * again does not tell it again.
 */
export const waitingIn = (
  state: State,
  {
    brewery,
    hostname,
    recipes,
    repositories,
  }: { brewery: string; hostname: string; recipes?: Recipes; repositories?: Repositories },
): Waiting[] =>
  [...state.batches.values()].flatMap((batch): Waiting[] => {
    const { id: batchId, lane } = batch;
    const issue = breweryIssueOf(state, batch);
    const name =
      issue === undefined
        ? claimedName(batch)
        : `${brewery.slice(brewery.indexOf('/') + 1)}#${issue}`;
    const key = (effect: string): string => effectKey.encode({ batchId, effect });
    if (lane.kind === 'stuck') {
      const repo = issue === undefined ? batch.repo : brewery;
      const url = `https://${hostname}/${repo}/issues/${issue ?? batch.issue}`;
      // A reminder moves `remindAt`, so it is told again.
      return [
        { key: key(`notify.stop.${lane.remindAt}`), kind: kindOfStop(lane.reason), name, url },
      ];
    }
    // A batch sent back to brew a fix is on tap again after more attempts: ready once more.
    const attempts = [...batch.steps.values()].reduce((sum, step) => sum + step.attempts.size, 0);
    const bound = recipes && recipesFor(recipes, state, batchId, repositories);
    const waits = mergeWaits(state, batch, bound);
    return openFollowedPullRequests(batch).flatMap((url): Waiting[] => {
      const holds = holdsOf(batch, url);
      // A pull request nothing ever held keeps the key its message was recorded under.
      const held = holds === 0 ? url : `${url}.${holds}`;
      if (!waits.has(url)) {
        return [{ key: key(`notify.merge.${attempts}.${held}`), kind: 'merge', name, url }];
      }
      return standingWaits(batch, url)
        .filter(({ closed }) => closed)
        .map(({ other }) => ({
          key: key(`notify.closed.${held}.${other}`),
          kind: 'closed',
          name,
          url,
        }));
    });
  });

/**
 * `foedrum notify --test`: an example message through the command that `local`, the text of
 * .foedrum/local.jsonc, names for `platform`, quiet hours or not.
 */
export const sendExample = async (
  local: string | undefined,
  { cwd, platform, exec }: { cwd: string; platform: NodeJS.Platform; exec: ExecProcess },
): Promise<CliResult> => {
  const read = readJsonc(local ?? '{}', LocalConfig);
  if (!read.valid) return failed('notify', `.foedrum/local.jsonc: ${read.reason}`);
  const { notify } = read.value;
  if (notify === undefined) {
    return failed('notify', 'name a command as "notify" in .foedrum/local.jsonc');
  }
  const example = messageFor([{ kind: 'question', name: 'example#1', url: 'https://github.com/' }]);
  const failure = await runNotify(exec, commandLine(notify, platform), cwd, example);
  if (failure !== undefined) return failed('notify', failure);
  return done('Sent an example message.\n');
};
