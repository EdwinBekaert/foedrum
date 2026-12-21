// A change that moves a block, as the plain diff the engine parses and the coloured diff git prints
// for the same change (`--color-moved=blocks`): the colours are the ones adr-list.ts's helpers use.
//
// The file before: `rate`, `limit` and `keep`. The file after: `keep`, then `rate` and `limit`
// moved below it, then `fresh` written new. In the edited form `limit` is also changed on its way.

import { removed, written } from './adr-list.ts';

const ESC = '\u001b';

export const RATE = 'export const rate = (n: number) => (n > 10 ? 10 : n);';
export const LIMIT = 'export const limit = (n: number) => (n < 0 ? 0 : n);';
export const EDITED = 'export const limit = (n: number) => (n < 1 ? 1 : n);';
export const KEEP = 'export const keep = 1;';
export const FRESH = 'export const fresh = (n: number) => n * 3;';

/** The file after the change: `rate` is line 2, `limit` line 3 and `fresh` line 4. */
export const movedFile = [KEEP, RATE, LIMIT, FRESH, ''].join('\n');

/** The same file with `limit` edited as it moved. */
export const editedFile = [KEEP, RATE, EDITED, FRESH, ''].join('\n');

/** The change as `git diff --no-color --unified=0` prints it: the moved lines are plain added ones. */
export const plainMoveDiff = (path: string, limit: string = LIMIT): string =>
  [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    '@@ -1,2 +0,0 @@',
    `-${RATE}`,
    `-${LIMIT}`,
    '@@ -3,0 +2,3 @@',
    `+${RATE}`,
    `+${limit}`,
    `+${FRESH}`,
    '',
  ].join('\n');

const oldMoved = (text: string): string => `${ESC}[1;35m-${ESC}[m${ESC}[1;35m${text}${ESC}[m`;

const hunk = (header: string): string => `${ESC}[36m${header}${ESC}[m`;

/** The file after a round that only moves `rate` and `limit` from above `keep` to below it. */
export const afterOnlyMove = [KEEP, RATE, LIMIT, ''].join('\n');

/** That round as `git diff --no-color --unified=0` prints it: every added line is a moved one. */
export const plainOnlyMoveDiff = (path: string): string =>
  [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    '@@ -1,2 +0,0 @@',
    `-${RATE}`,
    `-${LIMIT}`,
    '@@ -3,0 +2,2 @@',
    `+${RATE}`,
    `+${LIMIT}`,
    '',
  ].join('\n');

/** The same round as git colours it, with `paint` as the colour of each added line. */
export const colouredOnlyMoveDiff = (path: string, paint: (text: string) => string): string =>
  [
    `${ESC}[1mdiff --git a/${path} b/${path}${ESC}[m`,
    `${ESC}[1m--- a/${path}${ESC}[m`,
    `${ESC}[1m+++ b/${path}${ESC}[m`,
    hunk('@@ -1,2 +0,0 @@'),
    oldMoved(RATE),
    oldMoved(LIMIT),
    hunk('@@ -3,0 +2,2 @@'),
    paint(RATE),
    paint(LIMIT),
    '',
  ].join('\n');

// A round that moves one line above the line a verdict sits on. The moved line's text is also the
// text of a line that stays below, so a reader that does not skip the moved line takes the staying
// one for it.
export const TOTAL = 'export const total = (a: number, b: number) => a + b;';
export const SHARED = 'export const shared = (n: number) => n * 2 + 1;';

/** The file before the round: `total` is line 2, and `shared` is line 3 and line 4. */
export const beforeSharedMove = [KEEP, TOTAL, SHARED, SHARED, ''].join('\n');

/** The file after it: the last `shared` is moved above `total`, which is line 3 now. */
export const afterSharedMove = [KEEP, SHARED, TOTAL, SHARED, ''].join('\n');

/** That round as `git diff --no-color --unified=0` prints it. */
export const plainSharedMoveDiff = (path: string): string =>
  [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    '@@ -1,0 +2 @@',
    `+${SHARED}`,
    '@@ -4 +4,0 @@',
    `-${SHARED}`,
    '',
  ].join('\n');

/** The same round as git colours it, with `paint` as the colour of the added line. */
export const colouredSharedMoveDiff = (path: string, paint: (text: string) => string): string =>
  [
    `${ESC}[1mdiff --git a/${path} b/${path}${ESC}[m`,
    `${ESC}[1m--- a/${path}${ESC}[m`,
    `${ESC}[1m+++ b/${path}${ESC}[m`,
    hunk('@@ -1,0 +2 @@'),
    paint(SHARED),
    hunk('@@ -4 +4,0 @@'),
    oldMoved(SHARED),
    '',
  ].join('\n');

/**
 * What git prints for `plainMoveDiff` with `paint` as the colour of each moved line. With
 * `edited`, `limit` is written new: its old line is removed plain, not moved.
 */
export const colouredMoveDiff = (
  path: string,
  paint: (text: string) => string,
  { edited = false }: { edited?: boolean } = {},
): string =>
  [
    `${ESC}[1mdiff --git a/${path} b/${path}${ESC}[m`,
    `${ESC}[1m--- a/${path}${ESC}[m`,
    `${ESC}[1m+++ b/${path}${ESC}[m`,
    hunk('@@ -1,2 +0,0 @@'),
    oldMoved(RATE),
    edited ? removed(LIMIT) : oldMoved(LIMIT),
    hunk('@@ -3,0 +2,3 @@'),
    paint(RATE),
    edited ? written(EDITED) : paint(LIMIT),
    written(FRESH),
    '',
  ].join('\n');
