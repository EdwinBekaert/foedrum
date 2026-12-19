// The patch git prints for a commit that renames a file and changes one of its two lines, with
// rename detection on and off, so a test's fake git answers as git does for the options it is given
// (Brewery #401): no process starts.

/** The path the renamed file had in the base. */
export const OLD_PATH = 'test/default-nip.test.ts';
/** The path the commit renames it to: the one the commit publishes. */
export const NEW_PATH = 'test/default-pint.test.ts';

/** The options that turn rename detection on or off in `git log` and `git diff`. */
const RENAME_OPTION = /^(?:-M|--find-renames|--renames$|--no-renames$)/;

/** Whether git detects renames in a patch read with `args`: the last rename option decides. */
export const renamesOn = (args: readonly string[]): boolean => {
  const last = args.filter((arg) => RENAME_OPTION.test(arg)).at(-1);
  return last !== undefined && last !== '--no-renames';
};

/** `args` without any rename option, so a test pins the rest of a patch read, not which option. */
export const withoutRenameOption = (args: readonly string[]): string[] =>
  args.filter((arg) => !RENAME_OPTION.test(arg));

/**
 * The `diff --git` part of the patch of a commit that renames `OLD_PATH` to `NEW_PATH`: its first
 * line, `const first = 1;`, becomes `first`, and its second, `kept`, stays as it was. With rename
 * detection on git shows the one changed line of one file; with it off, the old file deleted and the
 * new one added whole, every line of it an added one.
 */
export const renamePatch = (args: readonly string[], first: string, kept: string): string =>
  renamesOn(args)
    ? [
        `diff --git a/${OLD_PATH} b/${NEW_PATH}`,
        'similarity index 89%',
        `rename from ${OLD_PATH}`,
        `rename to ${NEW_PATH}`,
        'index 1111111..2222222 100644',
        `--- a/${OLD_PATH}`,
        `+++ b/${NEW_PATH}`,
        '@@ -1 +1 @@',
        '-const first = 1;',
        `+${first}`,
        '',
      ].join('\n')
    : [
        `diff --git a/${OLD_PATH} b/${OLD_PATH}`,
        'deleted file mode 100644',
        'index 1111111..0000000',
        `--- a/${OLD_PATH}`,
        '+++ /dev/null',
        '@@ -1,2 +0,0 @@',
        '-const first = 1;',
        `-${kept}`,
        `diff --git a/${NEW_PATH} b/${NEW_PATH}`,
        'new file mode 100644',
        'index 0000000..2222222',
        '--- /dev/null',
        `+++ b/${NEW_PATH}`,
        '@@ -0,0 +1,2 @@',
        `+${first}`,
        `+${kept}`,
        '',
      ].join('\n');
