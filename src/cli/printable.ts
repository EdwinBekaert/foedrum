// Every control character but the line feed, DEL and the C1 controls: model-written text in the
// event log (a Stuck summary, a failure reason) must not move the cursor, rewrite earlier lines
// or set the clipboard (OSC 52) when it is printed.
// biome-ignore lint/suspicious/noControlCharactersInRegex: finding control characters is its job
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g;

/** The text with each control character but the line feed shown as a `\uXXXX` escape. */
export const printable = (text: string): string =>
  text.replace(CONTROL, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);

/** The line feed and the Unicode line and paragraph separators, which end a line. */
const BREAKS = new Set([0x0a, 0x2028, 0x2029]);

/** `text` with each line break shown as a `\uXXXX` escape, as `printable` shows the rest. */
export const oneLine = (text: string): string =>
  [...text]
    .map((char) => {
      const code = char.codePointAt(0) ?? 0;
      return BREAKS.has(code) ? `\\u${code.toString(16).padStart(4, '0')}` : char;
    })
    .join('');
