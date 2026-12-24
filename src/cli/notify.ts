// What waits on the engineer, told through the command `notify` of .foedrum/local.jsonc. The
// command gets the message on its standard input, never in its command line, and the message holds
// no text of an issue or a model, since it may go to an outside service.

import { commandLine } from '../checks/gravity.ts';
import { breweryIssueOf } from '../engine/claim-order-of.ts';
import { claimedName } from '../engine/claim-orders.ts';
import { effectKey } from '../engine/effect-key.ts';
import type { State } from '../engine/fold.ts';
import { stopAsks } from '../engine/lane-labels.ts';
import { wallClock } from '../engine/wall-clock.ts';
import { type ExecProcess, whyKilled } from '../platform/processes.ts';
import type { StuckReason } from '../schemas/events.ts';
import { LocalConfig } from '../schemas/local-config.ts';
import { readJsonc } from '../schemas/read.ts';
import type { CliResult } from './run.ts';

/** What a thing that waits asks of the engineer, as a hand-over names it. */
export type NotifyKind = 'question' | 'plan' | 'stop' | 'merge';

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
export interface QuietHours {
  from: string;
  to: string;
}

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

export interface Notifier {
  add: (waiting: Waiting) => void;
  /**
   * Sends what is due by the clock, and returns it without waiting for the command. What `still`
   * says no longer waits is dropped unsent.
   */
  pass: (still?: (waiting: Waiting) => boolean) => readonly Waiting[];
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
  const options = { cwd, shell: true, stdin: message, timeoutMs: COMMAND_TIMEOUT_MS };
  const { exitCode, killed } = await exec(command, [], options);
  const why =
    whyKilled(killed, COMMAND_TIMEOUT_MS) ??
    (exitCode === 0 ? undefined : `failed with exit code ${exitCode}`);
  return why === undefined ? undefined : `the notify command ${why}`;
};

export const createNotifier = ({
  command,
  cwd,
  exec,
  clock,
  zone,
  quietHours,
  handedOver = [],
  say,
}: NotifierOptions): Notifier => {
  const seen = new Set<string>();
  let held: Waiting[] = [];
  let heldSince = 0;
  let quiet = quietHours;
  if (quiet !== undefined) {
    try {
      wallClock(clock().getTime(), zone);
    } catch {
      say(`notify: quiet hours are off, since this machine reports its time zone as ${zone}`);
      quiet = undefined;
    }
  }
  const isQuiet = (now: number): boolean => {
    if (quiet === undefined) return false;
    const { from, to } = quiet;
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
    pass: (still = () => true) => {
      for (const gone of held.filter((each) => !still(each))) seen.delete(gone.key);
      held = held.filter(still);
      const now = clock().getTime();
      if (held.length === 0 || now - heldSince < GATHER_MS || isQuiet(now)) return [];
      const sent = held;
      held = [];
      void runNotify(exec, command, cwd, messageFor(sent)).then((failure) => {
        if (failure !== undefined) say(failure);
      });
      return sent;
    },
  };
};

/** The kind of what a batch that is Stuck for `reason` asks of the engineer. */
export const kindOfStop = (reason: StuckReason): NotifyKind => stopAsks(reason);

/**
 * What waits on the engineer in `state`: each Stuck batch and each open pull request on tap. A key
 * is the effect the ledger records once it was told, so a serve started again does not tell it
 * again.
 */
export const waitingIn = (
  state: State,
  { brewery, hostname }: { brewery: string; hostname: string },
): Waiting[] =>
  [...state.batches.values()].flatMap((batch) => {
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
    if (lane.kind !== 'on_tap') return [];
    // A batch sent back to brew a fix is on tap again after more attempts: ready once more.
    const attempts = [...batch.steps.values()].reduce((sum, step) => sum + step.attempts.size, 0);
    return lane.pullRequests
      .filter((url) => batch.pullRequestEnds?.[url] === undefined)
      .map((url) => ({
        key: key(`notify.merge.${attempts}.${url}`),
        kind: 'merge' as const,
        name,
        url,
      }));
  });

const refused = (why: string): CliResult => ({
  exitCode: 1,
  stdout: '',
  stderr: `foedrum notify: ${why}\n`,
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
  if (!read.valid) return refused(`.foedrum/local.jsonc: ${read.reason}`);
  const { notify } = read.value;
  if (notify === undefined) return refused('name a command as "notify" in .foedrum/local.jsonc');
  const example = messageFor([{ kind: 'question', name: 'example#1', url: 'https://github.com/' }]);
  const failure = await runNotify(exec, commandLine(notify, platform), cwd, example);
  if (failure !== undefined) return refused(failure);
  return { exitCode: 0, stdout: 'Sent an example message.\n', stderr: '' };
};
