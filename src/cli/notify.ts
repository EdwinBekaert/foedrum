// What waits on the engineer, told through the command `notify` of .foedrum/local.jsonc. The
// command gets the message on its standard input, never in its command line, and the message holds
// no text of an issue or a model, since it may go to an outside service.

import type { ExecProcess } from '../platform/processes.ts';
import type { StuckReason } from '../schemas/events.ts';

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
  /** Sends what is due by the clock, and returns without waiting for the command. */
  pass: () => void;
}

export const createNotifier = (_options: NotifierOptions): Notifier => {
  throw new Error('not implemented');
};

/** The kind of what a batch that is Stuck for `reason` asks of the engineer. */
export const kindOfStop = (_reason: StuckReason): NotifyKind => {
  throw new Error('not implemented');
};
