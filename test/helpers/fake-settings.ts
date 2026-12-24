// The Brewery's files as serve's shell reads and watches them, held by a test: `write` changes what
// the next read gives and reports it as the operating system would, `change` changes it with no
// report. No file and no watcher.

import type { ServeShell } from '../../src/cli/serve.ts';
import type { ServeInputs } from '../../src/cli/serve-config.ts';

type Files = ServeInputs['files'];

export const fakeSettings = (start: Files) => {
  let files = start;
  let failure: Error | undefined;
  const watching = new Set<() => void>();
  const report = (): void => {
    for (const changed of watching) changed();
  };
  const change = (next: Partial<Files>): void => {
    files = { ...files, ...next };
  };
  const settings: NonNullable<ServeShell['settings']> = {
    read: () => {
      if (failure !== undefined) throw failure;
      return files;
    },
    watch: (changed) => {
      watching.add(changed);
      return () => void watching.delete(changed);
    },
  };
  return {
    settings,
    change,
    write: (next: Partial<Files>): void => {
      change(next);
      report();
    },
    /** Every read throws `error` until it is mended with `undefined`. */
    fail: (error: Error | undefined): void => {
      failure = error;
      report();
    },
    report,
    /** How many watches are on: none once each was stopped. */
    watching: (): number => watching.size,
  };
};
