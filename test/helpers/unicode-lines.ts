// The lines a reader sees in a text.

/** Every line break of Unicode, not only the line feed. */
export const linesOf = (text: string): string[] =>
  text
    .replaceAll(String.fromCodePoint(0x2028), '\n')
    .replaceAll(String.fromCodePoint(0x2029), '\n')
    .split(/\r\n|\n|\r/);
