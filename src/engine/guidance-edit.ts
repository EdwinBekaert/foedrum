// Writes one guidance line into a recipe's JSONC text, keeping its comments (ADR 1190c). The
// text is spliced, never parsed and printed again, and the line goes in as one JSON string value,
// so it cannot end its string, open a comment or add a member.

import { isObject } from '../checks/citations.ts';
import { parseJsonc } from '../formats/jsonc.ts';
import { MAX_GUIDANCE_LINE, RecipeGuidance } from '../schemas/recipe.ts';

/** One of the three lines of a recipe's guidance. */
export type GuidanceField = keyof RecipeGuidance;

const byteOrderMark = String.fromCharCode(0xfeff);
const indentUnit = '  ';

// Sticky, so each reads at the index it is given: whitespace and comments, the rest of a string
// or a bare value, and the white space up to a line break.
const trivia = /(?:[ \t\r\n]|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/y;
const stringLiteral = /"(?:[^"\\]|\\[\s\S])*"/y;
const bareValue = /[\w.+-]+/y;
const indentation = /[ \t]*/y;
const lineBreakNext = /[ \t]*[\r\n]/y;

interface Member {
  name: string;
  start: number;
  valueStart: number;
  valueEnd: number;
}

interface ObjectAt {
  open: number;
  members: Member[];
}

/** `layout` is how a new member is written in an object laid out over lines; none for one line. */
type Layout = { eol: string; indent: string } | undefined;

/**
 * The recipe text with `line` as the value of `guidance.<field>`: replaced when the field is
 * there, added when it is missing, with the guidance object added too when the recipe has none.
 * A new member goes first in its object, so nothing after it moves or changes.
 */
export function editGuidance(text: string, field: GuidanceField, line: string): string {
  checkLine(field, line);
  const recipe = parseJsonc(text);
  if (!isObject(recipe)) throw new Error('A recipe must be a JSON object');
  if (recipe.guidance !== undefined && !isObject(recipe.guidance)) {
    throw new Error('The guidance of a recipe must be a JSON object');
  }

  const bom = text.startsWith(byteOrderMark) ? byteOrderMark : '';
  const source = text.slice(bom.length);
  const value = JSON.stringify(line);
  const entry = `${JSON.stringify(field)}: ${value}`;
  const root = objectAt(source, matchEnd(trivia, source, 0));
  const guidance = root.members.findLast((member) => member.name === 'guidance');
  if (guidance === undefined) {
    const withObject = (layout: Layout): string =>
      layout === undefined
        ? `"guidance": { ${entry} }`
        : `"guidance": {${layout.eol}${layout.indent}${indentUnit}${entry}${layout.eol}${layout.indent}}`;
    return bom + addFirst(source, root, withObject);
  }
  const object = objectAt(source, guidance.valueStart);
  const current = object.members.findLast((member) => member.name === field);
  if (current === undefined) return bom + addFirst(source, object, () => entry);
  return bom + source.slice(0, current.valueStart) + value + source.slice(current.valueEnd);
}

// The line is held to the rule of the schema that loads the recipe, so a written file loads. The
// schema counts a length in code points, so the length in UTF-16 units is checked here too.
function checkLine(field: GuidanceField, line: string): void {
  if (!Object.hasOwn(RecipeGuidance.shape, field)) {
    throw new Error(
      `Unknown guidance field "${field}": expected one of ${Object.keys(RecipeGuidance.shape).join(', ')}`,
    );
  }
  if (line.length > MAX_GUIDANCE_LINE) {
    throw new Error(`guidance.${field}: at most ${MAX_GUIDANCE_LINE} characters`);
  }
  const result = RecipeGuidance.shape[field].safeParse(line);
  if (!result.success) {
    throw new Error(`guidance.${field}: ${result.error.issues.map((i) => i.message).join('; ')}`);
  }
}

// `source` has been parsed already, so the readers below take its shape as given.
function matchEnd(pattern: RegExp, source: string, from: number): number {
  pattern.lastIndex = from;
  pattern.test(source);
  return pattern.lastIndex;
}

function objectAt(source: string, open: number): ObjectAt {
  const members: Member[] = [];
  let i = open + 1;
  for (;;) {
    i = matchEnd(trivia, source, i);
    if (source[i] === '}') return { open, members };
    if (source[i] === ',') {
      i++;
      continue;
    }
    const nameEnd = matchEnd(stringLiteral, source, i);
    const colon = matchEnd(trivia, source, nameEnd);
    const valueStart = matchEnd(trivia, source, colon + 1);
    const valueEnd = endOfValue(source, valueStart);
    members.push({
      name: String(JSON.parse(source.slice(i, nameEnd))),
      start: i,
      valueStart,
      valueEnd,
    });
    i = valueEnd;
  }
}

function endOfValue(source: string, start: number): number {
  const first = source[start];
  if (first === '"') return matchEnd(stringLiteral, source, start);
  if (first !== '{' && first !== '[') return matchEnd(bareValue, source, start);
  const close = first === '{' ? '}' : ']';
  let i = start + 1;
  for (;;) {
    i = matchEnd(trivia, source, i);
    const next = source[i];
    if (next === close) return i + 1;
    i = next === ',' || next === ':' ? i + 1 : endOfValue(source, i);
  }
}

// `member` written as the first member of `object`, laid out as the object is: on a line of its
// own when the object's first line break follows its brace, after the brace when it does not.
function addFirst(source: string, object: ObjectAt, member: (layout: Layout) => string): string {
  const first = object.members[0];
  const at = object.open + 1;
  lineBreakNext.lastIndex = at;
  if (!lineBreakNext.test(source)) {
    const comma = first === undefined ? ' ' : ',';
    return `${source.slice(0, at)} ${member(undefined)}${comma}${source.slice(at)}`;
  }
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const indent =
    first === undefined
      ? leadingSpace(source, object.open) + indentUnit
      : leadingSpace(source, first.start);
  const comma = first === undefined ? '' : ',';
  return `${source.slice(0, at)}${eol}${indent}${member({ eol, indent })}${comma}${source.slice(at)}`;
}

// The indentation of the line that holds `at`.
function leadingSpace(source: string, at: number): string {
  const lineStart = source.lastIndexOf('\n', at - 1) + 1;
  return source.slice(lineStart, matchEnd(indentation, source, lineStart));
}
