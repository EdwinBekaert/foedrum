// A fake git's diffs as the real git and its runner give them: narrowed by a call's pathspecs, and
// killed once it prints past the call's output limit.

import { DEFAULT_MAX_OUTPUT_BYTES } from '../../src/platform/processes.ts';
import { type Git, runGitWith } from '../../src/workspace/git.ts';

/** A diff whose part for each file is in `parts`, narrowed to the files the call's pathspecs name. */
export const narrowedDiff = (
  args: readonly string[],
  parts: Readonly<Record<string, string>>,
): string => {
  const specs = args.slice(args.indexOf('--') + 1).map((spec) => spec.replace(/^:\(literal\)/, ''));
  return Object.entries(parts)
    .filter(([file]) => specs.length === 0 || specs.includes(file))
    .map(([, part]) => part)
    .join('');
};

/**
 * The parts of new binary files, as `--text` prints them: each under the 16 MiB a diff read holds,
 * and past it together.
 */
export const largeBinaries = (): Record<string, string> =>
  Object.fromEntries(
    ['assets/comic.pdf', 'assets/panel.png'].map((file) => [
      file,
      [
        `diff --git a/${file} b/${file}`,
        'new file mode 100644',
        '--- /dev/null',
        `+++ b/${file}`,
        '@@ -0,0 +1 @@',
        `+${'x'.repeat(9 * 1024 * 1024)}`,
        '',
      ].join('\n'),
    ]),
  );

/** `git` behind the engine's own runner, which kills a call that prints past its output limit. */
export const cappedGit =
  (git: Git): Git =>
  (cwd, args, options) =>
    runGitWith(async () => {
      const { code, stdout, stderr } = await git(cwd, args, options);
      const limit = options?.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
      return Buffer.byteLength(stdout) > limit
        ? { exitCode: null, stdout: '', stderr: '', output: '', killed: 'too-much-output' }
        : { exitCode: code, stdout, stderr, output: '' };
    })(cwd, args, options);
