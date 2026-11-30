// Whether a line ran in the V8 coverage of one test file's process (ADR 0303): the review's side,
// scripts/mutant-coverage/core.ts, reads a line with `runsLine`. Brett's mutants in the engine no
// longer read coverage: each runs the test files Brett names and the batch's (ADR 0489, which
// amends ADR 0431). Pure.

const BYTE_ORDER_MARK = String.fromCodePoint(0xfeff);

// A range of a script that ran `count` times, in UTF-16 offsets of the source V8 compiled.
export interface Range {
  startOffset: number;
  endOffset: number;
  count: number;
}

/**
 * Whether line `line` (from 1) of `source` ran, or undefined when the file has no such line:
 * whether one of its non-blank characters lies in an innermost range that ran. V8 compiles the
 * text after a byte order mark, and type stripping keeps every offset, so the offsets are those of
 * the text without the mark.
 */
export const runsLine = (
  source: string,
  ranges: readonly Range[],
  line: number,
): boolean | undefined => {
  const text = source.startsWith(BYTE_ORDER_MARK) ? source.slice(1) : source;
  let start = 0;
  for (let n = 1; n < line; n += 1) {
    const end = text.indexOf('\n', start);
    if (end === -1) return undefined;
    start = end + 1;
  }
  const end = text.indexOf('\n', start);
  for (let offset = start; offset < (end === -1 ? text.length : end); offset += 1) {
    if (/\s/.test(text.charAt(offset))) continue;
    let innermost: Range | undefined;
    for (const range of ranges) {
      if (offset < range.startOffset || offset >= range.endOffset) continue;
      const width = range.endOffset - range.startOffset;
      if (innermost === undefined || width <= innermost.endOffset - innermost.startOffset) {
        innermost = range;
      }
    }
    if ((innermost?.count ?? 0) > 0) return true;
  }
  return false;
};
