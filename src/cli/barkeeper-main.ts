// `foedrum barkeeper` on the real machine: the engineer's assistant in a claude session of its own.

import type { ForegroundProcess, LaunchProcess } from '../platform/processes.ts';
import type { SignalSource } from './serve-shell.ts';

/** What of this machine the Barkeeper's session opens on, where a test gives fakes. */
export interface BarkeeperShell {
  platform: NodeJS.Platform;
  /** The person's home folder. */
  home: string;
  /** Whether standard input is a terminal claude can take. */
  tty: boolean;
  /** Runs claude with the terminal until the engineer ends it. */
  claude: ForegroundProcess;
  /** Where a hangup and an interrupt arrive. */
  signals: SignalSource;
  /** Writes one line to the terminal. */
  say: (line: string) => void;
  /** Starts the launcher of a new terminal window. */
  launch: LaunchProcess;
}
