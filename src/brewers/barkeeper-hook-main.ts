// The program the settings of the Barkeeper's session name as its hook.

import { text } from 'node:stream/consumers';
import { setTimeout as sleep } from 'node:timers/promises';
import { barkeeperHook } from './barkeeper-hook.ts';

// Only when run: an import of the built module must read no stdin and end no process.
if (import.meta.main) {
  const { exitCode, stderr } = await barkeeperHook({
    input: () => text(process.stdin),
    wait: (ms) => sleep(ms),
  });
  // Ended by hand: a stdin still open and the pending limit would keep the process alive.
  process.stderr.write(stderr, () => process.exit(exitCode));
}
