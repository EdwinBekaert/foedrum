// What the branch push's secret scan finds in a commit of the Brewery's audits branch, read by the
// real scan's own readers (`scanMessages`, `scanPatches`) over a `git log` text built from the
// commit's message and the files it adds. The Brewery's clone holds no commit of the repository a
// stocktake read, so a 40-character hexadecimal word is a key to it, in the message, a path or a line.

import { scanMessages, scanPatches } from '../../src/formats/commit-scan.ts';
import type { ScanFinding } from '../../src/schemas/store.ts';

const patchOf = (path: string, text: string): string[] => {
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return [
    `diff --git a/${path} b/${path}`,
    'new file mode 100644',
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((line) => `+${line}`),
  ];
};

/** The findings of the scan for commit `commit` whose message is `message` and which adds `files`. */
export const auditsScan = (
  commit: string,
  message: string,
  files: Readonly<Record<string, string>>,
): ScanFinding[] => {
  const none = () => false;
  const messages = `\0${commit}\n${message}`;
  const patches = [`\0${commit}`, ...Object.entries(files).flatMap(([p, t]) => patchOf(p, t))];
  return [...scanMessages(messages, none), ...scanPatches(patches.join('\n'), none)];
};
