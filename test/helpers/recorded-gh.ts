// What gh printed to the GitHub client's calls, recorded once against the local fake GitHub
// (test/fixtures/gh/client/, whose README says how), for the client's tests on gh's own output
// without a process (ADR 0021, ADR 1620).

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { ExecProcess } from '../../src/platform/processes.ts';
import type { GhCall } from './fake-gh.ts';

const recording = z.object({
  calls: z.array(
    z.object({
      args: z.array(z.string()),
      stdin: z.string().optional(),
      exitCode: z.number().nullable(),
      stdout: z.string(),
      stderr: z.string(),
    }),
  ),
});

/**
 * A `gh` that answers each call with what gh printed to the same arguments and input in the
 * recording `name`, each recorded answer once. A call the recording holds no answer for fails as
 * gh fails before GitHub answers, and is listed by `unanswered`; `unused` lists the recorded calls
 * no one made.
 */
export const ghOnRecording = (name: string) => {
  const { calls } = recording.parse(
    JSON.parse(
      readFileSync(
        join(import.meta.dirname, '..', 'fixtures', 'gh', 'client', `${name}.json`),
        'utf8',
      ),
    ),
  );
  const used = new Set<number>();
  const asked: GhCall[] = [];
  const unanswered: string[] = [];
  const exec: ExecProcess = async (file, args, options) => {
    asked.push({ file, args, options });
    const at = calls.findIndex(
      (each, i) =>
        !used.has(i) &&
        file === 'gh' &&
        each.args.join('\0') === args.join('\0') &&
        each.stdin === options.stdin,
    );
    const call = calls[at];
    if (call === undefined) {
      const line = `${file} ${args.join(' ')}`;
      unanswered.push(line);
      const stderr = `no recorded answer to ${line}\n`;
      return { exitCode: 1, stdout: '', stderr, output: stderr };
    }
    used.add(at);
    return {
      exitCode: call.exitCode,
      stdout: call.stdout,
      stderr: call.stderr,
      output: `${call.stdout}${call.stderr}`,
    };
  };
  return {
    exec,
    calls: asked,
    unanswered: () => [...unanswered],
    unused: () => calls.flatMap((call, i) => (used.has(i) ? [] : [`gh ${call.args.join(' ')}`])),
  };
};
