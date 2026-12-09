// A name or a line an outside party wrote, quoted so it stays on its line. It imports nothing, so
// the schemas, which the engine's modules import, can reach it without a cycle.

const LINE_SEPARATOR = String.fromCodePoint(0x2028);
const PARAGRAPH_SEPARATOR = String.fromCodePoint(0x2029);

/** The text quoted as JSON, a line separator escaped too. */
export const quoted = (text: string): string =>
  JSON.stringify(text)
    .replaceAll(LINE_SEPARATOR, '\\u2028')
    .replaceAll(PARAGRAPH_SEPARATOR, '\\u2029');
