// Text a brewer or an issue wrote, as one line that GitHub renders as it is. Pure, and apart from the
// status comment so that the release of a claim can show it without importing the comment.

// A keyword after anything but an ASCII letter or digit, the word boundary GitHub reads: emphasis
// with `_` around it starts a word once GitHub renders it (`_fixes #3_`), and so does `é`.
export const KEYWORD =
  /(?<![A-Za-z0-9])(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)[^A-Za-z0-9]*(?=#|GH-|[\w.-]+\/[\w.-]+#|https?:)/giu;

/**
 * `text` without a closing keyword before an issue reference, which `plainWithin` would leave
 * before its escaped `#`. A removal can make what it removes again (`closes closes #3`), so it
 * goes on until nothing is left to remove.
 */
export const withoutClosingKeywords = (text: string): string => {
  let out = text;
  for (let before = ''; before !== out; ) {
    before = out;
    out = out.replace(KEYWORD, '');
  }
  return out;
};

/** HTML's characters and `@`, as the entities GitHub shows as themselves. */
const entities: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '@': '&#64;',
};

/** One character as GitHub shows it as itself: Markdown's escaped, the rest of `entities`. */
const shownAsItself = (char: string): string =>
  entities[char] ?? (/[\\`*_[\]#|~!]/.test(char) ? `\\${char}` : char);

/**
 * `text`, which a brewer or an issue wrote, as one line of at most `most` characters that
 * GitHub renders as it is: no Markdown, no HTML (so no marker), and no mention. It is cut after
 * escaping, between characters, so no escape is cut in half and the line never grows past
 * `most`.
 */
export const plainWithin = (text: string, most: number): string => {
  const shown = [...text.replace(/\s+/g, ' ').trim()].map(shownAsItself);
  const whole = shown.join('');
  if (whole.length <= most) return whole;
  let line = '';
  for (const each of shown) {
    if (line.length + each.length > most - 1) break;
    line += each;
  }
  return `${line}…`;
};

/** `text` as `plainWithin` shows it, with no cut: for a reader who needs every word of it. */
export const plainWhole = (text: string): string => plainWithin(text, Number.POSITIVE_INFINITY);
