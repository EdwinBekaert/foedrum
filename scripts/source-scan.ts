// Reads TypeScript source as text for the guards of `npm run check`: which parts are code and
// which are comments, strings and regular expressions.

// The keywords after which a `/` starts a regular expression, not a division.
const REGEX_AFTER =
  /(?<![\w$.])(?:return|typeof|instanceof|in|of|case|delete|void|throw|new|yield|await)\s*$/;

export interface Literal {
  start: number;
  value: string;
}

// The source with comments and the contents of strings, templates and regular expressions blanked
// (newlines and the quotes themselves kept, so offsets and lines stay), and its string literals.
// A template's `${…}` stays code. `comments` holds each comment's start and end offsets.
export const scan = (
  source: string,
): { code: string; literals: Literal[]; comments: [number, number][] } => {
  const code = source.split('');
  const literals: Literal[] = [];
  const comments: [number, number][] = [];
  const blank = (from: number, to: number) => {
    for (let i = from; i < to; i++) if (code[i] !== '\n') code[i] = ' ';
  };
  // Brace depths of the `${…}` the scan is in, innermost last.
  const templates: number[] = [];
  let depth = 0;
  // The last character of code that is not blank: a `/` after it starts a regular expression.
  let previous = '';
  let i = 0;
  // From the quote at `from`, or inside a template, to the end of the string or `${`.
  const stringFrom = (from: number, quote: string): number => {
    let j = from + 1;
    while (j < source.length && source[j] !== quote) {
      if (quote === '`' && source.startsWith('${', j)) break;
      if (quote !== '`' && source[j] === '\n') break;
      j += source[j] === '\\' ? 2 : 1;
    }
    literals.push({ start: from, value: source.slice(from + 1, j) });
    blank(from + 1, j);
    return j;
  };
  while (i < source.length) {
    const char = source[i] ?? '';
    if (source.startsWith('//', i)) {
      const end = source.indexOf('\n', i);
      const to = end === -1 ? source.length : end;
      comments.push([i, to]);
      blank(i, to);
      i = to;
    } else if (source.startsWith('/*', i)) {
      const end = source.indexOf('*/', i + 2);
      const to = end === -1 ? source.length : end + 2;
      comments.push([i, to]);
      blank(i, to);
      i = to;
    } else if (char === "'" || char === '"' || char === '`') {
      i = stringFrom(i, char);
      if (source.startsWith('${', i)) {
        templates.push(depth);
        i += 2;
      } else i += 1;
      previous = char;
    } else if (char === '}' && templates.length > 0 && templates.at(-1) === depth) {
      templates.pop();
      i = stringFrom(i, '`');
      if (source.startsWith('${', i)) {
        templates.push(depth);
        i += 2;
      } else i += 1;
      previous = '`';
    } else if (
      char === '/' &&
      (previous === '' ||
        /[(,=:[!&|?{};+\-*%<>~^]/.test(previous) ||
        REGEX_AFTER.test(source.slice(0, i)))
    ) {
      let j = i + 1;
      let inClass = false;
      while (j < source.length && source[j] !== '\n' && (inClass || source[j] !== '/')) {
        if (source[j] === '[') inClass = true;
        else if (source[j] === ']') inClass = false;
        j += source[j] === '\\' ? 2 : 1;
      }
      blank(i + 1, j);
      i = j + 1;
      previous = '/';
    } else {
      if (char === '{') depth++;
      else if (char === '}') depth--;
      if (!/\s/.test(char)) previous = char;
      i += 1;
    }
  }
  return { code: code.join(''), literals, comments };
};
