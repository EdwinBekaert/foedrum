// Reading a thrown value, which may be anything: an Error, a string, a node:sqlite error.

/**
 * What a thrown value says: an Error's message as text, or any other value's `String()`. The
 * result is a string for every input, also for an Error whose message is not one.
 */
export const messageOf = (error: unknown): string =>
  error instanceof Error ? String(error.message) : String(error);

/** The first line of `text`, at any line or paragraph end a terminal or a line reader takes for one. */
export const firstLineOf = (text: string): string =>
  text.split(/\r\n?|\n|\x85|[\p{Zl}\p{Zp}]/u, 1)[0] ?? '';

/** The last line of `text` that is not blank, trimmed. */
export const lastLine = (text: string): string | undefined =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .at(-1);

/** The lines of `text` that are not blank, each trimmed, in one line with "; " between them. */
export const joinedWithSemicolons = (text: string): string =>
  // Not one regex over the blanks around a line feed: it is not linear on a run without one.
  text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .join('; ');

/** The `code` a thrown value carries as a string (`ENOENT`, `EPERM`), or undefined. */
export const errorCode = (error: unknown): string | undefined =>
  error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;

/**
 * The SQLite result code a node:sqlite error carries in `errcode`, or undefined. Its `code` is
 * always `ERR_SQLITE_ERROR`, so `errorCode` cannot tell one SQLite failure from another.
 */
export const sqliteErrorCode = (error: unknown): number | undefined =>
  error instanceof Error && 'errcode' in error && typeof error.errcode === 'number'
    ? error.errcode
    : undefined;

// SQLite's primary result code when another connection holds a lock it needs; its extended codes
// (SQLITE_BUSY_RECOVERY, SQLITE_BUSY_SNAPSHOT) keep it in their low byte.
const SQLITE_BUSY = 5;

/** Whether a node:sqlite error is SQLITE_BUSY, in its primary or an extended code. */
export const isSqliteBusy = (error: unknown): boolean => {
  const code = sqliteErrorCode(error);
  return code !== undefined && (code & 0xff) === SQLITE_BUSY;
};
