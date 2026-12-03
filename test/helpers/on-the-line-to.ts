// A fake git whose answer to "is this commit on the line to that head" depends on the head (ADR 0452,
// ADR 0488): a reader that asks about another head than the one it should get the opposite answer, so
// it fails the test that expects the right one.

import type { Git } from '../../src/workspace/git.ts';

/**
 * `inner`, except that every `merge-base --is-ancestor <commit> <of>` is answered here. A commit is on
 * the line to `head` unless it is in `offLine`; to any other head the answer is the opposite, so a
 * reader that passes the wrong head sees the merge on the line when it is not, and off it when it is.
 */
export const onTheLineTo =
  (inner: Git, head: string, offLine: readonly string[] = []): Git =>
  (cwd, args, options) => {
    if (args[0] !== 'merge-base' || args[1] !== '--is-ancestor') return inner(cwd, args, options);
    const off = offLine.includes(args[2] ?? '');
    const onLine = args[3] === head ? !off : off;
    return Promise.resolve({ code: onLine ? 0 : 1, stdout: '', stderr: '' });
  };
