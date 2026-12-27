// The program the settings of the Barkeeper's session name as its status line.

import { text } from 'node:stream/consumers';
import { statusLine } from './barkeeper-status-line.ts';

// Only when run: an import of the built module must read no stdin.
if (import.meta.main) {
  process.stdout.write(statusLine(await text(process.stdin), new Date()));
}
